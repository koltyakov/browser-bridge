package bridge

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/koltyakov/browser-bridge/internal/tokenizer"
)

func TestMCPDeliveredSizeMatchesCanonicalEnvelope(t *testing.T) {
	t.Parallel()
	small := mcpResult("Small", object{"ok": value(true)}, false).object("structuredContent")
	if small["deliveredTokens"] != nil || small["deliveredCostClass"] != nil {
		t.Fatalf("small result reported its size: %s", value(small))
	}
	for _, isError := range []bool{false, true} {
		for _, raw := range []string{
			`{"ok":true,"evidence":{"text":"<>&雪😀\n\u0000","numbers":[7.0,7e0,-0,1e-7,1e21]}}`,
			`{"ok":true,"evidence":{"duplicate":1,"duplicate":2,"surrogate":"\ud800"}}`,
			`null`,
		} {
			var structured object
			if err := json.Unmarshal([]byte(raw), &structured); err != nil {
				t.Fatal(err)
			}
			summary := strings.Repeat("Summary <>&雪😀\n", 300)
			images := []object{{"type": value("image"), "data": value(strings.Repeat("abc+/=", 800)), "mimeType": value("image/png")}}
			result := mcpResult(summary, structured, isError, images...)
			envelope := mcpClone(result)
			for _, key := range []string{"deliveredBytes", "deliveredTokens", "deliveredCostClass", "tokenEstimate"} {
				if _, exists := structured[key]; exists {
					t.Fatal("result mutated the caller's structured payload")
				}
			}
			envelope["structuredContent"] = value(structured)
			envelope["content"] = value([]object{{"type": value("text"), "text": value(summary)}})
			want := tokenizer.Count(string(value(envelope)))
			got := result.object("structuredContent")
			if got["deliveredBytes"] != nil || got.number("deliveredTokens") != int64(want) || got.text("tokenEstimate") != "o200k_base" {
				t.Fatalf("incorrect metrics for error=%t %s: %s, want %d tokens", isError, raw, value(got), want)
			}
		}
	}
}

func TestMCPCountsAfterCompactionAndWarnings(t *testing.T) {
	response := success("read", object{"text": value(strings.Repeat("a12", 8000))})
	bounded := mcpResponse(response, "page.get_text", object{"textBudget": value(60)})
	small := bounded.object("structuredContent")
	if small["deliveredTokens"] != nil || small.number("transportTokens") < 6000 {
		t.Fatal("transport count leaked into compacted estimate")
	}
	full := mcpResponse(response, "page.get_text", object{"textBudget": value(2500)})
	warned := mcpWithParamWarnings("page.get_text", full, []string{"Use textBudget to limit this read."})
	plain := mcpClone(warned)
	structured := plain.object("structuredContent")
	count := structured.number("deliveredTokens")
	for _, key := range []string{"deliveredTokens", "deliveredCostClass", "tokenEstimate"} {
		delete(structured, key)
	}
	plain["structuredContent"] = value(structured)
	if want := int64(tokenizer.Count(string(value(plain)))); count != want || count <= full.object("structuredContent").number("deliveredTokens") {
		t.Fatalf("warning count = %d, want %d", count, want)
	}
	for _, method := range []string{"sensitive.read", "page.evaluate", "page.handle_dialog", "webmcp.list_tools"} {
		result := mcpMethodResult(method, "private", object{"value": response["result"]}, false)
		if mcpWithParamWarnings(method, result, []string{"warning"}).object("structuredContent")["deliveredTokens"] != nil {
			t.Fatalf("warning exposed private estimate for %s", method)
		}
	}
}

func TestInlineImageEstimates(t *testing.T) {
	dimensions := object{"width": value(33), "height": value(97)}
	capture := object{"dimensions": value(dimensions), "rect": value(object{"width": value(5), "height": value(9)})}
	const method = "screenshot.capture_region"
	for _, encoded := range []string{strings.Repeat("A", 16000), strings.Repeat("ab+/", 4000)} {
		capture["image"] = value("data:image/png;base64," + encoded)
		result := mcpScreenshot(capture, method)
		got := result.object("structuredContent")
		if got.number("estimatedImageTokens") != 8 || got["deliveredTokens"] != nil {
			t.Fatalf("image affected text metadata: %s", value(got))
		}
		if text, image := deliveredTokens(result); text >= 200 || image != 8 {
			t.Fatalf("MCP screenshot: %d text, %d image", text, image)
		}
		if text, image := cliOutputTokens(value(capture), method, true); text >= 100 || image != 8 {
			t.Fatalf("CLI screenshot: %d text, %d image", text, image)
		}
	}
	frame := object{"rect": value(dimensions), "phase": value("after"), "image": capture["image"]}
	comparison := object{"images": value([]object{frame, frame})}
	visual := mcpVisualBaseline(comparison, "screenshot.baseline.compare")
	if text, image := deliveredTokens(visual); text >= 300 || image != 16 {
		t.Fatalf("visual: %d text, %d image", text, image)
	}
	if text, image := cliOutputTokens(value(comparison), "screenshot.baseline.compare", true); text >= 100 || image != 16 {
		t.Fatalf("raw comparison: %d text, %d image", text, image)
	}
	delete(capture, "dimensions")
	if mcpScreenshot(capture, method).object("structuredContent")["estimatedImageTokens"] != nil {
		t.Fatal("CSS rect used as pixels")
	}
	capture["delivery"], capture["dimensions"] = value("artifact"), value(dimensions)
	capture["artifact"] = value(object{"artifactId": value("id"), "byteLength": value(12000)})
	if mcpScreenshot(capture, method).object("structuredContent")["estimatedImageTokens"] != nil {
		t.Fatal("artifact charged as inline image")
	}
	if imagePatches(object{"width": value(8192), "height": value(8192)}) != 1536 {
		t.Fatal("missing image cap")
	}
}

func TestArtifactChunkEstimatesExcludeBinaryData(t *testing.T) {
	data := strings.Repeat("ab+/", 4000)
	chunk := object{"artifactId": value("a"), "data": value(data), "offset": value(0),
		"byteLength": value(12000), "totalBytes": value(12000), "nextOffset": cliNull, "sha256": value(strings.Repeat("a", 64))}
	result := mcpArtifactRead(chunk)
	structured := result.object("structuredContent")
	if structured.text("data") != data || structured["deliveredTokens"] != nil {
		t.Fatal("binary artifact was changed or counted as text")
	}
	delete(structured, "data")
	result["structuredContent"] = value(structured)
	if text, image := deliveredTokens(mcpArtifactRead(chunk)); text != tokenizer.Count(string(value(result))) || image != 0 {
		t.Fatalf("MCP chunk: %d text, %d image", text, image)
	}
	raw := value(chunk)
	delete(chunk, "data")
	if text, image := cliOutputTokens(raw, "artifact.read", true); text != tokenizer.Count(string(value(chunk))) || image != 0 {
		t.Fatalf("CLI chunk: %d text, %d image", text, image)
	}
}

func TestJournalChunkEstimatesKeepMetadataAndSkipBase64(t *testing.T) {
	const method = "session.journal_read"
	data := strings.Repeat("ab+/", 4000)
	chunk := object{"journalId": value("j"), "offset": value(0), "data": value(data)}
	result := mcpResponse(success("read", chunk), method, nil)
	structured := result.object("structuredContent")
	if structured.object("evidence").text("data") != data || structured["deliveredTokens"] != nil {
		t.Fatal("journal data was changed or counted as text")
	}
	raw := value(chunk)
	delete(chunk, "data")
	plain := mcpClone(result)
	structured["evidence"] = value(chunk)
	plain["structuredContent"] = value(structured)
	if text, image := deliveredTokens(result); text != tokenizer.Count(string(value(plain))) || image != 0 {
		t.Fatalf("MCP journal: %d text, %d image", text, image)
	}
	if text, image := cliOutputTokens(raw, method, true); text != tokenizer.Count(string(value(chunk))) || image != 0 {
		t.Fatalf("CLI journal: %d text, %d image", text, image)
	}
}

func BenchmarkMCPResultAccounting(b *testing.B) {
	structured := object{"ok": value(true), "evidence": value(object{"text": value(strings.Repeat("Browser <>&雪😀\n", 4096))})}
	for _, mode := range []string{"envelope-format", "current"} {
		b.Run(mode, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				if mode == "current" {
					_ = mcpResult("Read page", structured, false)
					continue
				}
				// Previous accounting path, retained only as a benchmark baseline.
				content := []object{{"type": value("text"), "text": value("Read page")}}
				result := object{"content": value(content), "structuredContent": value(structured)}
				size := len(cliJSON(value(result), false))
				tokens := (size + 3) / 4
				out := mcpClone(structured)
				out["deliveredBytes"], out["deliveredTokens"], out["deliveredCostClass"] = value(size), value(tokens), value(mcpCost(tokens))
				result["structuredContent"] = value(out)
			}
		})
	}
}
