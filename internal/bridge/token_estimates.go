package bridge

import (
	"encoding/json"
	"io"
	"strings"

	"github.com/koltyakov/browser-bridge/internal/tokenizer"
)

// These operations deliberately exclude even derived sizes from Activity.
// Dialog diagnostics use a fixed redacted shape in the extension.
func privateEstimate(method string) bool {
	return method == "sensitive.read" || method == "page.evaluate" || method == "page.handle_dialog" || strings.HasPrefix(method, "webmcp.")
}

// One unit per 32×32 pixel patch, capped per image. Use captured pixels,
// never compressed bytes or a CSS rectangle from an ordinary screenshot.
func imagePatches(dimensions object) int {
	width, w := serviceInteger(dimensions, "width")
	height, h := serviceInteger(dimensions, "height")
	if !w || !h || width <= 0 || height <= 0 {
		return 0
	}
	const patch, limit = 32, 1536
	columns := min(limit, (width+patch-1)/patch)
	rows := min(limit, (height+patch-1)/patch)
	return int(min(limit, columns*rows))
}

func screenshotTokens(result object) int {
	if result.text("delivery") == "artifact" {
		return 0
	}
	if images, ok := cliArray(result["images"]); ok {
		total := 0
		for _, image := range images {
			// Visual comparisons use the pixel rectangle of each cropped PNG.
			n := imagePatches(cliRecord(image).object("rect"))
			if n == 0 {
				return 0
			}
			total += n
		}
		return total
	}
	return imagePatches(result.object("dimensions"))
}

// Count compact JSON before adding its own accounting fields. Image blocks
// are separate MCP content, but their accompanying text labels are retained.
func mcpTextJSON(content []object, structured object, isError bool) []byte {
	text := make([]object, 0, len(content))
	for _, block := range content {
		if block.text("type") != "image" {
			text = append(text, block)
		}
	}
	// Binary chunks carry encoded bytes for reassembly. Only remove the known
	// chunk fields, since other methods can return ordinary text named "data".
	switch structured.text("method") {
	case "artifact.read":
		structured = mcpClone(structured)
		delete(structured, "data")
	case "session.journal_read":
		structured = mcpClone(structured)
		chunk := structured.object("evidence")
		delete(chunk, "data")
		structured["evidence"] = value(chunk)
	}
	envelope := object{"content": value(text), "structuredContent": value(structured)}
	if isError {
		envelope["isError"] = value(true)
	}
	return rawObject(envelope)
}

func deliveredTokens(result object) (int, int) {
	structured := result.object("structuredContent")
	images := int(structured.number("estimatedImageTokens"))
	if n := structured.number("deliveredTokens"); n > 0 {
		return int(n), images
	}
	delete(structured, "estimatedImageTokens")
	var content []object
	_ = json.Unmarshal(result["content"], &content)
	return tokenizer.Count(string(mcpTextJSON(content, structured, result.boolean("isError")))), images
}

// A batch item is the final, compacted view, including routing and warnings.
// The shared envelope belongs to the batch, not to any individual item.
func estimateBatchItem(item object, cli bool) int {
	delete(item, "approxTokens")
	if privateEstimate(item.text("method")) {
		return 0
	}
	data := value(item)
	if cli {
		data = cliJSON(data, true)
	}
	count := tokenizer.Count(string(data))
	item["approxTokens"] = value(count)
	return count
}

// writeCLIJSONOutput writes the complete sanitized output in a single write.
// Observe that output, including shortcut compaction, without formatting again.
type estimatedCLIWriter struct {
	out    io.Writer
	report *tokenDelivery
	method string
	raw    bool
}

func (w estimatedCLIWriter) Write(data []byte) (int, error) {
	n, err := w.out.Write(data)
	if err == nil && n == len(data) && !privateEstimate(w.method) {
		w.report.send(cliOutputTokens(data, w.method, w.raw))
	}
	return n, err
}

func cliOutputTokens(data []byte, method string, raw bool) (int, int) {
	chunk := method == "artifact.read" || method == "session.journal_read"
	if !strings.HasPrefix(method, "screenshot.") && !chunk {
		return tokenizer.Count(strings.TrimSuffix(string(data), "\n")), 0
	}
	out := cliRecord(data)
	result := out
	if !raw {
		result = out.object("evidence")
	}
	images := 0
	if chunk {
		delete(result, "data")
	} else if result["image"] != nil {
		images = screenshotTokens(result)
		delete(result, "image")
	} else if frames, ok := cliArray(result["images"]); ok {
		if raw {
			images = screenshotTokens(result)
		}
		for i, frame := range frames {
			metadata := cliRecord(frame)
			delete(metadata, "image")
			frames[i] = value(metadata)
		}
		result["images"] = value(frames)
	}
	if !raw && result != nil {
		out["evidence"] = value(result)
	}
	return tokenizer.Count(string(rawObject(out))), images
}
