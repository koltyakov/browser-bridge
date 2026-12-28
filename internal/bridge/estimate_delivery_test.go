package bridge

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/koltyakov/browser-bridge/internal/tokenizer"
)

func TestEstimateRouting(t *testing.T) {
	d := serviceTestDaemon(t)
	owner := serviceTestPeer(t, d, "agent")
	other := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	run := func(method string) string {
		t.Helper()
		params := map[string]object{
			"page.evaluate":      {"expression": value("1")},
			"sensitive.read":     {"source": value("local_storage"), "key": value("k")},
			"page.handle_dialog": {"action": value("inspect")},
			"dom.query":          {"selector": value("main")},
		}
		request := newRequest(method, params[method], nil, 1)
		request["id"] = value("reused")
		d.route(owner, request)
		if len(extension.out) == 0 {
			t.Fatalf("%s not routed: %s", method, value(serviceNextMessage(t, owner)))
		}
		routed := serviceNextMessage(t, extension).object("request").text("id")
		d.finish(routed, success(routed, object{}))
		envelope := serviceNextMessage(t, owner)
		if envelope.object("response").text("id") != "reused" {
			t.Fatal("routed ID leaked into result")
		}
		return envelope.text("estimateId")
	}
	if run("page.get_text") != "" {
		t.Fatal("legacy extension received an estimate route")
	}
	d.identity(extension, object{"tokenEstimates": value(true)})
	for _, method := range []string{"page.evaluate", "sensitive.read", "page.handle_dialog", "webmcp.list_tools"} {
		if run(method) != "" {
			t.Fatalf("private route for %s", method)
		}
	}
	first, second := run("page.get_text"), run("dom.query")
	if first == "" || second == "" || first == second {
		t.Fatal("missing or reused estimate ID")
	}
	message := object{"type": value("agent.estimate"), "requestId": value(second), "estimatedTextTokens": value(73), "estimatedImageTokens": value(0), "extra": value("discard")}
	d.handle(other, message)
	for _, invalid := range []float64{-1, 0, 0.5, maxMessageBytes + 1} {
		bad := mcpClone(message)
		bad["estimatedTextTokens"] = value(invalid)
		d.handle(owner, bad)
	}
	if len(extension.out) != 0 {
		t.Fatal("forwarded an invalid or cross-connection estimate")
	}
	d.handle(owner, message)
	got := daemonToNative(serviceNextMessage(t, extension))
	assertJSONEqual(t, value(got), value(object{"type": value("host.estimate"), "requestId": value(second), "estimatedTextTokens": value(73), "estimatedImageTokens": value(0)}))
	d.handle(owner, message)
	owner.estimateRoutes[0].expires = time.Now().Add(-time.Second)
	message["requestId"] = value(first)
	d.handle(owner, message)
	if len(extension.out) != 0 || len(owner.estimateRoutes) != 0 {
		t.Fatal("expired or duplicate estimate accepted")
	}
	message["requestId"] = value(run("page.get_text"))
	for range cap(extension.out) / 2 {
		extension.send(object{"type": value("extension.request")})
	}
	d.handle(owner, message)
	if len(extension.out) != cap(extension.out)/2 || len(owner.estimateRoutes) != 0 {
		t.Fatal("busy extension should drop feedback and consume the receipt")
	}
	if err := extension.conn.SetWriteDeadline(time.Time{}); err != nil {
		t.Fatalf("feedback closed a busy extension: %v", err)
	}
	for range 200 {
		owner.rememberEstimate(uniqueID(), extension.id)
	}
	if len(owner.estimateRoutes) != 128 {
		t.Fatal("unbounded receipt history")
	}
}

func TestEstimateNegotiationAndPrivacy(t *testing.T) {
	local, remote := net.Pipe()
	cl := &client{conn: local, writer: wireWriter{out: local}, pending: make(map[string]chan callResult)}
	t.Cleanup(cl.close)
	t.Cleanup(func() { _ = remote.Close() })
	go cl.read(bufio.NewReader(local))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	reader := bufio.NewReader(remote)
	writer := wireWriter{out: remote}
	var report tokenDelivery
	for _, tc := range []struct {
		method, receipt string
		want            bool
	}{
		{"dom.query", "", false}, {"dom.query", "routed", true},
		{"sensitive.read", "forged", false}, {"page.get_text", "after-private", false},
	} {
		request := newRequest(tc.method, nil, nil, 1)
		replied := make(chan error, 1)
		go func() {
			_, err := readLine(reader)
			if err == nil {
				reply := agentResponseEnvelope(success(request.text("id"), object{}))
				if tc.receipt != "" {
					reply["estimateId"] = value(tc.receipt)
				}
				err = writer.send(reply)
			}
			replied <- err
		}()
		if _, err := cl.request(report.track(ctx), request); err != nil {
			t.Fatal(err)
		}
		if err := <-replied; err != nil {
			t.Fatal(err)
		}
		if (report.client != nil) != tc.want || tc.want && report.id != tc.receipt {
			t.Fatalf("incorrect feedback target for %s: %q", tc.method, report.id)
		}
	}
}

func TestMCPReportOnlyWrittenOutput(t *testing.T) {
	t.Parallel()
	var wire bytes.Buffer
	cl := &client{writer: wireWriter{out: &wire}}
	item := tokenDelivery{client: cl, id: "item", text: 137}
	result := mcpResult("Hello", object{"ok": value(true)}, false)
	for _, era := range []string{"legacy", "modern"} {
		report := tokenDelivery{client: cl, id: "routed"}
		if err := mcpWriteToolResult(value(1), era, result, nil, &report, func([]byte) error { return io.ErrClosedPipe }); !errors.Is(err, io.ErrClosedPipe) || wire.Len() != 0 {
			t.Fatal("reported a failed write")
		}
		write := func([]byte) error {
			if wire.Len() != 0 {
				t.Fatal("reported before writing")
			}
			return nil
		}
		batch := tokenDelivery{items: []tokenDelivery{item, {}}}
		if err := mcpWriteToolResult(value(2), era, nil, context.DeadlineExceeded, &batch, write); err != nil || wire.Len() != 0 {
			t.Fatal("reported items discarded on timeout")
		}
		oversize := object{"content": value(strings.Repeat("x", maxMessageBytes))}
		if err := mcpWriteToolResult(value(3), era, oversize, nil, &batch, write); err != nil || wire.Len() != 0 {
			t.Fatal("reported items discarded on overflow")
		}
		var transmitted object
		if err := mcpWriteToolResult(value(4), era, oversize, nil, &report, func(data []byte) error {
			transmitted = cliRecord(data).object("result")
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if transmitted.object("structuredContent").object("error").text("code") != "RESULT_TOO_LARGE" {
			t.Fatal("missing replacement")
		}
		delete(transmitted, "resultType")
		delete(transmitted, "_meta")
		feedback := cliRecord(wire.Bytes())
		if feedback.text("type") != "agent.estimate" || feedback.text("requestId") != "routed" || feedback.number("estimatedTextTokens") != int64(tokenizer.Count(string(value(transmitted)))) {
			t.Fatalf("did not report the actual replacement: %s", wire.String())
		}
		wire.Reset()
	}
}

func TestCLIReportCountsPrintedSummary(t *testing.T) {
	var feedback, printed bytes.Buffer
	report := tokenDelivery{client: &client{writer: wireWriter{out: &feedback}}, id: "cli"}
	output := estimatedCLIWriter{out: &printed, report: &report, method: "page.get_text"}
	response := success("cli", object{"value": value(strings.Repeat("hello ", 2000)), "length": value(12000)})
	if err := writeCLIResponse(response, false, output.method, 0, output, io.Discard, false, false); err != nil {
		t.Fatal(err)
	}
	if printed.Len() >= 12000 || cliRecord(feedback.Bytes()).number("estimatedTextTokens") != int64(tokenizer.Count(strings.TrimSuffix(printed.String(), "\n"))) {
		t.Fatal("expected tokens for the printed summary only")
	}
	feedback.Reset()
	output.out = &shortWriter{}
	_, _ = output.Write([]byte("short write"))
	if feedback.Len() != 0 {
		t.Fatal("reported truncated output")
	}
}
