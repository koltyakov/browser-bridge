package bridge

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

func TestMCPSkillDiscoveryAndResourceReads(t *testing.T) {
	files, err := installSkillFiles("")
	if err != nil {
		t.Fatal(err)
	}
	for _, transport := range []string{"stdio", "http"} {
		t.Run(transport, func(t *testing.T) {
			c := config{home: t.TempDir()}
			var exchange func(object) object
			if transport == "stdio" {
				peer := mcpTestStart(t, c)
				exchange = func(message object) object {
					peer.send(t, message)
					return peer.read(t)
				}
			} else {
				h := mcpHTTPTestStart(t, c)
				exchange = func(message object) object {
					r := mcpHTTPTestRequest(t, h, mcpHTTPTokenA, "", message)
					if message.text("method") == "resources/read" {
						r.Header.Set("Mcp-Name", message.object("params").text("uri"))
					}
					return mcpHTTPTestRead(t, mcpHTTPTestDo(t, r))
				}
			}
			id := 0
			call := func(method string, params object) object {
				t.Helper()
				id++
				result := exchange(mcpTestRequest(id, method, params, true)).object("result")
				if result.text("resultType") != "complete" || result["ttlMs"] == nil || result.text("cacheScope") == "" {
					t.Fatalf("%s: missing complete cacheable result", method)
				}
				return result
			}
			caps := call("server/discover", nil).object("capabilities")
			if caps.object("resources") == nil || caps.object("extensions").object("io.modelcontextprotocol/skills") == nil {
				t.Fatalf("missing discover capabilities: %s", value(caps))
			}
			const root = "skill://browser-bridge/SKILL.md"
			skill := call("skills/get", object{"uri": value(root)}).object("skill")
			assertJSONEqual(t, call("skills/list", nil)["skills"], value([]object{skill}))
			if skill.text("uri") != root || skill.object("frontmatter").text("name") != "browser-bridge" || !strings.Contains(skill.object("frontmatter").text("description"), "user's real Chrome tabs") {
				t.Fatalf("wrong skill metadata: %s", value(skill))
			}
			var manifest, resources []object
			if err := json.Unmarshal(skill["resources"], &manifest); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(call("resources/list", nil)["resources"], &resources); err != nil {
				t.Fatal(err)
			}
			if len(manifest) != len(files) || len(resources) != len(files) {
				t.Fatal("incomplete skill manifest or resource listing")
			}
			listed := map[string]object{}
			for _, r := range resources {
				listed[r.text("uri")] = r
			}
			base, err := url.Parse(root)
			if err != nil {
				t.Fatal(err)
			}
			expected := map[string][]byte{}
			for name, data := range files {
				uri := base.ResolveReference(&url.URL{Path: name})
				expected[uri.String()] = data
			}
			for _, entry := range manifest {
				uri := entry.text("uri")
				data, ok := expected[uri]
				if !ok || entry.number("size") != int64(len(data)) || entry.text("digest") != fmt.Sprintf("sha256:%x", sha256.Sum256(data)) {
					t.Fatalf("unexpected manifest entry: %s", value(entry))
				}
				delete(expected, uri)
				var contents []object
				if err := json.Unmarshal(call("resources/read", object{"uri": value(uri)})["contents"], &contents); err != nil {
					t.Fatal(err)
				}
				if len(contents) != 1 || contents[0].text("uri") != uri || contents[0].text("text") != string(data) ||
					listed[uri].text("name") == "" || contents[0].text("mimeType") != listed[uri].text("mimeType") {
					t.Fatalf("incorrect resource at %s", uri)
				}
			}
			for method, uri := range map[string]string{
				"skills/get": "skill://browser-bridge/references/interaction.md", "resources/read": "skill://browser-bridge/../SKILL.md",
			} {
				response := exchange(mcpTestRequest(id+1, method, object{"uri": value(uri)}, true))
				if response.object("error").number("code") != -32602 {
					t.Fatalf("%s accepted unknown URI", method)
				}
			}
		})
	}
}

func TestMCPSkillsAreModernOnly(t *testing.T) {
	peer := mcpTestStart(t, config{home: t.TempDir()})
	peer.send(t, mcpTestRequest(1, "initialize", nil, false))
	caps := peer.read(t).object("result").object("capabilities")
	if caps == nil || caps["resources"] != nil || caps["extensions"] != nil {
		t.Fatalf("legacy initialize advertised skill capabilities: %s", value(caps))
	}
	peer.send(t, mcpTestRequest(2, "skills/list", nil, false))
	if peer.read(t).object("error").number("code") != -32601 {
		t.Fatal("legacy connection served skills/list")
	}
}

func mcpTestFrontmatter(t *testing.T, yaml string) (object, error) {
	t.Helper()
	bundle, err := buildMCPSkill(map[string][]byte{"SKILL.md": []byte("---\nname: browser-bridge\ndescription: Example\n" + yaml + "---\n")})
	if err != nil {
		return nil, err
	}
	return bundle.entry.object("frontmatter"), nil
}

func TestMCPSkillFrontmatterStrings(t *testing.T) {
	frontmatter, err := mcpTestFrontmatter(t, "plain: Inspect Chrome tabs\nquoted: 'it''s <b>&</b>'\nyes: yes\nversion: \"3\"\nblock: |\n  line one\n  line two\nfolded: >\n  joined\n  text\nlist: [one, \"2\"]\n")
	if err != nil {
		t.Fatal(err)
	}
	assertJSONEqual(t, value(frontmatter), []byte(`{
		"name": "browser-bridge", "description": "Example",
		"plain": "Inspect Chrome tabs", "quoted": "it's <b>&</b>", "yes": "yes", "version": "3",
		"block": "line one\nline two\n", "folded": "joined text\n", "list": ["one", "2"]
	}`))
	if !strings.Contains(string(frontmatter["quoted"]), "<b>&</b>") {
		t.Fatalf("frontmatter text was HTML-escaped: %s", frontmatter["quoted"])
	}
}

func TestMCPSkillFrontmatterNumbers(t *testing.T) {
	frontmatter, err := mcpTestFrontmatter(t, "int: 3\nnegative: -2\nzero: -0\nratio: 1.50\nexponent: 1e3\nbig: 123456789012345678901234567890\nhex: 0x1F\noctal: 0o17\nleading: 007\nplus: +12\nfraction: .5\nmax: 0xFFFFFFFFFFFFFFFF\nnested: {list: [1, 2.5]}\n")
	if err != nil {
		t.Fatal(err)
	}
	// Valid JSON literals keep their exact digits; other YAML spellings convert exactly.
	for key, want := range map[string]string{
		"int": "3", "negative": "-2", "zero": "-0", "ratio": "1.50", "exponent": "1e3",
		"big": "123456789012345678901234567890", "hex": "31", "octal": "15", "leading": "7",
		"plus": "12", "fraction": "0.5", "max": "18446744073709551615", "nested": `{"list":[1,2.5]}`,
	} {
		if got := string(frontmatter[key]); got != want {
			t.Errorf("%s = %s, want %s", key, got, want)
		}
	}
	for _, unsupported := range []string{"inf: .inf\n", "nan: .nan\n", "huge: !!int 0x1FFFFFFFFFFFFFFFF\n"} {
		if _, err := mcpTestFrontmatter(t, unsupported); err == nil {
			t.Errorf("accepted %q without a JSON representation", unsupported)
		}
	}
}

func TestMCPSkillFrontmatterDates(t *testing.T) {
	frontmatter, err := mcpTestFrontmatter(t, "date: 2026-01-02\nstamp: 2026-01-02T03:04:05Z\nspaced: 2026-01-02 03:04:05.5 -05:00\nquoted: \"2026-01-02\"\ntagged: !!timestamp 2026-01-02\ndates: [2026-01-02, {at: 2026-01-02T03:04:05+02:00}]\n")
	if err != nil {
		t.Fatal(err)
	}
	// JSON has no date type; keep the authored text instead of inventing a time or zone.
	assertJSONEqual(t, value(frontmatter), []byte(`{
		"name": "browser-bridge", "description": "Example",
		"date": "2026-01-02", "stamp": "2026-01-02T03:04:05Z", "spaced": "2026-01-02 03:04:05.5 -05:00",
		"quoted": "2026-01-02", "tagged": "2026-01-02",
		"dates": ["2026-01-02", {"at": "2026-01-02T03:04:05+02:00"}]
	}`))
}

func TestMCPSkillFrontmatterRejectsAmbiguousStructure(t *testing.T) {
	for _, yaml := range []string{
		"extra: 1\nextra: 2\n",
		"<<: {merged: true}\n",
		"? [complex]\n: key\n",
		"custom: !example value\n",
	} {
		if _, err := mcpTestFrontmatter(t, yaml); err == nil {
			t.Errorf("accepted frontmatter %q", yaml)
		}
	}
	frontmatter, err := mcpTestFrontmatter(t, "base: &shared {limit: 3}\ncopy: *shared\nempty:\nflag: True\n")
	if err != nil {
		t.Fatal(err)
	}
	assertJSONEqual(t, value(frontmatter), []byte(`{"name":"browser-bridge","description":"Example","base":{"limit":3},"copy":{"limit":3},"empty":null,"flag":true}`))
}

func TestMCPSkillPreservesFrontmatterAndBinaryContents(t *testing.T) {
	files := map[string][]byte{
		"SKILL.md": []byte("---\r\nname: browser-bridge\r\ndescription: Example\r\nmetadata:\r\n  topics: [one, two]\r\n---\r\n"),
		"a #.bin":  {0, 1, 0xff},
	}
	bundle, err := buildMCPSkill(files)
	if err != nil {
		t.Fatal(err)
	}
	assertJSONEqual(t, bundle.entry.object("frontmatter").object("metadata")["topics"], []byte(`["one","two"]`))
	content := bundle.contents["skill://browser-bridge/a%20%23.bin"]
	var data []byte
	if err := json.Unmarshal(content["blob"], &data); err != nil || !bytes.Equal(data, files["a #.bin"]) ||
		bundle.contents[mcpSkillURI].text("text") != string(files["SKILL.md"]) {
		t.Fatal("resource read changed the file bytes")
	}
}
