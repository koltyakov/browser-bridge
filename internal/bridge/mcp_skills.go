package bridge

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"net/url"
	"path"
	"slices"
	"strconv"
	"sync"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"
)

const mcpSkillURI = "skill://browser-bridge/SKILL.md"
const mcpSkillsExtension = "io.modelcontextprotocol/skills"

type mcpSkillBundle struct {
	entry     object
	resources []object
	contents  map[string]object // Indexed by exact manifest URI; never resolve client paths on disk.
}

var embeddedMCPSkill = sync.OnceValues(func() (*mcpSkillBundle, error) {
	files, err := installSkillFiles("")
	if err != nil {
		return nil, err
	}
	return buildMCPSkill(files)
})

func buildMCPSkill(files map[string][]byte) (*mcpSkillBundle, error) {
	// Normalize line endings only for parsing YAML. Reads and digests use the original bytes.
	entrypoint := bytes.ReplaceAll(files["SKILL.md"], []byte("\r\n"), []byte("\n"))
	body, opened := bytes.CutPrefix(entrypoint, []byte("---\n"))
	header, _, closed := bytes.Cut(body, []byte("\n---\n"))
	if !opened || !closed {
		return nil, fmt.Errorf("embedded SKILL.md is missing YAML frontmatter")
	}
	var document yaml.Node
	if err := yaml.Load(header, &document); err != nil {
		return nil, err
	}
	if document.Kind != yaml.DocumentNode || len(document.Content) != 1 || document.Content[0].Kind != yaml.MappingNode {
		return nil, fmt.Errorf("embedded SKILL.md frontmatter must be a YAML mapping")
	}
	frontmatter, err := mcpYAMLJSON(document.Content[0], 0)
	if err != nil {
		return nil, fmt.Errorf("embedded SKILL.md frontmatter: %w", err)
	}
	fields, err := decodeObject(frontmatter)
	if err != nil {
		return nil, err
	}
	description := fields.text("description")
	if fields.text("name") != "browser-bridge" || description == "" {
		return nil, fmt.Errorf("embedded SKILL.md must describe browser-bridge")
	}
	bundle := &mcpSkillBundle{contents: make(map[string]object, len(files))}
	var manifest []object
	for _, name := range slices.Sorted(maps.Keys(files)) {
		data := files[name]
		location := url.URL{Scheme: "skill", Host: "browser-bridge", Path: "/" + name}
		uri := location.String()
		mimeType := "application/octet-stream"
		switch path.Ext(name) {
		case ".md":
			mimeType = "text/markdown"
		case ".yaml", ".yml":
			mimeType = "application/yaml"
		}
		resource := object{"uri": value(uri), "name": value(name), "size": value(len(data)), "mimeType": value(mimeType)}
		if uri == mcpSkillURI {
			resource["name"], resource["description"] = value("browser-bridge"), value(description)
		}
		bundle.resources = append(bundle.resources, resource)
		manifest = append(manifest, object{"uri": resource["uri"], "size": resource["size"], "digest": value("sha256:" + installSkillHash(data))})
		content := object{"uri": resource["uri"], "mimeType": resource["mimeType"]}
		if mimeType != "application/octet-stream" && utf8.Valid(data) {
			content["text"] = value(string(data))
		} else {
			content["blob"] = value(data)
		}
		bundle.contents[uri] = content
	}
	bundle.entry = object{"uri": value(mcpSkillURI), "frontmatter": frontmatter, "resources": value(manifest)}
	return bundle, nil
}

// mcpYAMLJSON converts frontmatter nodes to JSON without a generic decode, so
// numbers keep their authored digits and dates are not rewritten as instants.
// Strings, timestamps and binary scalars stay as their YAML text. Integers and
// floats keep a valid JSON literal verbatim; other YAML spellings (0x1F, +12,
// .5) are converted exactly. Values JSON cannot represent are rejected.
func mcpYAMLJSON(node *yaml.Node, depth int) (json.RawMessage, error) {
	if depth > 32 {
		return nil, fmt.Errorf("YAML nesting exceeds 32 levels")
	}
	switch node.Kind {
	case yaml.AliasNode:
		if node.Alias == nil {
			return nil, fmt.Errorf("unresolved YAML alias at line %d", node.Line)
		}
		return mcpYAMLJSON(node.Alias, depth+1)
	case yaml.MappingNode:
		fields := make(object, len(node.Content)/2)
		for i := 0; i+1 < len(node.Content); i += 2 {
			key := node.Content[i]
			if key.Kind != yaml.ScalarNode || key.ShortTag() == "!!merge" {
				return nil, fmt.Errorf("unsupported YAML mapping key at line %d", key.Line)
			}
			if _, duplicate := fields[key.Value]; duplicate {
				return nil, fmt.Errorf("duplicate YAML key %q at line %d", key.Value, key.Line)
			}
			item, err := mcpYAMLJSON(node.Content[i+1], depth+1)
			if err != nil {
				return nil, err
			}
			fields[key.Value] = item
		}
		return encodeJSON(fields)
	case yaml.SequenceNode:
		items := make([]json.RawMessage, 0, len(node.Content))
		for _, child := range node.Content {
			item, err := mcpYAMLJSON(child, depth+1)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		return encodeJSON(items)
	case yaml.ScalarNode:
		switch tag := node.ShortTag(); tag {
		case "!!str", "!!timestamp", "!!binary":
			return encodeJSON(node.Value)
		case "!!null":
			return json.RawMessage("null"), nil
		case "!!bool":
			var flag bool
			if err := node.Decode(&flag); err != nil {
				return nil, err
			}
			return encodeJSON(flag)
		case "!!int", "!!float":
			return mcpYAMLNumber(node, tag)
		default:
			return nil, fmt.Errorf("unsupported YAML tag %s at line %d", tag, node.Line)
		}
	}
	return nil, fmt.Errorf("unsupported YAML node at line %d", node.Line)
}

func mcpYAMLNumber(node *yaml.Node, tag string) (json.RawMessage, error) {
	literal := node.Value
	if literal != "" && (literal[0] == '-' || (literal[0] >= '0' && literal[0] <= '9')) && json.Valid([]byte(literal)) {
		return json.RawMessage(literal), nil
	}
	if tag == "!!int" {
		var signed int64
		if err := node.Decode(&signed); err == nil {
			return json.RawMessage(strconv.FormatInt(signed, 10)), nil
		}
		var unsigned uint64
		if err := node.Decode(&unsigned); err != nil {
			return nil, fmt.Errorf("YAML integer %q at line %d is out of range", literal, node.Line)
		}
		return json.RawMessage(strconv.FormatUint(unsigned, 10)), nil
	}
	var float float64
	if err := node.Decode(&float); err != nil {
		return nil, err
	}
	if math.IsInf(float, 0) || math.IsNaN(float) {
		return nil, fmt.Errorf("YAML number %q at line %d has no JSON representation", literal, node.Line)
	}
	return encodeJSON(float)
}

// Both modern transports serve the same immutable snapshot without a bridge connection.
func mcpSkillResponse(id json.RawMessage, method string, params object) object {
	bundle, err := embeddedMCPSkill()
	if err != nil {
		return rpcError(id, -32603, err.Error())
	}
	result := object{}
	switch method {
	case "skills/list", "resources/list", "resources/templates/list":
		if params["cursor"] != nil {
			return rpcError(id, -32602, "Unknown cursor: this listing has only one page.")
		}
		switch method {
		case "skills/list":
			result["skills"] = value([]object{bundle.entry})
		case "resources/list":
			result["resources"] = value(bundle.resources)
		case "resources/templates/list":
			result["resourceTemplates"] = value([]object{})
		}
	case "skills/get":
		if params.text("uri") != mcpSkillURI {
			return rpcError(id, -32602, "Unknown skill URI.")
		}
		result["skill"] = value(bundle.entry)
	case "resources/read":
		content, ok := bundle.contents[params.text("uri")]
		if !ok {
			return rpcError(id, -32602, "Unknown skill resource URI.")
		}
		result["contents"] = value([]object{content})
	}
	return mcpRPCResult(id, method, "modern", result)
}
