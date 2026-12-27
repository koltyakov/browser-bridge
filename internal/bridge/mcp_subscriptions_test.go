package bridge

import (
	"encoding/json"
	"maps"
	"testing"
)

func TestMCPResourceListChangesAreAdvertisedAndHonored(t *testing.T) {
	filters := []struct {
		name            string
		filter, honored object
	}{
		{"resources", object{"resourcesListChanged": value(true)}, object{"resourcesListChanged": value(true)}},
		{"tools and resources", object{"toolsListChanged": value(true), "resourcesListChanged": value(true)}, object{"toolsListChanged": value(true), "resourcesListChanged": value(true)}},
		{"not requested", object{"toolsListChanged": value(true), "resourcesListChanged": value(false)}, object{"toolsListChanged": value(true)}},
		// Per-URI updates and prompts stay unsupported and must be left out.
		{"unsupported", object{"resourcesListChanged": value(true), "promptsListChanged": value(true), "resourceSubscriptions": value([]string{mcpSkillURI})}, object{"resourcesListChanged": value(true)}},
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
					return mcpHTTPTestRead(t, mcpHTTPTestDo(t, mcpHTTPTestRequest(t, h, mcpHTTPTokenA, "", message)))
				}
			}
			capabilities := exchange(mcpTestRequest(1, "server/discover", nil, true)).object("result").object("capabilities")
			assertJSONEqual(t, capabilities["resources"], value(object{"listChanged": value(true)}))
			for i, test := range filters {
				id := i + 2
				ack := exchange(mcpTestRequest(id, "subscriptions/listen", object{"notifications": value(test.filter)}, true))
				if ack.text("method") != "notifications/subscriptions/acknowledged" {
					t.Fatalf("%s: wrong acknowledgment: %s", test.name, value(ack))
				}
				assertJSONEqual(t, ack["params"], value(object{"notifications": value(test.honored), "_meta": value(object{mcpSubscriptionIDKey: value(id)})}))
			}
			invalid := exchange(mcpTestRequest(9, "subscriptions/listen", object{"notifications": value(object{"resourcesListChanged": value("yes")})}, true))
			if invalid.object("error").number("code") != -32602 {
				t.Fatalf("invalid resource filter was accepted: %s", value(invalid))
			}
		})
	}
}

// The skill bundle changes only when an update replaces the daemon. A client
// that resumes listening must learn that resources are covered, then find
// skill metadata that agrees with the content the new daemon serves.
func TestMCPSkillRefreshAfterDaemonReplacement(t *testing.T) {
	files, err := installSkillFiles("")
	if err != nil {
		t.Fatal(err)
	}
	updated := maps.Clone(files)
	updated["SKILL.md"] = []byte(string(files["SKILL.md"]) + "\nUpdated guidance.\n")
	original := embeddedMCPSkill
	t.Cleanup(func() { embeddedMCPSkill = original })

	inspect := func(files map[string][]byte) int64 {
		bundle, err := buildMCPSkill(files)
		if err != nil {
			t.Fatal(err)
		}
		embeddedMCPSkill = func() (*mcpSkillBundle, error) { return bundle, nil }
		h := mcpHTTPTestStart(t, config{home: t.TempDir()})
		defer h.close() // Stop serving before the next bundle is swapped in.
		call := func(id int, method string, params object) object {
			request := mcpHTTPTestRequest(t, h, mcpHTTPTokenA, "", mcpTestRequest(id, method, params, true))
			if uri := params.text("uri"); uri != "" {
				request.Header.Set("Mcp-Name", uri)
			}
			return mcpHTTPTestRead(t, mcpHTTPTestDo(t, request))
		}
		ack := call(1, "subscriptions/listen", object{"notifications": value(object{"resourcesListChanged": value(true)})})
		if !ack.object("params").object("notifications").boolean("resourcesListChanged") {
			t.Fatalf("resource changes were not acknowledged: %s", value(ack))
		}
		var skills, manifest, contents []object
		if err := json.Unmarshal(call(2, "skills/list", nil).object("result")["skills"], &skills); err != nil || len(skills) != 1 {
			t.Fatalf("unexpected skill listing: %v", err)
		}
		if err := json.Unmarshal(skills[0]["resources"], &manifest); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(call(3, "resources/read", object{"uri": value(mcpSkillURI)}).object("result")["contents"], &contents); err != nil || len(contents) != 1 {
			t.Fatalf("unexpected skill contents: %v", err)
		}
		content := []byte(contents[0].text("text"))
		for _, entry := range manifest {
			if entry.text("uri") == mcpSkillURI {
				if entry.number("size") != int64(len(content)) || entry.text("digest") != "sha256:"+installSkillHash(content) {
					t.Fatalf("skill metadata disagrees with its content: %s", value(entry))
				}
				return entry.number("size")
			}
		}
		t.Fatal("skill manifest is missing SKILL.md")
		return 0
	}

	before, after := inspect(files), inspect(updated)
	if before != int64(len(files["SKILL.md"])) || after != int64(len(updated["SKILL.md"])) {
		t.Fatalf("replacement did not refresh skill metadata: %d then %d bytes", before, after)
	}
}
