package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestMultiProfileGuidanceFollowsCurrentHealth(t *testing.T) {
	for _, tc := range []struct {
		name, want, issue string
		enabled, stalled  bool
	}{
		{"all disabled", "Enable", "access_disabled", false, false},
		{"stalled with cached access", "Reload", "extension_unresponsive", true, true},
		{"one enabled", "tabs.list", "", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := serviceTestDaemon(t)
			agent := serviceTestPeer(t, d, "agent")
			first := serviceTestPeer(t, d, "extension")
			first.access = tc.enabled
			serviceTestPeer(t, d, "extension").access = false
			d.route(agent, newRequest("page.get_state", nil, nil, 42))
			hint := serviceNextMessage(t, agent).object("response").object("error").object("recovery").text("hint")
			if !tc.enabled && strings.Contains(hint, "tabs.list") {
				t.Fatalf("discovery needs an enabled window: %s", hint)
			}

			access := object{"enabled": value(tc.enabled), "routeReady": value(tc.enabled)}
			health := d.health(object{"access": value(access)}, true)
			if tc.stalled {
				// An earlier wrong-window error must not prompt access for a silent profile.
				d.pushServiceLog(object{"method": value("dom.query"), "code": value("TAB_MISMATCH"), "ok": value(false)})
				health = d.unresponsiveHealth(&pendingRequest{target: first}, time.Second)
			}
			cfg, _ := mcpTestDaemon(t, func(request object) object {
				switch request.text("method") {
				case "health.ping":
					return success("", health)
				case "log.tail":
					return success("", object{"entries": value(d.logs)})
				}
				return success("", object{})
			})
			s := &mcpSession{config: cfg}
			t.Cleanup(s.close)
			result, err := s.status(context.Background(), object{"destinationId": value("local")}, "modern")
			if err != nil {
				t.Fatal(err)
			}
			report := result.object("structuredContent").object("evidence")
			var issues []string
			if err := json.Unmarshal(report["issues"], &issues); err != nil {
				t.Fatal(err)
			}
			for _, issue := range []string{"access_disabled", "extension_unresponsive"} {
				if stringIn(issue, issues) != (issue == tc.issue) {
					t.Fatalf("incorrect health diagnosis: %v", issues)
				}
			}
			for _, text := range []string{doctorCLIProfileHint(health), mcpContentText(t, result), string(report["nextSteps"])} {
				if !strings.Contains(text, tc.want) || (tc.issue != "" && strings.Contains(text, "tabs.list")) {
					t.Errorf("expected %q guidance, got %s", tc.want, text)
				}
				if tc.stalled && (strings.Contains(text, "Enable") || strings.Contains(text, "access.request")) {
					t.Errorf("access is unknown when the extension stalls: %s", text)
				}
			}
		})
	}
}

func TestMethodDiscoveryIncludesOnDemandSchemasAndExamples(t *testing.T) {
	t.Parallel()
	for method := range catalog.MethodInputs {
		detail := describe(object{"method": value(method)})
		mcp := mcpDescribe(object{"method": value(method)}).object("structuredContent")
		for _, result := range []object{detail, mcp} {
			schema := result.object("inputSchema")
			if schema.text("type") != "object" || result.text("signature") == "" {
				t.Fatalf("%s missing actionable discovery: %s", method, value(result))
			}
			if result["example"] != nil {
				if err := validateSchema(result["example"], schema, method); err != nil {
					t.Fatalf("%s example does not match its schema: %v", method, err)
				}
			}
			if !jsonEqual(detail["inputSchema"], mcp["inputSchema"]) {
				t.Fatalf("CLI and MCP schemas differ for %s", method)
			}
		}
	}
	click := describe(object{"method": value("input.click")}).object("inputSchema")
	if click.object("properties").object("target").object("properties").object("role").text("type") != "string" {
		t.Fatal("nested locator schema is missing")
	}
	if err := validateSchema(value(object{}), click, "click"); err == nil {
		t.Fatal("missing click target accepted")
	}
	for _, group := range []object{describe(object{"group": value("interact")}), mcpDescribe(object{"group": value("interact")}).object("structuredContent")} {
		var methods []object
		_ = json.Unmarshal(group["methods"], &methods)
		for _, method := range methods {
			if method["inputSchema"] != nil || method["example"] != nil {
				t.Fatal("broad group discovery includes expensive details")
			}
		}
	}
}

func TestMCPProfileDiscoveryIsBoundedConcurrentAndOrdered(t *testing.T) {
	started := make(chan string, 7)
	release := make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	profiles := []object{}
	for i := 0; i < 7; i++ {
		profiles = append(profiles, object{"extensionId": value(fmt.Sprintf("profile-%d", i)), "accessEnabled": value(true)})
	}
	profiles = append(profiles, object{"extensionId": value("disabled"), "accessEnabled": value(false)})
	c, _ := mcpTestDaemon(t, func(request object) object {
		if request.text("method") == "health.ping" {
			return success("", object{"connectedExtensions": value(profiles)})
		}
		profile := request.object("meta").text("target_extension")
		started <- profile
		<-release
		if profile == "profile-2" {
			return failure("", "ACCESS_DENIED", "profile unavailable")
		}
		return success("", object{"tabs": value([]object{{"tabId": value(12), "title": value(profile)}})})
	})
	s := &mcpSession{config: c}
	defer func() {
		if s.client != nil {
			s.client.close()
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	type outcome struct {
		response object
		err      error
	}
	done := make(chan outcome, 1)
	// Fan-out must detach the caller's receipt before concurrent reads.
	report := tokenDelivery{id: "unchanged"}
	go func() {
		response, err := s.bridge(report.track(ctx), "tabs.list", object{}, object{}, "modern")
		done <- outcome{response, err}
	}()
	for i := 0; i < 5; i++ {
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatal("profile requests ran serially")
		}
	}
	select {
	case profile := <-started:
		t.Fatalf("concurrency exceeded five: %s", profile)
	default:
	}
	close(release)
	result := <-done
	if report.id != "unchanged" {
		t.Fatal("profile discovery attributed a combined result to a single call")
	}
	if result.err != nil || !result.response.boolean("ok") {
		t.Fatalf("discovery failed: %v %s", result.err, value(result.response))
	}
	r := result.response.object("result")
	var tabs, records []object
	_ = json.Unmarshal(r["tabs"], &tabs)
	_ = json.Unmarshal(r["profiles"], &records)
	if !r.boolean("partial") || len(tabs) != 6 || len(records) != 7 {
		t.Fatalf("partial discovery lost results: %s", value(r))
	}
	for i, record := range records {
		if record.text("extensionId") != fmt.Sprintf("profile-%d", i) || record.boolean("ok") == (i == 2) {
			t.Fatalf("profile order or outcome changed: %s", value(records))
		}
	}
	for i, tab := range tabs {
		index := i
		if i >= 2 {
			index++
		}
		if tab.text("extensionId") != fmt.Sprintf("profile-%d", index) || tab.text("title") != tab.text("extensionId") {
			t.Fatalf("tab routing/order changed: %s", value(tabs))
		}
	}
}
