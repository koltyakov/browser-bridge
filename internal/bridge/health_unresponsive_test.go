package bridge

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// shortHealthBudget makes the health.ping budget testable without waiting
// the production five seconds.
func shortHealthBudget(t *testing.T, budget time.Duration) {
	t.Helper()
	previous := healthResponseBudget
	healthResponseBudget = budget
	t.Cleanup(func() { healthResponseBudget = previous })
}

// awaitPeerMessage waits for a message the daemon sends from a timer.
func awaitPeerMessage(t *testing.T, p *peer, wait time.Duration) object {
	t.Helper()
	select {
	case item := <-p.out:
		p.queuedBytes.Add(-item.bytes)
		message, err := decodeObject(item.payload)
		if err != nil {
			t.Fatal(err)
		}
		return message
	case <-time.After(wait):
		t.Fatal("expected peer message")
		return nil
	}
}

func assertNoPeerMessage(t *testing.T, p *peer) {
	t.Helper()
	select {
	case item := <-p.out:
		t.Fatalf("unexpected peer message: %s", item.payload)
	default:
	}
}

// routeLocked routes like the daemon's connection handlers, which hold d.mu;
// the health budget timer takes the same lock from its own goroutine.
func routeLocked(d *daemon, p *peer, request object) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.route(p, request)
}

func TestHealthPingReportsSilentExtensionAsUnresponsive(t *testing.T) {
	shortHealthBudget(t, 25*time.Millisecond)
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	d.identity(extension, object{"browserName": value("chrome"), "profileLabel": value("Work")})
	for _, diagnostics := range []bool{false, true} {
		started := time.Now()
		routeLocked(d, agent, newRequest("health.ping", object{"diagnostics": value(diagnostics)}, nil, 0))
		routed := serviceNextMessage(t, extension).object("request")
		if deadline := routed.object("meta").number("deadline_ms"); deadline > time.Now().Add(time.Second).UnixMilli() {
			t.Fatalf("extension deadline ignores the health budget: %d", deadline)
		}

		response := awaitPeerMessage(t, agent, 5*time.Second).object("response")
		if elapsed := time.Since(started); elapsed > 2*time.Second {
			t.Fatalf("health waited %s instead of its budget", elapsed)
		}
		health := response.object("result")
		if !response.boolean("ok") || health.text("daemon") != "ok" || health.text("extension") != "unresponsive" {
			t.Fatalf("silent extension was not reported as unresponsive: %s", value(response))
		}
		if !health.boolean("extensionConnected") || !jsonEqual(health["connectedExtensions"], value(d.snapshot())) {
			t.Fatalf("a live connection must stay listed: %s", value(health))
		}
		silent := health.object("unresponsiveExtension")
		if silent.text("extensionId") != extension.id || silent.number("waitedMs") != 25 {
			t.Fatalf("unresponsive extension not identified: %s", value(health))
		}
		// Access is unknown, and the daemon's versions must not stand in for
		// the extension's.
		if health["access"] != nil || health["extensionVersion"] != nil || health["extensionId"] != nil || !jsonEqual(health["extension_supported_versions"], value([]string{})) {
			t.Fatalf("daemon reported unverified extension state: %s", value(health))
		}
		if (health["recovery"] != nil) != diagnostics {
			t.Fatalf("diagnostics=%t not honored: %s", diagnostics, value(health))
		}
		if meta := response.object("meta"); meta.text("method") != "health.ping" || meta.object("timing") == nil {
			t.Fatalf("response metadata missing: %s", value(meta))
		}

		canceled := serviceNextMessage(t, extension)
		if canceled.text("type") != "extension.request_cancelled" || canceled.text("requestId") != routed.text("id") {
			t.Fatalf("abandoned ping was not canceled in the browser: %s", value(canceled))
		}
		// A reply that arrives after the daemon answered is dropped.
		d.mu.Lock()
		d.response(extension, success(routed.text("id"), object{"extension": value("ok")}))
		pending := len(d.pending)
		d.mu.Unlock()
		assertNoPeerMessage(t, agent)
		if pending != 0 {
			t.Fatal("abandoned ping stayed pending")
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.processed != 2 || d.failed != 2 {
		t.Fatalf("unresponsive pings must count as failed: processed=%d failed=%d", d.processed, d.failed)
	}
}

func TestHealthPingWithinBudgetKeepsExtensionHealth(t *testing.T) {
	shortHealthBudget(t, time.Hour)
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	routeLocked(d, agent, newRequest("health.ping", object{}, nil, 0))
	routed := serviceNextMessage(t, extension).object("request")
	d.mu.Lock()
	d.response(extension, success(routed.text("id"), object{"extension": value("ok"), "extensionVersion": value("1.2.3"), "access": value(object{"enabled": value(true), "routeReady": value(true), "routeTabId": value(7), "reason": value("enabled")})}))
	d.mu.Unlock()
	response := serviceNextMessage(t, agent).object("response")
	health := response.object("result")
	if !response.boolean("ok") || health.text("extension") != "ok" || health.text("extensionVersion") != "1.2.3" || !health.object("access").boolean("routeReady") || health["unresponsiveExtension"] != nil {
		t.Fatalf("responsive extension health changed: %s", value(response))
	}
	assertNoPeerMessage(t, extension)
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.failed != 0 {
		t.Fatal("a normal ping counted as failed")
	}
}

func TestHealthBudgetAppliesOnlyToHealthPing(t *testing.T) {
	shortHealthBudget(t, 25*time.Millisecond)
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	routeLocked(d, agent, newRequest("page.get_state", object{}, nil, 0))
	routed := serviceNextMessage(t, extension).object("request")
	if deadline := routed.object("meta").number("deadline_ms"); deadline < time.Now().Add(10*time.Second).UnixMilli() {
		t.Fatalf("health budget shortened another method: %d", deadline)
	}
	time.Sleep(75 * time.Millisecond)
	assertNoPeerMessage(t, agent)
}

func TestUnresponsiveHealthGuidance(t *testing.T) {
	shortHealthBudget(t, 10*time.Millisecond)
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	extension := serviceTestPeer(t, d, "extension")
	d.identity(extension, object{"browserName": value("chrome"), "browserExtensionId": value(publishedExtensionID), "profileLabel": value("Work")})
	routeLocked(d, agent, newRequest("health.ping", object{"diagnostics": value(true)}, nil, 0))
	response := awaitPeerMessage(t, agent, 5*time.Second).object("response")
	health := response.object("result")

	report := object{"manifestInstalled": value(true), "daemonReachable": value(true), "diagnosticFailures": value([]string{}), "unwritableBridgePaths": value([]string{}), "nativeHostManifestIssues": value([]object{}), "browserManifests": value([]object{}), "daemonRestarts": value(object{"restartLoop": value(false)}), "transport": value(object{"kind": value("socket"), "local": value(true), "proxyConfigured": value(false)})}
	mcpDoctorResolve(report, health, object{"activeExtensions": value(1)}, object{}, nil, []string{publishedExtensionID})
	var issues []string
	if err := json.Unmarshal(report["issues"], &issues); err != nil {
		t.Fatal(err)
	}
	if !stringIn("extension_unresponsive", issues) || stringIn("access_disabled", issues) || stringIn("protocol_mismatch", issues) {
		t.Fatalf("doctor issues mislead for a stalled extension: %v", issues)
	}
	if !report.boolean("extensionConnected") || !report.boolean("extensionUnresponsive") {
		t.Fatalf("doctor lost the connection state: %s", value(report))
	}

	summary := cliText(cliSummarize(response, "health.ping", 1700000000000), "summary")
	if !strings.Contains(summary, "connected (1: chrome/Work*), but not responding") || strings.Contains(summary, "Access:") {
		t.Fatalf("status summary hides the stalled extension: %q", summary)
	}

	destination := object{"reachable": value(true), "extensionConnected": value(true), "extensionUnresponsive": value(true)}
	if text := destinationStatusSummary("lab", destination); !strings.Contains(text, "not responding") || strings.Contains(text, "access.request") {
		t.Fatalf("destination status suggests access for a stalled extension: %q", text)
	}
}
