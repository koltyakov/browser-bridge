package bridge

import (
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/koltyakov/browser-bridge/internal/protocol"
)

const (
	// A browser connected recently is probably reconnecting: its service
	// worker restarted, the native host relaunched, or the daemon was
	// replaced. Requests wait this long for it instead of failing at once.
	reconnectWaitWarm = 12 * time.Second
	// A disconnect older than this is not treated as a reconnect.
	reconnectWarmWindow = 2 * time.Minute
	maxParkedRequests   = 64
	// An extension describes itself within a second of registering. One that
	// stays silent longer is used as it is.
	identityGrace = 2 * time.Second
	// settleWait is how long a request waits for such an extension.
	settleWait = identityGrace + 500*time.Millisecond
	// maxReconnectWait leaves a normal operation its default time after the
	// wait, within the longest time a client keeps listening.
	maxReconnectWait = (protocol.MaxDaemonPendingTimeoutMS - protocol.DefaultDaemonPendingTimeoutMS) * time.Millisecond
	// parkedUntilKey carries a parked request's deadline through re-routing.
	// route strips it before validation and dispatch.
	parkedUntilKey = "_bbx_parked_until_ms"
	// parkedSinceKey carries when the daemon first accepted a parked request.
	parkedSinceKey = "_bbx_parked_since_ms"
)

// remainingOperationTimeout charges the reconnect wait to the longest
// operations. Clients give up MaxClientRequestTimeoutMS after sending, so a
// fresh full budget after the wait would answer a caller that already left.
func remainingOperationTimeout(timeout time.Duration, acceptedAt int64, now time.Time) time.Duration {
	if acceptedAt <= 0 {
		return timeout
	}
	waited := max(0, now.Sub(time.UnixMilli(acceptedAt)))
	return min(timeout, protocol.MaxDaemonPendingTimeoutMS*time.Millisecond-waited)
}

// parkedRequest is an agent request waiting for a browser to reconnect.
type parkedRequest struct {
	peer     *peer
	request  object
	response object
	reason   string
	timer    *time.Timer
}

// reconnectWait is how long a request may wait for a browser, or zero when no
// reconnect is expected and the caller should hear about it now. Only a
// browser seen recently counts: with none ever connected (no browser running,
// or a CLI call before Chrome starts) waiting would only delay the answer.
// BBX_RECONNECT_WAIT_MS overrides the wait, up to maxReconnectWait; 0 disables it.
func (d *daemon) reconnectWait(now time.Time) time.Duration {
	if d.lastExtensionAt.IsZero() || now.Sub(d.lastExtensionAt) > reconnectWarmWindow {
		return 0
	}
	if override, ok := os.LookupEnv("BBX_RECONNECT_WAIT_MS"); ok {
		ms, err := strconv.Atoi(strings.TrimSpace(override))
		if err == nil && ms >= 0 {
			return time.Duration(min(int64(ms), maxReconnectWait.Milliseconds())) * time.Millisecond
		}
	}
	return reconnectWaitWarm
}

// parkForReconnect holds a request that found no browser while one is
// expected back. It re-routes when an extension registers or reports access,
// and fails with the original routing error at its deadline. Caller holds d.mu.
func (d *daemon) parkForReconnect(p *peer, request, response object, reason string, parkedUntil, acceptedAt int64) bool {
	if reason != "extension_disconnected" && reason != "browser_target_disconnected" {
		return false
	}
	// With another browser still connected, a missing target is a routing
	// choice to report, not a reconnect to wait for. A browser that has not
	// given its name yet may still be the target, so wait only for that.
	byName := request.object("meta").text("target_extension") == ""
	connected, unnamed := false, false
	for other := range d.peers {
		if other.role != "extension" {
			continue
		}
		if byName && other.settling() {
			unnamed = true
		} else {
			connected = true
		}
	}
	if connected {
		if !unnamed {
			return false
		}
		parkedUntil = time.Now().UnixMilli()
	}
	return d.park(p, request, response, reason, parkedUntil, acceptedAt)
}

// park holds a request until a browser reports in or the wait ends. Caller
// holds d.mu.
func (d *daemon) park(p *peer, request, response object, reason string, parkedUntil, acceptedAt int64) bool {
	if len(d.parked) >= maxParkedRequests {
		return false
	}
	now := time.Now()
	if acceptedAt <= 0 {
		acceptedAt = now.UnixMilli()
	}
	deadline := time.UnixMilli(parkedUntil)
	if parkedUntil <= 0 {
		deadline = now.Add(d.reconnectWait(now))
	}
	// A connected browser reports in shortly, even when waiting for a
	// disconnected one is over or disabled.
	for other := range d.peers {
		if limit := other.identityDue.Add(settleWait - identityGrace); other.settling() && limit.After(deadline) {
			deadline = limit
		}
	}
	// A browser that keeps reconnecting must not hold a request forever.
	if limit := time.UnixMilli(acceptedAt).Add(d.reconnectWait(now) + settleWait); limit.Before(deadline) {
		deadline = limit
	}
	remaining := deadline.Sub(now)
	if remaining <= 0 {
		return false
	}
	request[parkedUntilKey], request[parkedSinceKey] = value(deadline.UnixMilli()), value(acceptedAt)
	entry := &parkedRequest{peer: p, request: request, response: response, reason: reason}
	entry.timer = time.AfterFunc(remaining, func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		if d.unpark(entry) && d.peers[entry.peer] {
			delete(entry.request, parkedUntilKey)
			delete(entry.request, parkedSinceKey)
			d.routingError(entry.peer, entry.request, entry.response, entry.reason)
		}
	})
	d.parked = append(d.parked, entry)
	return true
}

// unpark removes one entry. Caller holds d.mu.
func (d *daemon) unpark(entry *parkedRequest) bool {
	for i, parked := range d.parked {
		if parked == entry {
			d.parked = append(d.parked[:i], d.parked[i+1:]...)
			entry.timer.Stop()
			return true
		}
	}
	return false
}

// retryParked re-routes every waiting request after a browser registered or
// changed access. Requests that still find no browser park again with their
// original deadline. Caller holds d.mu.
func (d *daemon) retryParked() {
	waiting := d.parked
	d.parked = nil
	for _, entry := range waiting {
		entry.timer.Stop()
		if d.peers[entry.peer] {
			d.route(entry.peer, entry.request)
		}
	}
}

// describesBrowser tells a full identity from the early one, which announces
// only what the extension supports while it looks up the browser and profile.
func describesBrowser(message object) bool {
	return !message.boolean("tokenEstimates") || message["browserName"] != nil || message["profileLabel"] != nil || message["extensionVersion"] != nil
}

func (p *peer) settling() bool { return !p.identityDue.IsZero() }

// settle stops waiting for an extension that never described itself.
func (d *daemon) settle(p *peer) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.peers[p] && p.settling() {
		p.identityDue = time.Time{}
		d.retryParked()
	}
}

// dropParked forgets a disconnected agent's waiting requests, or one request
// it canceled. Caller holds d.mu.
func (d *daemon) dropParked(p *peer, requestID string) {
	kept := d.parked[:0]
	for _, entry := range d.parked {
		if entry.peer == p && (requestID == "" || entry.request.text("id") == requestID) {
			entry.timer.Stop()
			continue
		}
		kept = append(kept, entry)
	}
	d.parked = kept
}
