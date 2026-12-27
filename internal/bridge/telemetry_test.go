package bridge

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPerformRecoveryNeverSuggestsReplayingDispatchedSequences(t *testing.T) {
	for _, details := range []object{nil, {"completed": value(1)}, {"completed": value(0), "failedStep": value(object{"index": value(0)})}} {
		response := object{"ok": value(false), "error": value(object{
			"code": value("TIMEOUT"), "details": value(details),
			"recovery": value(object{"retry": value(true), "hint": value("Retry once"), "alternativeMethod": value("page.handle_dialog")}),
		})}
		protectResponseRecovery(response, "input.perform", true)
		recovery := response.object("error").object("recovery")
		if recovery.boolean("retry") || !strings.Contains(recovery.text("hint"), "do not replay") {
			t.Fatalf("unsafe perform recovery: %s", value(response))
		}
		if recovery.text("alternativeMethod") != "page.handle_dialog" {
			t.Fatal("perform recovery lost the specific alternative method")
		}
	}
	response := object{"ok": value(false), "error": value(object{
		"details":  value(object{"dispatched": value(false)}),
		"recovery": value(object{"retry": value(true)}),
	})}
	protectResponseRecovery(response, "input.perform", true)
	if !response.object("error").object("recovery").boolean("retry") {
		t.Fatal("an explicitly undispatched sequence lost its safe retry policy")
	}
}

func TestSensitiveReadRecoveryWarningIsIdempotent(t *testing.T) {
	const warning = "Sensitive reads are never retried automatically."
	const guidance = "Ask the user to enable response body reads."
	for _, hint := range []string{guidance, warning + " " + guidance, warning + " " + warning + " " + guidance, "", warning} {
		response := object{"ok": value(false), "error": value(object{
			"code": value("ACCESS_DENIED"),
			"recovery": value(object{
				"retry": value(true), "retryAfterMs": value(100),
				"hint": value(hint), "alternativeMethod": value("access.wait_for_change"),
			}),
		})}
		for i := 0; i < 2; i++ {
			protectResponseRecovery(response, "sensitive.read", false)
			recovery := response.object("error").object("recovery")
			if strings.Count(recovery.text("hint"), warning) != 1 || recovery.boolean("retry") || recovery["retryAfterMs"] != nil {
				t.Fatalf("repeated or unsafe sensitive recovery: %s", value(recovery))
			}
			if recovery.text("alternativeMethod") != "access.wait_for_change" {
				t.Fatal("sensitive recovery lost its policy-change alternative")
			}
			if strings.Contains(hint, guidance) && recovery.text("hint") != warning+" "+guidance {
				t.Fatalf("sensitive recovery lost guidance: %s", value(recovery))
			}
		}
	}
}

func TestRecoveryTelemetryWindowLoopsAndSaturation(t *testing.T) {
	now := time.UnixMilli(1000000)
	telemetry := recoveryTelemetry{now: func() time.Time { return now }}
	for i := 0; i < 3; i++ {
		telemetry.record("request_outcome", "dom.query", false)
	}
	telemetry.record("request_outcome", "dom.query", true)
	snapshot := telemetry.snapshot("daemon")
	event := snapshot.object("events").object("request_outcome")
	if !snapshot.boolean("activeLoop") || event.number("attempts") != 4 || event.number("failures") != 3 || string(event["successRate"]) != "0.25" {
		t.Fatalf("recovery summary mismatch: %s", value(snapshot))
	}
	if strings.Contains(string(value(snapshot)), "dom.query") {
		t.Fatal("public recovery telemetry exposed grouping keys")
	}
	if normalizeRecovery(snapshot, "daemon") == nil || normalizeRecovery(snapshot, "routedExtension") != nil {
		t.Fatal("scope validation failed")
	}
	now = now.Add(61 * time.Second)
	if telemetry.snapshot("daemon").boolean("activeLoop") {
		t.Fatal("expired loop remained active")
	}
	for i := 0; i < 10001; i++ {
		telemetry.record("request_outcome", "page.get_text", true)
	}
	event = telemetry.snapshot("daemon").object("events").object("request_outcome")
	if !event.boolean("saturated") || event.number("attempts") != 10000 || event.number("successes")+event.number("failures") != 10000 || string(event["successRate"]) != "null" {
		t.Fatal("saturation exposed misleading counts/rates")
	}
	now = now.Add(306 * time.Second)
	if telemetry.snapshot("daemon").object("events").object("request_outcome").number("attempts") != 0 {
		t.Fatal("expired buckets remain in rolling summary")
	}
}

func TestRecoveryNormalizationRejectsImpossibleExtensionCounters(t *testing.T) {
	telemetry := recoveryTelemetry{}
	telemetry.record("request_outcome", "method", true)
	snapshot := telemetry.snapshot("routedExtension")
	events := snapshot.object("events")
	event := events.object("request_outcome")
	event["failures"] = value(999)
	events["request_outcome"] = value(event)
	snapshot["events"] = value(events)
	if normalizeRecovery(snapshot, "routedExtension") != nil {
		t.Fatal("impossible counts accepted")
	}
	snapshot = telemetry.snapshot("routedExtension")
	events = snapshot.object("events")
	event = events.object("request_outcome")
	event["lastEventAt"] = value(time.Now().Add(time.Hour).UnixMilli())
	events["request_outcome"] = value(event)
	snapshot["events"] = value(events)
	if normalizeRecovery(snapshot, "routedExtension") != nil {
		t.Fatal("future event accepted")
	}
}

func TestDaemonHealthAuthoritativeFieldsAndRetryTelemetry(t *testing.T) {
	d := serviceTestDaemon(t)
	d.config.network, d.config.bind, d.config.address = "tcp", "0.0.0.0:9223", "127.0.0.1:9223"
	d.recordOutcome("health.ping", nil, false)
	meta := object{"source": value("mcp"), "automatic_retry": value(object{"attempt": value(2), "reason": value("retryable_error")})}
	d.recordOutcome("dom.query", meta, false)
	forged := object{"daemonVersion": value("forged"), "socketPath": value("forged"), "connectedExtensions": value([]string{"forged"}), "protocol_version": value("999.9"), "supported_versions": value([]string{"1.2", "secret"}), "extension": value("ok"), "extensionVersion": value("1.2.3"), "unknown": value("secret"), "access": value(object{"enabled": value(true), "windowId": value(-1), "reason": value("private"), "secret": value("hidden")}), "debugger": value(object{"status": value("active"), "attachedTabCount": value(20000), "heldTabCount": value(-1), "recentReason": value("debugger_conflict")})}
	health := d.health(forged, true)
	if health.text("daemonVersion") != version || health.text("socketPath") != d.config.address || health.text("protocol_version") != protocolVersion() || health["unknown"] != nil || strings.Contains(string(value(health)), "forged") || strings.Contains(string(value(health)), "secret") || health.object("access")["windowId"] != nil || health.object("debugger").number("attachedTabCount") != 10000 || !health.object("proxy").boolean("enabled") {
		t.Fatalf("health normalization failed: %s", value(health))
	}
	events := health.object("recovery").object("daemon").object("events")
	if events.object("request_outcome").number("attempts") != 1 || events.object("automatic_mcp_retry").number("failures") != 1 {
		t.Fatal("diagnostics or retry marker incorrectly counted")
	}
	meta["automatic_retry"] = value(object{"attempt": value(2), "reason": value("retryable_error"), "extra": value(true)})
	d.recordOutcome("dom.query", meta, true)
	if d.telemetry.snapshot("daemon").object("events").object("automatic_mcp_retry").number("attempts") != 1 {
		t.Fatal("forged retry marker counted")
	}
}

func TestDaemonHealthAdvertisesNativeUpdateSupportWithoutTrustingExtensionClaims(t *testing.T) {
	beforeFeed, beforeKeys := nativeUpdateFeedURL, nativeUpdateKeysJSON
	t.Cleanup(func() { nativeUpdateFeedURL, nativeUpdateKeysJSON = beforeFeed, beforeKeys })
	d := serviceTestDaemon(t)
	for _, legacy := range []bool{false, true} {
		nativeUpdateFeedURL, nativeUpdateKeysJSON = "", ""
		if legacy {
			nativeUpdateFeedURL = "https://example.com/legacy-feed"
		}
		result := d.health(object{"nativeUpdateSupported": value(legacy)}, true)
		if result.boolean("nativeUpdateSupported") == legacy {
			t.Fatal("extension claim overrode native update capability", result)
		}
		if result := d.health(object{"nativeUpdateSupported": value(true)}, false); result["nativeUpdateSupported"] != nil {
			t.Fatal("diagnostic capability leaked into lightweight health", result)
		}
	}
}

func TestDaemonLogsSanitizeIncidentalDataAndBoundStorage(t *testing.T) {
	d := serviceTestDaemon(t)
	d.pushServiceLog(object{"token": value("secret"), "url": value("https://user:password@example.com/?q=private#fragment"), "filename": value("/Users/person/private/evidence.json"), "message": value("Authorization: Bearer hidden\nCookie: a=secret\nfailed /home/user/private/file.txt")})
	encoded := string(value(d.logs))
	for _, secret := range []string{"password", "private", "hidden", "a=secret", "fragment", "/Users/person", "/home/user"} {
		if strings.Contains(encoded, secret) {
			t.Fatalf("log leaked %q: %s", secret, encoded)
		}
	}
	for i := 0; i < 210; i++ {
		d.pushServiceLog(object{"index": value(i)})
	}
	if len(d.logs) != 200 || d.logs[0].number("index") != 10 {
		t.Fatal("log ring exceeded bound or retained oldest entries")
	}
}

func TestSharedIncidentalRedactionFixtures(t *testing.T) {
	data, err := os.ReadFile("../../protocol/fixtures/incidental-redaction.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []struct {
		Input     string   `json:"input"`
		Forbidden []string `json:"forbidden"`
	}
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range fixtures {
		d := serviceTestDaemon(t)
		d.pushServiceLog(object{"message": value("failed " + fixture.Input), "url": value(fixture.Input)})
		for _, secret := range fixture.Forbidden {
			if strings.Contains(string(value(d.logs)), secret) {
				t.Fatalf("log retained %q for %s", secret, fixture.Input)
			}
		}
	}
}

func TestDaemonRequestMetadataNormalization(t *testing.T) {
	meta := object{"protocol_version": value(17), "token_budget": value("invalid"), "source": value("foreign"), "mcp_era": value("modern"), "automatic_retry": value(object{"attempt": value(2), "reason": value("retryable_error")}), "agent_session": value("bad session"), "custom": value("preserved")}
	normalizeDaemonRequestMeta(meta)
	if meta.text("protocol_version") != protocolVersion() || string(meta["token_budget"]) != "null" || meta.text("custom") != "preserved" {
		t.Fatal("metadata defaults changed")
	}
	for _, key := range []string{"source", "mcp_era", "automatic_retry", "agent_session"} {
		if _, exists := meta[key]; exists {
			t.Fatalf("untrusted metadata retained %s", key)
		}
	}
	meta = object{"source": value("mcp"), "mcp_era": value("modern"), "automatic_retry": value(object{"attempt": value(2), "reason": value("retryable_error")}), "agent_session": value("  session:123  "), "token_budget": value(500)}
	normalizeDaemonRequestMeta(meta)
	if meta.text("source") != "mcp" || meta.text("mcp_era") != "modern" || meta.object("automatic_retry").number("attempt") != 2 || meta.text("agent_session") != "session:123" || meta.number("token_budget") != 500 {
		t.Fatal("valid caller metadata was dropped")
	}
}

func TestDaemonHealthDropsExtensionCostEnvelope(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	d.identity(extension, object{"browserName": value("chrome"), "browserExtensionId": value("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")})
	d.identity(extension, object{"browserName": value(strings.Repeat("x", 129)), "browserExtensionId": value("invalid")})
	if extension.identity.text("browserName") != "chrome" || extension.identity["browserExtensionId"] != nil {
		t.Fatal("invalid extension identity was accepted")
	}
	d.route(agent, newRequest("health.ping", object{}, nil, 0))
	r := serviceNextMessage(t, extension).object("request")
	response := success(r.text("id"), object{"extension": value("ok")})
	response["meta"] = value(object{"method": value("forged"), "approx_tokens": value(999), "transport_cost_class": value("high")})
	d.response(extension, response)
	meta := serviceNextMessage(t, agent).object("response").object("meta")
	if len(meta) != 3 || meta.object("timing") == nil || meta.text("method") != "health.ping" || meta.text("protocol_version") != protocolVersion() {
		t.Fatal("health reconstruction retained extension cost metadata")
	}
}

func TestDaemonHealthCompactAndDiagnosticResponses(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	d.identity(extension, object{"browserName": value("chrome"), "profileLabel": value("Work")})
	telemetry := recoveryTelemetry{}
	source := object{
		"extension": value("ok"), "extensionVersion": value("1.2.3"),
		"supported_versions": value([]string{protocolVersion()}),
		"access":             value(object{"enabled": value(true), "routeReady": value(true), "routeTabId": value(12), "reason": value("enabled")}),
		"loadedBuild":        value(object{"workerId": value("12345678-1234-1234-1234-123456789abc"), "startedAt": value("2026-10-24T00:00:00Z"), "sourceDigest": value[*string](nil)}),
		"debugger":           value(object{"status": value("idle")}),
		"capture":            value(object{"state": value("stopped")}),
		"domBaselines":       value(object{"baselineCount": value(0)}),
		"recovery":           value(telemetry.snapshot("routedExtension")),
	}
	for _, params := range []object{{}, {"diagnostics": value(false)}, {"diagnostics": value(true)}} {
		diagnostics := params.boolean("diagnostics")
		d.route(agent, newRequest("health.ping", params, nil, 0))
		routed := serviceNextMessage(t, extension).object("request")
		if !jsonEqual(routed["params"], value(params)) {
			t.Fatalf("ping options changed in transit: %s", value(routed))
		}
		// Older extensions may still send their full report for compact pings.
		d.response(extension, success(routed.text("id"), source))
		response := serviceNextMessage(t, agent).object("response")
		health := response.object("result")
		if !response.boolean("ok") || health.text("daemon") != "ok" || !health.boolean("extensionConnected") || health.text("extensionVersion") != "1.2.3" || !health.object("access").boolean("routeReady") || health.object("access").number("routeTabId") != 12 || !jsonEqual(health["extension_supported_versions"], value([]string{protocolVersion()})) || !jsonEqual(health["connectedExtensions"], value(d.snapshot())) {
			t.Fatalf("ping lost core readiness or routing fields: %s", value(response))
		}
		for _, key := range []string{"loadedBuild", "debugger", "capture", "domBaselines", "recovery", "socketPath", "transport", "proxy"} {
			if (health[key] != nil) != diagnostics {
				t.Fatalf("diagnostics=%t: unexpected %s in %s", diagnostics, key, value(health))
			}
		}
		if diagnostics && health.object("recovery").object("routedExtension") == nil {
			t.Fatal("diagnostic ping lost extension recovery telemetry")
		}
		if !diagnostics && len(value(health)) > 1024 {
			t.Fatalf("compact ping exceeded 1 KiB: %s", value(health))
		}
	}
}

func TestHealthIdentifiesRespondingProfileWithoutPinningIt(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	first := serviceTestPeer(t, d, "extension")
	second := serviceTestPeer(t, d, "extension")
	second.active = 2
	for _, target := range []*peer{second, first} {
		meta := object{}
		if target == first {
			meta["target_extension"] = value(first.id)
		}
		d.route(agent, newRequest("health.ping", nil, meta, 0))
		ping := serviceNextMessage(t, target).object("request")
		d.response(target, success(ping.text("id"), object{
			"extension":   value("ok"),
			"extensionId": value("forged"),
			"access":      value(object{"enabled": value(true), "routeReady": value(true), "routeTabId": value(42)}),
		}))
		response := serviceNextMessage(t, agent).object("response")
		mcp := mcpResponse(response, "health.ping", nil)
		evidence := mcp.object("structuredContent").object("evidence")
		if evidence.text("extensionId") != target.id || evidence.object("access").number("routeTabId") != 42 || !strings.Contains(string(mcp["content"]), target.id) {
			t.Fatalf("health did not pair the tab with the responding connection: %s", value(mcp))
		}
	}
	d.route(agent, newRequest("page.get_state", nil, nil, 42))
	if err := serviceNextMessage(t, agent).object("response").object("error"); err.object("details").text("reason") != "ambiguous_browser_target" {
		t.Fatalf("health must not implicitly select a profile: %s", value(err))
	}
	assertNoPeerMessage(t, first)
	assertNoPeerMessage(t, second)
}

func TestProfileRoutingFailuresReachDiagnosticsWithoutBrowserData(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	enabled := serviceTestPeer(t, d, "extension")
	disabled := serviceTestPeer(t, d, "extension")
	disabled.access = false
	d.identity(enabled, object{"profileLabel": value("private-profile")})
	meta := object{
		"source":  value("mcp"),
		"mcp_era": value("legacy"),
		"caller":  value(reportedCaller(object{"name": value("local-agent-mode-browser-bridge")})),
	}
	// Only one profile has access, but the caller hasn't selected it.
	fill := object{"target": value(object{"selector": value("#name")}), "value": value("private-input")}
	params := object{"steps": value([]object{{"method": value("input.fill"), "params": value(fill)}})}
	d.route(agent, newRequest("input.perform", params, meta, 42))
	response := serviceNextMessage(t, agent).object("response")
	err := response.object("error")
	if err.text("code") != "TAB_MISMATCH" || string(err.object("details")["dispatched"]) != "false" || err.object("recovery").boolean("retry") || !strings.Contains(err.object("recovery").text("hint"), "extensionId") {
		t.Fatalf("expected profile selection guidance before dispatch: %s", value(err))
	}
	mcp := mcpResponse(response, "input.perform", params)
	if !strings.Contains(string(mcp["content"]), "ambiguous_browser_target") || strings.Contains(string(mcp["content"]), "private-profile") || !strings.Contains(string(mcp["structuredContent"]), enabled.id) {
		t.Fatalf("routing text should give the reason and keep connections in structured details: %s", value(mcp))
	}
	meta["target_extension"] = value("private-expired-connection")
	d.route(agent, newRequest("page.get_state", nil, meta, 42))
	serviceNextMessage(t, agent)
	assertNoPeerMessage(t, enabled)
	assertNoPeerMessage(t, disabled)

	d.route(agent, newRequest("log.tail", nil, nil, 0))
	response = serviceNextMessage(t, agent).object("response")
	logs := response.object("result")
	if !strings.Contains(string(mcpResponse(response, "log.tail", nil)["structuredContent"]), "ambiguous_browser_target") {
		t.Fatal("compact log omitted the routing failure reason")
	}
	var entries []object
	if json.Unmarshal(logs["entries"], &entries) != nil || len(entries) != 2 {
		t.Fatalf("expected one log per rejected call: %s", value(logs))
	}
	if entries[0].object("caller").text("name") != "Claude Desktop" || entries[0].text("code") != "TAB_MISMATCH" || entries[0].boolean("ok") || string(entries[0]["dispatched"]) != "false" {
		t.Fatalf("missing caller or failure context: %s", value(entries[0]))
	}
	for _, secret := range []string{"private-", enabled.id, disabled.id} {
		if strings.Contains(string(logs["entries"]), secret) {
			t.Fatalf("log exposed request or profile data: %s", value(logs))
		}
	}
	report := object{"transport": value(object{}), "manifestInstalled": value(true), "daemonReachable": value(true)}
	health := d.health(object{"access": value(object{"enabled": value(true), "routeReady": value(true)})}, false)
	mcpDoctorResolve(report, health, nil, logs, nil, nil)
	if !jsonEqual(report["recentCauses"], value([]string{"ambiguous_browser_target", "browser_target_disconnected"})) || !strings.Contains(string(report["nextSteps"]), "tabs.list") || string(report["issues"]) != "[]" {
		t.Fatalf("routing errors misdiagnosed as readiness problems: %s", value(report))
	}
}

func TestDoctorRetainsStaleTargetHealthFailureButNotRoutineProbes(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	meta := object{"source": value("mcp"), "target_extension": value("expired-profile-id")}
	d.route(agent, newRequest("health.ping", nil, meta, 0))
	rejected := serviceNextMessage(t, agent).object("response")
	if rejected.object("error").object("details").text("reason") != "browser_target_disconnected" {
		t.Fatalf("expected a stale connection rejection: %s", value(rejected))
	}
	assertNoPeerMessage(t, extension)

	// Ordinary failures and the doctor's own successful ping are not routing events.
	d.pushServiceLog(object{"method": value("health.ping"), "ok": value(false), "reason": value("extension_disconnected"), "code": value("EXTENSION_DISCONNECTED")})
	d.pushServiceLog(object{"method": value("health.ping"), "ok": value(true), "reason": value("ambiguous_browser_target")})
	d.route(agent, newRequest("health.ping", nil, nil, 0))
	ping := serviceNextMessage(t, extension).object("request")
	d.response(extension, success(ping.text("id"), object{"access": value(object{"enabled": value(true), "routeReady": value(true)})}))
	health := serviceNextMessage(t, agent).object("response").object("result")
	d.route(agent, newRequest("log.tail", nil, nil, 0))
	logs := serviceNextMessage(t, agent).object("response").object("result")
	report := object{"transport": value(object{}), "manifestInstalled": value(true), "daemonReachable": value(true)}
	mcpDoctorResolve(report, health, nil, logs, nil, nil)
	var events []object
	if json.Unmarshal(report["recentEvents"], &events) != nil || len(events) != 1 || events[0].text("method") != "health.ping" || events[0].text("source") != "mcp" || string(events[0]["ok"]) != "false" {
		t.Fatalf("expected only the rejected targeted ping: %s", report["recentEvents"])
	}
	if !jsonEqual(report["recentCauses"], value([]string{"browser_target_disconnected"})) || string(report["issues"]) != "[]" || !strings.Contains(string(report["nextSteps"]), "extensionId") {
		t.Fatalf("stale target misdiagnosed as a readiness failure: %s", value(report))
	}
}

func TestDaemonHealthWithoutExtensionAndInvalidDiagnostics(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	for _, diagnostics := range []bool{false, true} {
		d.route(agent, newRequest("health.ping", object{"diagnostics": value(diagnostics)}, nil, 0))
		health := serviceNextMessage(t, agent).object("response").object("result")
		if health.text("daemon") != "ok" || health.boolean("extensionConnected") || health["extensionId"] != nil || !jsonEqual(health["connectedExtensions"], value([]object{})) || (health["recovery"] != nil) != diagnostics {
			t.Fatalf("disconnected health mismatch: %s", value(health))
		}
	}
	for _, invalid := range []json.RawMessage{value("true"), value(1), value(0), value[*bool](nil), value(object{}), value([]bool{})} {
		d.route(agent, newRequest("health.ping", object{"diagnostics": invalid}, nil, 0))
		response := serviceNextMessage(t, agent).object("response")
		if response.boolean("ok") || response.object("error").text("code") != "INVALID_REQUEST" {
			t.Fatalf("invalid diagnostics accepted: %s", value(response))
		}
	}
}

func TestUncertainActionRecoveryNeverSuggestsRetry(t *testing.T) {
	respond := func(code string, details object) object {
		return object{"ok": value(false), "error": value(object{
			"code": value(code), "details": value(details),
			"recovery": value(object{"retry": value(true), "retryAfterMs": value(1000), "hint": value("Retry once")}),
		})}
	}
	for _, action := range []struct {
		method string
		params object
	}{
		{"input.click", nil}, {"navigation.reload", nil}, {"patch.apply_dom", nil},
		{"tabs.create", nil}, {"tabs.close", nil}, {"tabs.activate", nil},
		{"page.handle_dialog", nil}, {"download.start", nil}, {"download.cancel", nil},
		{"page.get_console", object{"clear": value(true)}},
		{"page.get_network", object{"clear": value(true)}},
		{"page.get_network", object{"source": value("cdp"), "capture": value("stop")}},
	} {
		method := action.method
		for _, code := range uncertainOutcomeCodes {
			response := respond(code, nil)
			protectResponseRecovery(response, action.method, replayHazard(action.method, action.params))
			err := response.object("error")
			if recovery := err.object("recovery"); recovery.boolean("retry") || recovery["retryAfterMs"] != nil || !strings.Contains(recovery.text("hint"), "do not replay") {
				t.Fatalf("%s %s suggests a replay: %s", method, code, value(response))
			}
			if !err.object("details").boolean("outcomeUncertain") {
				t.Fatalf("%s %s does not report an uncertain outcome", method, code)
			}
		}
		for name, response := range map[string]object{
			"undispatched": respond("TIMEOUT", object{"dispatched": value(false)}),
			"not started":  respond("TIMEOUT", object{"aftermath": value(object{"dispatch": value("not_started")})}),
			"rejected":     respond("BRIDGE_BUSY", nil),
		} {
			protectResponseRecovery(response, action.method, replayHazard(action.method, action.params))
			if !response.object("error").object("recovery").boolean("retry") {
				t.Fatalf("%s %s lost its safe retry advice", name, method)
			}
		}
	}
	// Some frames kept their patches before another one turned out to be busy.
	partial := respond("BRIDGE_BUSY", object{"committedFrames": value([]int{0, 9}), "outcomeUncertain": value(true)})
	protectResponseRecovery(partial, "patch.commit_session_baseline", replayHazard("patch.commit_session_baseline", nil))
	if recovery := partial.object("error").object("recovery"); recovery.boolean("retry") || recovery["retryAfterMs"] != nil {
		t.Fatalf("a partly finished commit suggests a replay: %s", value(partial))
	}
	for method, params := range map[string]object{"page.get_state": nil, "page.get_console": {"clear": value(false)}} {
		read := respond("TIMEOUT", nil)
		protectResponseRecovery(read, method, replayHazard(method, params))
		if err := read.object("error"); !err.object("recovery").boolean("retry") || err.object("details")["outcomeUncertain"] != nil {
			t.Fatalf("a read lost its retry advice: %s", value(read))
		}
	}
	for method, details := range map[string]object{"input.perform": {"completed": value(1)}, "webmcp.execute_tool": nil} {
		response := respond("EXTENSION_DISCONNECTED", details)
		protectResponseRecovery(response, method, true)
		if err := response.object("error"); err.object("recovery").boolean("retry") || !err.object("details").boolean("outcomeUncertain") {
			t.Fatalf("%s does not report an uncertain outcome: %s", method, value(response))
		}
	}
	known := respond("INTERNAL_ERROR", object{"outcomeUncertain": value(false)})
	protectResponseRecovery(known, "input.perform", true)
	if string(known.object("error").object("details")["outcomeUncertain"]) != "false" {
		t.Fatal("the daemon overruled the extension's own evidence")
	}
}
