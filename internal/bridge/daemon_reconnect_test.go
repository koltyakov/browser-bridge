package bridge

import (
	"sync"
	"testing"
	"time"

	"github.com/koltyakov/browser-bridge/internal/protocol"
)

func TestRequestsWaitForAReconnectingBrowser(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	old := serviceTestPeer(t, d, "extension")
	d.identity(old, object{"browserName": value("chrome")})
	d.disconnect(old)
	d.mu.Lock()
	d.route(agent, newRequest("page.get_state", nil, object{"target_browser": value("chrome")}, 12))
	parked := len(d.parked)
	d.mu.Unlock()
	if parked != 1 || len(agent.out) != 0 {
		t.Fatalf("request failed instead of waiting: parked=%d queued=%d", parked, len(agent.out))
	}
	fresh := serviceTestPeer(t, d, "extension")
	fresh.identityDue = time.Now().Add(identityGrace)
	d.mu.Lock()
	d.handleEnvelope(fresh, object{"type": value("extension.identity"), "mutationScheduling": value(true), "tokenEstimates": value(true)}, nil)
	d.handleEnvelope(fresh, object{"type": value("extension.access_update"), "accessEnabled": value(true)}, nil)
	if !fresh.identity.boolean("tokenEstimates") || len(d.parked) != 1 {
		d.mu.Unlock()
		t.Fatal("early estimate negotiation must leave requests waiting for browser identity")
	}
	d.handleEnvelope(fresh, object{"type": value("extension.identity"), "browserName": value("chrome")}, nil)
	d.mu.Unlock()
	if forwarded := serviceNextMessage(t, fresh); forwarded.object("request").text("method") != "page.get_state" {
		t.Fatalf("parked request was not routed to the reconnected browser: %v", forwarded)
	}
}

func TestParkedRequestsFailWithTheRoutingErrorAtTheirDeadline(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	d.lastExtensionAt = time.Now()
	d.mu.Lock()
	request := newRequest("page.get_state", nil, nil, 12)
	request[parkedUntilKey] = value(time.Now().Add(30 * time.Millisecond).UnixMilli())
	d.route(agent, request)
	d.mu.Unlock()
	time.Sleep(100 * time.Millisecond)
	response := serviceNextMessage(t, agent).object("response")
	if response.boolean("ok") || response.object("error").text("code") != "EXTENSION_DISCONNECTED" {
		t.Fatalf("unexpected expiry response: %v", response)
	}
}

func TestNoWaitWhenNoBrowserIsExpected(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	d.mu.Lock()
	d.route(agent, newRequest("page.get_state", nil, nil, 12))
	parked := len(d.parked)
	d.mu.Unlock()
	if parked != 0 || len(agent.out) != 1 {
		t.Fatal("waited for a browser that was never connected")
	}
}

func TestReconnectWaitCountsAgainstTheOperationLimit(t *testing.T) {
	now := time.Now()
	limit := protocol.MaxDaemonPendingTimeoutMS * time.Millisecond
	accepted := now.Add(-5 * time.Second).UnixMilli()
	near := func(got, want time.Duration) bool { return (got - want).Abs() < 10*time.Millisecond }
	if got := remainingOperationTimeout(limit, accepted, now); !near(got, limit-5*time.Second) {
		t.Fatalf("a parked operation got %v after a 5 s wait", got)
	}
	if got := remainingOperationTimeout(time.Second, accepted, now); got != time.Second {
		t.Fatalf("a short operation lost budget: %v", got)
	}
	if got := remainingOperationTimeout(limit, 0, now); got != limit {
		t.Fatalf("an operation that never waited lost budget: %v", got)
	}
}

func TestReconnectedRequestsDoNotExposeParkingState(t *testing.T) {
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	old := serviceTestPeer(t, d, "extension")
	d.identity(old, object{"browserName": value("chrome")})
	d.disconnect(old)
	d.mu.Lock()
	d.route(agent, newRequest("page.get_state", nil, nil, 12))
	for _, entry := range d.parked {
		if entry.request.number(parkedSinceKey) == 0 {
			t.Error("the parked request lost its acceptance time")
		}
	}
	fresh := serviceTestPeer(t, d, "extension")
	d.handleEnvelope(fresh, object{"type": value("extension.identity"), "browserName": value("chrome")}, nil)
	d.handleEnvelope(fresh, object{"type": value("extension.access_update"), "accessEnabled": value(true)}, nil)
	d.mu.Unlock()
	forwarded := serviceNextMessage(t, fresh).object("request")
	if forwarded.text("method") != "page.get_state" || forwarded[parkedSinceKey] != nil || forwarded[parkedUntilKey] != nil {
		t.Fatalf("wrong forwarded request: %s", value(forwarded))
	}
}

// A client drops the connection when any frame arrives before "registered".
func TestRegistrationAcknowledgementPrecedesRoutedMessages(t *testing.T) {
	d := sensitiveTestDaemon(t)
	stop := make(chan struct{})
	var senders sync.WaitGroup
	for range 4 {
		senders.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
				}
				d.mu.Lock()
				for p := range d.peers {
					if p.role == "extension" && len(p.out) < 8 {
						p.send(object{"type": value("host.routed")})
					}
				}
				d.mu.Unlock()
			}
		})
	}
	defer func() { close(stop); senders.Wait() }()
	for range 100 {
		serviceWirePeer(t, d, "extension")
		// Drop the peer so repeated registrations stay under the peer limit.
		d.mu.Lock()
		clear(d.peers)
		d.mu.Unlock()
	}
}

// Forwarding a mutation before the extension announced scheduling would let it
// overlap other work on its tab.
func TestMutationsWaitForSchedulingSupport(t *testing.T) {
	click := func() object { return newRequest("input.click", object{"target": value(object{})}, nil, 12) }
	early := object{"type": value("extension.identity"), "mutationScheduling": value(true), "tokenEstimates": value(true)}
	legacy := object{"type": value("extension.identity"), "browserName": value("chrome")}
	for name, test := range map[string]struct {
		announce  func(*daemon, *peer)
		scheduled bool
	}{
		"announced": {func(d *daemon, p *peer) { d.handleEnvelope(p, early, nil) }, true},
		"legacy":    {func(d *daemon, p *peer) { d.handleEnvelope(p, legacy, nil) }, false},
		"silent":    {func(d *daemon, p *peer) { d.mu.Unlock(); d.settle(p); d.mu.Lock() }, false},
	} {
		t.Run(name, func(t *testing.T) {
			// The first connection of a browser waits as well, even when waiting
			// for a disconnected browser is turned off.
			t.Setenv("BBX_RECONNECT_WAIT_MS", "0")
			d := serviceTestDaemon(t)
			agent, extension := serviceTestPeer(t, d, "agent"), serviceTestPeer(t, d, "extension")
			extension.identityDue = time.Now().Add(identityGrace)
			d.mu.Lock()
			defer d.mu.Unlock()
			d.route(agent, click())
			if len(d.parked) != 1 || len(extension.out) != 0 || len(agent.out) != 0 {
				t.Fatalf("the mutation did not wait: parked=%d forwarded=%d", len(d.parked), len(extension.out))
			}
			d.route(agent, newRequest("page.get_state", nil, nil, 12))
			if forwarded := serviceNextMessage(t, extension); forwarded.object("request").text("method") != "page.get_state" {
				t.Fatalf("a read had to wait: %v", forwarded)
			}
			test.announce(d, extension)
			var meta object
			for len(extension.out) > 0 {
				if message := serviceNextMessage(t, extension); message.text("type") == "extension.request" {
					meta = message.object("request").object("meta")
				}
			}
			if meta == nil || meta.boolean("mutation_schedule") != test.scheduled || len(d.parked) != 0 {
				t.Fatalf("wrong forwarded mutation: %s", value(meta))
			}
		})
	}
}

func TestTargetedRequestsWaitForAnUnnamedBrowser(t *testing.T) {
	d := serviceTestDaemon(t)
	agent, extension := serviceTestPeer(t, d, "agent"), serviceTestPeer(t, d, "extension")
	extension.identityDue = time.Now().Add(identityGrace)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.route(agent, newRequest("page.get_state", nil, object{"target_browser": value("chrome")}, 12))
	if len(d.parked) != 1 || len(agent.out) != 0 {
		t.Fatal("the request failed before the browser gave its name")
	}
	d.handleEnvelope(extension, object{"type": value("extension.identity"), "browserName": value("brave")}, nil)
	response := serviceNextMessage(t, agent).object("response")
	if response.object("error").text("code") != "EXTENSION_DISCONNECTED" || len(d.parked) != 0 {
		t.Fatalf("another browser answered a targeted request: %v", response)
	}
}

func TestReconnectWaitLeavesTimeForTheOperation(t *testing.T) {
	t.Setenv("BBX_RECONNECT_WAIT_MS", "9000000000000000000")
	d := serviceTestDaemon(t)
	now := time.Now()
	d.lastExtensionAt = now
	if wait := d.reconnectWait(now); wait != maxReconnectWait {
		t.Fatalf("oversized override waits %v", wait)
	}
	agent, extension := serviceTestPeer(t, d, "agent"), serviceTestPeer(t, d, "extension")
	request := newRequest("page.get_state", nil, nil, 12)
	request[parkedSinceKey] = value(now.Add(-123 * time.Second).UnixMilli())
	d.mu.Lock()
	defer d.mu.Unlock()
	d.route(agent, request)
	response := serviceNextMessage(t, agent).object("response")
	details := response.object("error").object("details")
	if len(extension.out) != 0 || len(d.pending) != 0 || details["dispatched"] == nil || details.boolean("dispatched") {
		t.Fatalf("an expired request was forwarded: %s", value(response))
	}
}

func TestNamedTargetWaitsForAnUnnamedBrowserNextToANamedOne(t *testing.T) {
	d := serviceTestDaemon(t)
	agent, chrome, brave := serviceTestPeer(t, d, "agent"), serviceTestPeer(t, d, "extension"), serviceTestPeer(t, d, "extension")
	d.identity(chrome, object{"browserName": value("chrome")})
	brave.identityDue = time.Now().Add(identityGrace)
	d.mu.Lock()
	defer d.mu.Unlock()
	target := object{"target_browser": value("brave")}
	d.route(agent, newRequest("page.get_state", nil, target, 12))
	if len(d.parked) != 1 || len(agent.out) != 0 {
		t.Fatal("the request failed before the second browser gave its name")
	}
	if wait := time.Until(time.UnixMilli(d.parked[0].request.number(parkedUntilKey))); wait > settleWait {
		t.Fatalf("the request waits %v for a browser that is already connected", wait)
	}
	d.handleEnvelope(brave, object{"type": value("extension.identity"), "browserName": value("brave")}, nil)
	if forwarded := serviceNextMessage(t, brave); forwarded.object("request").text("method") != "page.get_state" || len(chrome.out) != 0 {
		t.Fatalf("the request did not reach its browser: %v", forwarded)
	}
	d.route(agent, newRequest("page.get_state", nil, object{"target_browser": value("edge")}, 12))
	if len(d.parked) != 0 || len(agent.out) != 1 {
		t.Fatal("a missing browser must be reported once every connected one gave its name")
	}
}

func TestNamedMutationWaitsForAllPossibleProfiles(t *testing.T) {
	for _, secondName := range []string{"chrome", "brave", "disconnected", "silent"} {
		t.Run(secondName, func(t *testing.T) {
			d := serviceTestDaemon(t)
			agent := serviceTestPeer(t, d, "agent")
			first, second := serviceTestPeer(t, d, "extension"), serviceTestPeer(t, d, "extension")
			d.mu.Lock()
			for _, target := range []*peer{first, second} {
				target.identityDue = time.Now().Add(identityGrace)
				d.handleEnvelope(target, object{"type": value("extension.identity"), "tokenEstimates": value(true), "mutationScheduling": value(true)}, nil)
			}
			reload := func(meta object) { d.route(agent, newRequest("navigation.reload", nil, meta, 12)) }
			reload(object{"target_browser": value("chrome")})
			identify := func(p *peer, name string) {
				d.handleEnvelope(p, object{"type": value("extension.identity"), "browserName": value(name)}, nil)
			}
			identify(first, "chrome")
			if len(d.parked) != 1 || len(d.pending) != 0 || len(first.out) != 0 {
				t.Error("first profile received a mutation before the second profile was known")
			}
			reload(object{"target_extension": value(first.id), "target_browser": value("chrome")})
			d.mu.Unlock()
			if got := serviceNextMessage(t, first).object("request"); got.object("meta").text("target_extension") != first.id {
				t.Fatalf("explicit profile should route immediately: %s", value(got))
			}
			switch secondName {
			case "disconnected":
				d.disconnect(second)
			case "silent":
				d.settle(second)
			default:
				d.mu.Lock()
				identify(second, secondName)
				d.mu.Unlock()
			}
			d.mu.Lock()
			defer d.mu.Unlock()
			if len(d.parked) != 0 || len(second.out) != 0 {
				t.Fatal("request remained parked or reached the second profile")
			}
			if secondName == "chrome" {
				details := serviceNextMessage(t, agent).object("response").object("error").object("details")
				if details.text("reason") != "ambiguous_browser_target" || string(details["dispatched"]) != "false" || len(first.out) != 0 {
					t.Fatalf("ambiguous mutation was not refused: %s", value(details))
				}
			} else if got := serviceNextMessage(t, first).object("request"); got.text("method") != "navigation.reload" || !got.object("meta").boolean("mutation_schedule") {
				t.Fatalf("unique match did not receive the scheduled mutation: %s", value(got))
			}
		})
	}
}

func TestReconnectingBrowserCannotHoldARequestForever(t *testing.T) {
	t.Setenv("BBX_RECONNECT_WAIT_MS", "0")
	d := serviceTestDaemon(t)
	agent := serviceTestPeer(t, d, "agent")
	d.mu.Lock()
	defer d.mu.Unlock()
	reconnect := func(accepted time.Time) {
		clear(d.peers)
		d.peers[agent] = true
		serviceTestPeer(t, d, "extension").identityDue = time.Now().Add(identityGrace)
		request := newRequest("page.get_state", nil, object{"target_browser": value("chrome")}, 12)
		request[parkedSinceKey] = value(accepted.UnixMilli())
		request[parkedUntilKey] = value(time.Now().Add(100 * time.Millisecond).UnixMilli())
		d.route(agent, request)
	}
	accepted := time.Now().Add(-settleWait + 300*time.Millisecond)
	reconnect(accepted)
	if len(d.parked) != 1 {
		t.Fatal("the request gave up too early")
	}
	if until := d.parked[0].request.number(parkedUntilKey); until > accepted.Add(settleWait).UnixMilli() {
		t.Fatalf("another reconnect extended the wait by %d ms", until-accepted.Add(settleWait).UnixMilli())
	}
	d.dropParked(agent, "")
	reconnect(time.Now().Add(-settleWait - time.Second))
	if len(d.parked) != 0 || len(agent.out) != 1 {
		t.Fatal("an expired request was parked again")
	}
}
