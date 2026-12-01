package bridge

import (
	"bytes"
	"fmt"
	"strings"
	"testing"
)

func TestCLIRegistryContracts(t *testing.T) {
	seen := map[string]bool{}
	shortcuts := 0
	for _, command := range cliCommands {
		if command.name == "" || seen[command.name] {
			t.Fatal("empty or duplicate CLI command", command.name)
		}
		seen[command.name] = true
		if isFileCommand(command.name) != command.file || localOnlyCommand(command.name) != command.localOnly {
			t.Fatal("command policy drift", command.name)
		}
		if command.category != "" && !strings.HasPrefix(command.usage, command.name) {
			t.Fatal("help drift", command.name)
		}
		if command.method != "" {
			shortcuts++
			if _, exists := catalog.Methods[command.method]; !exists || shortcutMethods[command.name] != command.method {
				t.Fatal("unknown shortcut method", command.name)
			}
			want := ""
			if command.summarize {
				want = command.method
			}
			if cliShortcutPrintMethod(command.name) != want {
				t.Fatal("output policy drift", command.name)
			}
		}
	}
	if shortcuts != len(shortcutMethods) || isFileCommand("unknown") || localOnlyCommand("unknown") {
		t.Fatal("derived registry drift")
	}
}

func TestCLIHelpShowsShortcutUsage(t *testing.T) {
	var out bytes.Buffer
	writeCLIUsage(&out)
	help := out.String()
	shortcuts := help[strings.Index(help, "\nShortcuts:\n"):]
	usageIndent := fmt.Sprintf("  %-18s usage: ", "")

	// The tabs entry explains literal multiword matching directly below it.
	tabs := fmt.Sprintf("\n  %-18s tabs.list\n%s%s\n", "tabs", usageIndent, cliCommandByName("tabs").usage)
	if !strings.Contains(shortcuts, tabs) || !strings.Contains(tabs, "literal") || !strings.Contains(tabs, "phrase") {
		t.Fatalf("tabs help lacks its usage line:\n%s", shortcuts)
	}
	// Help is relative to bbx, as in the category sections; errors keep the prefix.
	if !strings.Contains(shortcuts, usageIndent+"access-request [intent]\n") || strings.Contains(shortcuts, "usage: bbx ") {
		t.Fatalf("access-request usage was not shown relative to bbx:\n%s", shortcuts)
	}
	if _, _, err := buildShortcut("access-request", []string{"a", "b"}); err == nil || err.Error() != "Usage: bbx access-request [intent]" {
		t.Fatalf("shortcut error usage changed: %v", err)
	}
	// Shortcuts without usage keep their single line.
	if !strings.Contains(shortcuts, fmt.Sprintf("\n  %-18s navigation.go_back\n  %-18s layout.get_box_model\n", "back", "box")) {
		t.Fatalf("shortcut without usage gained extra lines:\n%s", shortcuts)
	}

	want := 0
	for _, command := range cliCommands {
		if command.method != "" && command.usage != "" {
			want++
			if !strings.Contains(shortcuts, fmt.Sprintf("\n  %-18s %s\n%s%s\n", command.name, command.method, usageIndent, strings.TrimPrefix(command.usage, "bbx "))) {
				t.Fatalf("%s usage is missing or misplaced", command.name)
			}
		}
	}
	if got := strings.Count(shortcuts, usageIndent); got != want {
		t.Fatalf("help shows %d shortcut usage lines, want %d", got, want)
	}
}

func TestShortcutRegistryParserIsExtensible(t *testing.T) {
	original := cliCommands
	cliCommands = append(append([]cliCommandDefinition{}, original...), cliCommandDefinition{
		name: "fixture-command", method: "dom.get_text", target: true, summarize: true,
		parse: func(a *cliShortcutArgs) { a.params["textBudget"] = value(42) },
	})
	t.Cleanup(func() { cliCommands = original })
	method, params, err := buildShortcut("fixture-command", []string{"main"})
	if err != nil || method != "dom.get_text" || params.number("textBudget") != 42 || params.object("target").text("selector") != "main" || cliShortcutPrintMethod("fixture-command") != method {
		t.Fatalf("registry entry was ignored: %s %s %v", method, value(params), err)
	}
}
