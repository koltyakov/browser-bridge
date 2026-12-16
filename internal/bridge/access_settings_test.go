package bridge

import (
	"encoding/json"
	"strings"
	"testing"
)

func accessSettingsFixture(revision string, create bool) object {
	return object{"settingsRevision": value(revision), "settings": value(accessSettingsFields(create))}
}

func accessSettingsFields(create bool) object {
	return object{
		"allowCreatingTabs": value(create), "allowClosingUserTabs": value(false),
		"closeAiTabsWhenDone": value(true), "allowOffDomainNavigation": value(false),
	}
}

func accessSettingsWithSwitching(revision string, switching json.RawMessage) object {
	settings := accessSettingsFields(true)
	settings["allowSwitchingActiveTabs"] = switching
	return object{"settingsRevision": value(revision), "settings": value(settings)}
}

func TestAccessSettingsAreLiveInDaemonHealthAndAgentOutput(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	revision := "00000000-0000-4000-8000-000000000001"
	policy := accessSettingsFixture(revision, false)
	policy["private"] = value("never-forward")
	d.handle(extension, object{"type": value("extension.access_update"), "accessEnabled": value(true), "enabledWindow": value(object{"windowId": value(7), "enabledAt": value(100)}), "accessSettings": value(policy)})
	if snapshot := d.snapshot()[0].object("accessSettings"); snapshot.text("settingsRevision") != revision || snapshot.object("settings").boolean("allowCreatingTabs") || snapshot["private"] != nil {
		t.Fatalf("invalid normalized policy: %s", value(snapshot))
	}
	health := d.health(object{"extension": value("ok"), "accessSettings": value(policy)}, false)
	if health.object("accessSettings").text("settingsRevision") != revision {
		t.Fatal("compact health lost current settings")
	}
	response := success("read", object{"tabs": value([]object{})})
	response["meta"] = value(object{"access_settings": value(policy)})
	if cliSummaryNow(response, "tabs.list").object("accessSettings").text("settingsRevision") != revision {
		t.Fatal("agent summary lost updated settings")
	}
	if mcpResponse(response, "tabs.list", nil).object("structuredContent").object("accessSettings").text("settingsRevision") != revision {
		t.Fatal("MCP output lost updated settings")
	}
	policy = accessSettingsFixture("00000000-0000-4000-8000-000000000002", true)
	d.handle(extension, object{"type": value("extension.access_update"), "accessEnabled": value(true), "enabledWindow": value(object{"windowId": value(7), "enabledAt": value(100)}), "accessSettings": value(policy)})
	if !d.snapshot()[0].object("accessSettings").object("settings").boolean("allowCreatingTabs") || !extension.access {
		t.Fatal("setting change required a reconnect or revoked existing access")
	}
	policy["reason"], policy["setting"] = value("policy_setting_disabled"), value("allowCreatingTabs")
	if text := mcpErrorDetailsText(value(policy)); !strings.Contains(text, policy.text("settingsRevision")) || !strings.Contains(text, "access.wait_for_change") {
		t.Fatal("text-only MCP client cannot discover the wait revision")
	}
}

func TestAccessSettingsNormalizationRejectsPartialOrUnboundedState(t *testing.T) {
	invalidSwitching := accessSettingsWithSwitching("00000000-0000-4000-8000-000000000001", value("false"))
	for _, policy := range []object{nil, accessSettingsFixture("invalid", true), accessSettingsFixture(strings.Repeat("x", 129), true), {"settingsRevision": value("00000000-0000-4000-8000-000000000001"), "settings": value(object{"allowCreatingTabs": value("true")})}, invalidSwitching} {
		if normalizeAccessSettingsSnapshot(policy) != nil {
			t.Fatal("invalid access settings accepted")
		}
	}
}

func TestAccessSettingsTabLimit(t *testing.T) {
	revision := "00000000-0000-4000-8000-000000000001"
	settings := accessSettingsFields(true)
	settings["maxAiTabs"] = value(3)
	snapshot := normalizeAccessSettingsSnapshot(object{"settingsRevision": value(revision), "settings": value(settings)})
	if snapshot == nil || snapshot.Settings.MaxAiTabs.Value != 3 {
		t.Fatalf("tab limit missing from normalized policy: %s", value(snapshot))
	}
	for _, invalid := range []json.RawMessage{value(0), value(-1), value(1.5), value("3")} {
		settings["maxAiTabs"] = invalid
		if normalizeAccessSettingsSnapshot(object{"settingsRevision": value(revision), "settings": value(settings)}) != nil {
			t.Fatalf("invalid tab limit accepted: %s", invalid)
		}
	}
}

func TestAccessSettingsSwitchingDefaultsOnForOlderExtensions(t *testing.T) {
	revision := "00000000-0000-4000-8000-000000000001"
	legacy := normalizeAccessSettingsSnapshot(accessSettingsFixture(revision, true))
	if legacy == nil || !legacy.Settings.AllowSwitchingActiveTabs {
		t.Fatalf("an extension without the switching gate must report activation as allowed: %+v", legacy)
	}
	if snapshot := normalizeAccessSettingsSnapshot(accessSettingsWithSwitching(revision, value(false))); snapshot == nil || snapshot.Settings.AllowSwitchingActiveTabs {
		t.Fatalf("an explicit false switching setting was not preserved: %+v", snapshot)
	}
}

func TestAccessDeniedRecoveryDoesNotAssumeWindowAccessIsDisabled(t *testing.T) {
	for _, recovery := range []object{daemonErrorRecovery("ACCESS_DENIED"), cliErrorRecovery("ACCESS_DENIED")} {
		hint := recovery.text("hint")
		if recovery.boolean("retry") || strings.Contains(hint, "Access is off for this window") || !strings.Contains(hint, "If access is disabled") || !strings.Contains(hint, "granted tab/window") {
			t.Fatalf("misleading access recovery: %s", value(recovery))
		}
	}
}
