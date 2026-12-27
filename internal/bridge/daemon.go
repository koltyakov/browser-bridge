package bridge

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/koltyakov/browser-bridge/internal/protocol"
)

// Unregistered connections get a separate, smaller budget so idle handshakes
// cannot exhaust the slots that authenticated clients use.
const (
	maxRegisteredPeers   = 64
	maxUnregisteredPeers = 16
)

type peer struct {
	conn                  net.Conn
	accepted              time.Time
	out                   chan queuedMessage
	queuedBytes           atomic.Int64
	queueMu               sync.Mutex
	done                  chan struct{}
	role                  string
	id                    string
	owner                 string
	identity              object
	access                bool
	accessEpoch           uint64
	active                int64
	window                object
	accessSettings        *protocol.AccessSettingsSnapshot
	windowPush            bool
	windowControl         bool
	pending               int
	dataTargets           map[*peer]bool
	estimateRoutes        []estimateRoute
	legacyArtifactBarrier <-chan struct{}
	lastUpdateCheck       time.Time
	updateReadyAt         time.Time
	updateVersion         string
	updateApplySent       bool
	// identityDue is set while an extension has registered but not described
	// itself: who it is and whether it schedules mutations.
	identityDue time.Time
}

type queuedMessage struct {
	payload []byte
	bytes   int64
	onWrite func(bool)
}

type pendingRequest struct {
	owner        *peer
	target       *peer
	original     string
	method       string
	timer        *time.Timer
	baselineID   string
	localError   object
	started      time.Time
	prepared     time.Time
	dispatched   time.Time
	requestedTab int64
	// hazard marks an action that must not be repeated blindly.
	hazard      bool
	meta        object
	params      object
	visual      *visualBaseline
	visualEpoch uint64
	// unresponsive marks a health.ping the daemon answered itself because the
	// routed extension stayed silent past healthResponseBudget.
	unresponsive bool
}

// healthResponseBudget bounds how long health.ping waits for the routed
// extension. A connected extension whose service worker stopped answering would
// otherwise hold every status check for the full request timeout; the daemon
// answers with its own health and reports the extension as unresponsive.
var healthResponseBudget = 5 * time.Second

type daemon struct {
	mu                                sync.Mutex
	setupMu                           sync.Mutex
	skillUpdateFailures               map[string]bool // guarded by setupMu
	setupWorkers                      sync.WaitGroup
	setupPending                      map[*peer]map[string]bool
	setupJobs                         int
	config                            config
	agentToken                        string
	extensionToken                    string
	peers                             map[*peer]bool
	pending                           map[string]*pendingRequest
	logs                              []object
	artifacts                         *artifactStore
	recordings                        *recordingStore
	baselines                         *baselineRegistry
	storage                           *storageExecutor
	storagePruning                    bool
	stopping                          bool
	extensionVersions                 map[string]string
	windowActions                     map[string]*pendingWindowAction
	telemetry                         recoveryTelemetry
	scheduler                         mutationScheduler
	timings                           requestTimingMetrics
	started                           time.Time
	processed, failed, responseMillis int64
	// parked holds requests waiting for a browser to reconnect.
	parked []*parkedRequest
	// lastExtensionAt is when a browser last registered or disconnected.
	lastExtensionAt time.Time
}

func success(id string, result object) object {
	return object{"id": value(id), "ok": value(true), "result": value(result), "error": value[*string](nil), "meta": value(object{"protocol_version": value(protocolVersion())})}
}

func failure(id, code, message string) object {
	err := object{"code": value(code), "message": value(message), "details": value[*string](nil)}
	if recovery := daemonErrorRecovery(code); recovery != nil {
		err["recovery"] = value(recovery)
	}
	return object{"id": value(id), "ok": value(false), "result": value[*string](nil), "error": value(err), "meta": value(object{"protocol_version": value(protocolVersion())})}
}

// All state belongs to daemon.mu. Sending is bounded and never waits while
// holding it; each connection has one writer with a deadline.
func (p *peer) send(message object) {
	p.enqueue(message, nil)
}

func (p *peer) enqueue(message object, onWrite func(bool)) bool {
	p.queueMu.Lock()
	defer p.queueMu.Unlock()
	// Optional feedback must never crowd out requests or close a busy peer.
	if message.text("type") == "extension.estimate" && (len(p.out) >= cap(p.out)/2 || p.queuedBytes.Load() >= 3*maxMessageBytes) {
		return false
	}
	select {
	case <-p.done:
		return false
	default:
	}
	payload := rawObject(message)
	size := int64(len(payload) + 1)
	if size-1 > maxWireLineBytes {
		// One message that cannot fit fails alone; the peer's other work and
		// its connection continue. Callers turn this into a typed failure.
		return false
	}
	if p.queuedBytes.Add(size) > 4*maxMessageBytes {
		p.queuedBytes.Add(-size)
		_ = p.conn.Close()
		return false
	}
	select {
	case p.out <- queuedMessage{payload: payload, bytes: size, onWrite: onWrite}:
		return true
	case <-p.done:
		p.queuedBytes.Add(-size)
	default:
		p.queuedBytes.Add(-size)
		_ = p.conn.Close()
	}
	return false
}

func (p *peer) respond(response object) {
	p.send(agentResponseEnvelope(response))
}

// agentResponseEnvelope wraps a response for an agent. A result too large for
// the wire becomes a typed failure, so the caller is told instead of waiting
// for a response that would close its connection.
func agentResponseEnvelope(response object) object {
	encoded := rawObject(response)
	if len(encoded) <= maxMessageBytes {
		return object{"type": value("agent.response"), "response": encoded}
	}
	tooLarge := failure(response.text("id"), "RESULT_TOO_LARGE", fmt.Sprintf("The browser result is %d bytes, over the 1 MiB transport limit. Request less data: a smaller maxNodes or textBudget, a narrower selector, or a screenshot artifact.", len(encoded)))
	if meta := response["meta"]; meta != nil {
		tooLarge["meta"] = meta
	}
	return object{"type": value("agent.response"), "response": rawObject(tooLarge)}
}

// peerQueueMessages bounds queued frames per peer. The byte budget in enqueue
// is the real limit; this only has to exceed the in-flight requests, their
// cancellations, grants, and broadcasts that can queue at once.
const peerQueueMessages = 1024

func listen(c config) (net.Listener, error) {
	if c.network == "unix" {
		if err := os.MkdirAll(c.home, 0700); err != nil {
			return nil, err
		}
		// Never unlink a live listener or a non-socket file. An already-running
		// daemon is authoritative, whether it is the Node or native implementation.
		if info, err := os.Lstat(c.address); err == nil {
			if info.Mode()&os.ModeSocket == 0 {
				return nil, errors.New("bridge endpoint exists and is not a socket")
			}
			conn, err := c.dial()
			if err == nil {
				_ = conn.Close()
				return nil, errDaemonRunning
			}
			// Refuse ambiguous failures such as permission errors and timeouts.
			if !isRefused(err) {
				return nil, err
			}
			if err := os.Remove(c.address); err != nil {
				return nil, err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	listener, err := c.listen()
	if err == nil && c.network == "unix" {
		if chmodErr := os.Chmod(c.address, 0600); chmodErr != nil {
			_ = listener.Close()
			return nil, chmodErr
		}
	}
	return listener, err
}

// errDaemonRunning reports that another daemon holds this bridge home.
var errDaemonRunning = errors.New("another daemon is already running")

// acquireDaemonLock holds daemon.lock in the bridge home for the daemon's
// lifetime. The kernel releases it if the process dies, so it never goes stale.
func acquireDaemonLock(home string) (func(), error) {
	if err := os.MkdirAll(home, 0o700); err != nil {
		return nil, err
	}
	release, held, err := tryLockFile(filepath.Join(home, "daemon.lock"))
	if err != nil {
		return nil, fmt.Errorf("lock bridge home: %w", err)
	}
	if held {
		return nil, errDaemonRunning
	}
	return release, nil
}

func runDaemon(ctx context.Context, c config) error {
	agent, err := ensureToken(c.agentToken)
	if err != nil {
		return err
	}
	if override := os.Getenv("BBX_AUTH_TOKEN"); override != "" {
		if !tokenPattern.MatchString(override) {
			return errors.New("invalid BBX_AUTH_TOKEN")
		}
		agent = override
	}
	extension, err := ensureToken(filepath.Join(c.home, "daemon.extension.auth"))
	if err != nil {
		return err
	}
	// One daemon per bridge home. Two native hosts starting after a crash
	// would otherwise both see a refused socket, both unlink it, and leave
	// one daemon orphaned with the extension and agents split between them.
	releaseLock, err := acquireDaemonLock(c.home)
	if err != nil {
		return err
	}
	defer releaseLock()
	listener, err := listen(c)
	if err != nil {
		return err
	}
	defer func() { _ = listener.Close() }()
	d := &daemon{config: c, agentToken: agent, extensionToken: extension, peers: make(map[*peer]bool), pending: make(map[string]*pendingRequest), started: time.Now()}
	d.initServices()
	if err := d.artifacts.reset(); err != nil {
		return err
	}
	d.storage = &storageExecutor{}
	pidPath := filepath.Join(c.home, "daemon.pid")
	pid := []byte(fmt.Sprintf("%d\n", os.Getpid()))
	if err := os.WriteFile(pidPath, pid, 0600); err != nil {
		return err
	}
	defer func() {
		if current, err := os.ReadFile(pidPath); err == nil && bytes.Equal(current, pid) {
			_ = os.Remove(pidPath)
		}
	}()
	finished := make(chan struct{})
	defer close(finished)
	// Refresh the bundled skill once per daemon version startup, before the
	// first setup snapshot. Browser routing does not wait for filesystem I/O.
	d.setupMu.Lock()
	d.setupWorkers.Add(1)
	go func() {
		defer d.setupWorkers.Done()
		defer d.setupMu.Unlock()
		d.skillUpdateFailures = refreshManagedSkills(c)
	}()
	updateCtx, cancelUpdates := context.WithCancel(ctx)
	defer cancelUpdates()
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		periodicNativeUpdates(updateCtx, c, ticker.C, updateCompatibleNative, restartUpdatedNative)
	}()
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				_ = listener.Close()
				return
			case <-finished:
				return
			case <-ticker.C:
				d.mu.Lock()
				if !d.stopping && !d.storagePruning {
					d.storagePruning = d.store(0, false, func() func() {
						d.artifacts.prune()
						// Expired journals (up to 256 MiB) are removed on schedule
						// too, not only when another journal is written or read.
						_, _, _ = d.recordings.prune()
						return func() { d.storagePruning = false }
					})
				}
				d.baselines.prune()
				d.checkExtensionUpdates(time.Now())
				d.mu.Unlock()
			}
		}
	}()
	var workers sync.WaitGroup
	defer func() {
		d.mu.Lock()
		d.stopping = true
		for p := range d.peers {
			_ = p.conn.Close()
		}
		for _, pending := range d.pending {
			pending.timer.Stop()
		}
		for id := range d.windowActions {
			d.finishWindowAction(id, "The daemon stopped. Try again.")
		}
		d.mu.Unlock()
		workers.Wait()
		d.setupWorkers.Wait()
		d.storage.workers.Wait()
		d.mu.Lock()
		_ = d.artifacts.reset()
		d.mu.Unlock()
	}()
	// Register this defer after native cleanup so HTTP admission and owners
	// stop before native peer workers are drained.
	httpConfig := c
	httpConfig.token = agent
	stopHTTP := startDaemonMCPHTTP(ctx, httpConfig)
	defer stopHTTP()
	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		d.mu.Lock()
		if !d.admitConnection() {
			d.mu.Unlock()
			_ = conn.Close()
			continue
		}
		p := &peer{conn: conn, accepted: time.Now(), out: make(chan queuedMessage, peerQueueMessages), done: make(chan struct{}), identity: object{}, owner: uniqueID(), dataTargets: make(map[*peer]bool)}
		d.peers[p] = true
		d.mu.Unlock()
		workers.Add(1)
		go func() {
			defer workers.Done()
			d.serve(p)
		}()
	}
}

func (d *daemon) serve(p *peer) {
	defer func() { _ = p.conn.Close() }()
	defer d.disconnect(p)
	// A bug in one connection's handling closes that connection, not the
	// daemon and every other agent and browser with it.
	defer func() {
		if recovered := recover(); recovered != nil {
			fmt.Fprintf(os.Stderr, "bridge connection handler panicked: %v\n", recovered)
			// If the panic left the daemon lock held, recovering would wedge every
			// connection. Exit instead so the native host starts a fresh daemon.
			if !d.lockWithin(2 * time.Second) {
				fmt.Fprintln(os.Stderr, "bridge daemon lock is stuck after a panic; exiting")
				os.Exit(2)
			}
			d.mu.Unlock()
		}
	}()
	writerDone := make(chan struct{})
	defer func() {
		p.queueMu.Lock()
		close(p.done)
		p.queueMu.Unlock()
		<-writerDone
	}()
	go func() {
		defer close(writerDone)
		defer func() {
			// No more enqueue operations can succeed once done is closed. Fail
			// undelivered callbacks before disconnect removes the peer's state.
			<-p.done
			for {
				select {
				case queued := <-p.out:
					p.queuedBytes.Add(-queued.bytes)
					if queued.onWrite != nil {
						queued.onWrite(false)
					}
				default:
					return
				}
			}
		}()
		writer := wireWriter{out: p.conn, lineLimit: maxWireLineBytes}
		for {
			select {
			case queued := <-p.out:
				_, err := writer.sendPayloadContext(context.Background(), queued.payload)
				p.queuedBytes.Add(-queued.bytes)
				if err != nil {
					_ = p.conn.Close()
					if queued.onWrite != nil {
						queued.onWrite(false)
					}
					return
				}
				if queued.onWrite != nil {
					queued.onWrite(true)
				}
			case <-p.done:
				return
			}
		}
	}()
	reader := bufio.NewReader(p.conn)
	_ = p.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	message, err := readWireLine(reader)
	if err != nil {
		return
	}
	d.mu.Lock()
	role := message.text("role")
	token := d.agentToken
	if role == "extension" {
		token = d.extensionToken
	}
	valid := message.text("type") == "register" && (role == "agent" || role == "extension") && tokensEqual(message.text("authToken"), token)
	if role == "agent" && !validID(message.text("clientId")) {
		valid = false
	}
	// An evicted handshake may still have buffered its registration.
	if !d.peers[p] || d.registeredPeers() >= maxRegisteredPeers {
		valid = false
	}
	if valid {
		p.role, p.id, p.active = role, uniqueID(), time.Now().UnixMilli()
		if role == "extension" {
			p.identityDue = time.Now().Add(identityGrace)
		}
		d.identity(p, message)
		// Queue the acknowledgement before another connection can route to this
		// peer. A client closes the connection when any other frame comes first.
		ack := object{"type": value("registered"), "role": value(role), "requestCancellation": value(true)}
		if role == "agent" {
			ack["clientId"] = message["clientId"]
		}
		p.send(ack)
	}
	d.mu.Unlock()
	if !valid {
		// Registration has no concurrent responses yet; write the rejection
		// synchronously so the peer receives it before close.
		writer := wireWriter{out: p.conn}
		_ = p.conn.SetWriteDeadline(time.Now().Add(time.Second))
		_ = writer.send(object{"type": value("registration_failed"), "error": value(object{"code": value("ACCESS_DENIED"), "message": value("Bridge daemon authentication or registration failed.")})})
		return
	}
	if p.role == "extension" {
		d.mu.Lock()
		d.windows()
		d.mu.Unlock()
		settled := time.AfterFunc(identityGrace, func() { d.settle(p) })
		defer settled.Stop()
	}
	_ = p.conn.SetReadDeadline(time.Time{})
	for {
		message, err := readWireLine(reader)
		if err != nil {
			return
		}
		// Parse large bodies before taking the lock shared by every connection.
		body := envelopeBody(message)
		d.mu.Lock()
		d.handleEnvelope(p, message, body)
		barrier := p.legacyArtifactBarrier
		p.legacyArtifactBarrier = nil
		d.mu.Unlock()
		if barrier != nil {
			<-barrier
		}
	}
}

func (d *daemon) registeredPeers() int {
	count := 0
	for p := range d.peers {
		if p.role != "" {
			count++
		}
	}
	return count
}

// Refuse a connection when authenticated slots are full. When handshakes are
// full, drop the oldest one: an honest local client registers within
// milliseconds, so the stale entries are the idle ones.
func (d *daemon) admitConnection() bool {
	var oldest *peer
	registered, waiting := 0, 0
	for p := range d.peers {
		if p.role != "" {
			registered++
			continue
		}
		waiting++
		if oldest == nil || p.accepted.Before(oldest.accepted) {
			oldest = p
		}
	}
	if registered >= maxRegisteredPeers {
		return false
	}
	if waiting >= maxUnregisteredPeers {
		delete(d.peers, oldest)
		_ = oldest.conn.Close()
	}
	return true
}

func validID(id string) bool {
	return validText(id, 128)
}

func validText(id string, limit int) bool {
	if strings.TrimSpace(id) == "" || len(id) > limit {
		return false
	}
	for _, c := range id {
		if c < 32 || c == 127 {
			return false
		}
	}
	return true
}

func (d *daemon) identity(p *peer, message object) {
	if p.role == "extension" {
		d.lastExtensionAt = time.Now()
	}
	for _, key := range []string{"browserName", "profileLabel"} {
		if s := message.text(key); validText(s, 128) {
			p.identity[key] = value(s)
		}
	}
	if raw := message["browserExtensionId"]; len(raw) > 0 && raw[0] == '"' {
		delete(p.identity, "browserExtensionId")
		if id := message.text("browserExtensionId"); browserExtensionIDPattern.MatchString(id) {
			p.identity["browserExtensionId"] = value(id)
		}
	}
	if message.boolean("windowAccessUpdates") {
		p.windowPush = true
	}
	if message.boolean("windowActions") {
		p.windowControl = true
	}
	if message.boolean("mutationScheduling") {
		p.identity["mutationScheduling"] = value(true)
	}
	if message.boolean("tokenEstimates") {
		p.identity["tokenEstimates"] = value(true)
	}
	if _, err := updateParseVersion(message.text("extensionVersion")); err == nil {
		p.identity["extensionVersion"] = message["extensionVersion"]
	}
	if message.boolean("extensionUpdateChecks") {
		p.identity["extensionUpdateChecks"] = value(true)
	}
}

func (d *daemon) snapshot() []object {
	result := []object{}
	for p := range d.peers {
		if p.role != "extension" {
			continue
		}
		entry := object{"extensionId": value(p.id), "accessEnabled": value(p.access)}
		if p.accessSettings != nil {
			entry["accessSettings"] = value(p.accessSettings)
		}
		if p.identity.boolean("mutationScheduling") {
			entry["mutationScheduling"] = value(true)
		}
		if v := p.identity["extensionVersion"]; v != nil {
			entry["extensionVersion"] = v
		}
		for _, key := range []string{"browserExtensionId", "browserName", "profileLabel"} {
			entry[key] = value[*string](nil)
			if v, ok := p.identity[key]; ok {
				entry[key] = v
			}
		}
		result = append(result, entry)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].text("extensionId") < result[j].text("extensionId") })
	return result
}

func (d *daemon) windows() {
	for p := range d.peers {
		if p.role != "extension" || !p.windowPush {
			continue
		}
		others := []object{}
		for other := range d.peers {
			if other == p || other.role != "extension" || !other.access {
				continue
			}
			entry := object{"extensionId": value(other.id), "browserName": value[*string](nil), "profileLabel": value[*string](nil), "window": value(other.window)}
			for _, key := range []string{"browserName", "profileLabel"} {
				if v := other.identity[key]; v != nil {
					entry[key] = v
				}
			}
			if other.windowControl {
				entry["canControl"] = value(true)
			}
			others = append(others, entry)
		}
		p.send(object{"type": value("extension.window_access"), "otherEnabledWindows": value(others)})
	}
}

// The bodies of requests and responses are the only large message fields.
func envelopeBody(message object) object {
	switch message.text("type") {
	case "agent.request":
		return message.object("request")
	case "extension.response":
		return message.object("response")
	}
	return nil
}

func (d *daemon) handleEnvelope(p *peer, message, body object) {
	d.initServices()
	kind := message.text("type")
	if kind == "agent.estimate" && p.role == "agent" {
		d.forwardEstimate(p, message)
		return
	}
	if kind == "agent.cancel" && p.role == "agent" {
		for _, entry := range d.parked {
			if entry.peer == p && entry.request.text("id") == message.text("requestId") {
				d.unpark(entry)
				p.respond(failure(entry.request.text("id"), "REQUEST_CANCELED", "Request canceled while waiting for the browser to reconnect. Nothing was dispatched."))
				return
			}
		}
		for id, pending := range d.pending {
			if pending.owner == p && pending.original == message.text("requestId") {
				d.cancelBrowserRequest(id, pending)
				d.finish(id, d.interrupted(id, pending, "TIMEOUT", "Request canceled."))
				break
			}
		}
		return
	}
	if kind == "agent.request" {
		d.route(p, body)
		return
	}
	if kind == "register" {
		p.send(object{"type": value("registration_failed"), "error": value(object{"code": value("INVALID_REQUEST"), "message": value("Socket is already registered.")})})
		return
	}
	if p.role != "extension" {
		_ = p.conn.Close()
		return
	}
	switch kind {
	case "extension.response":
		d.response(p, body)
	case "extension.mutation_ready":
		d.mutationReady(p, message)
	case "extension.identity":
		d.identity(p, message)
		if describesBrowser(message) {
			p.identityDue = time.Time{}
		}
		d.windows()
		d.checkExtensionUpdates(time.Now())
		d.lastExtensionAt = time.Now()
		d.retryParked()
	case "extension.update_ready":
		d.requestExtensionReload(p, message.text("version"))
	case "extension.update_cancel":
		d.cancelExtensionReload(p)
	case "extension.access_update":
		p.accessSettings = normalizeAccessSettingsSnapshot(message.object("accessSettings"))
		previousWindow := p.window
		p.access = message.boolean("accessEnabled")
		p.window = nil
		if p.access {
			p.window = normalizeEnabledWindow(message.object("enabledWindow"))
			if previousWindow.number("windowId") != p.window.number("windowId") || !bytes.Equal(previousWindow["enabledAt"], p.window["enabledAt"]) {
				d.baselines.clear(p)
			}
			// Work that became ready while access was off waits for a grant.
			d.grantMutations(p)
		} else {
			d.revokeMutations(p)
			d.cleanupArtifacts("", "", p.id, false)
			d.disconnectRecordings(p.id)
			d.baselines.clear(p)
		}
		d.windows()
		if p.access {
			d.retryParked()
		}
	case "extension.window_action.request", "extension.window_action.result":
		d.windowAction(p, message)
	case "extension.artifact.begin", "extension.artifact.chunk", "extension.artifact.commit":
		d.artifactMessage(p, message)
	case "extension.journal.begin", "extension.journal.append":
		d.journalMessage(p, message)
	case "log":
		d.pushServiceLog(message.object("entry"))
	case "extension.activity":
		p.active = time.Now().UnixMilli()
	case "extension.visual_baseline_invalidated":
		if tab, ok := serviceInteger(message, "tabId"); ok && tab > 0 {
			d.invalidateVisualTab(p, tab)
		}
	case "extension.setup_status.request":
		d.setupStatusMessage(p, message)
	default:
		p.send(object{"type": value("error"), "error": value(object{"code": value("INVALID_REQUEST"), "message": value("Unknown message type.")})})
	}
}

func (d *daemon) health(result object, diagnostics bool) object {
	d.initServices()
	var extensionRecovery object
	if diagnostics {
		extensionRecovery = normalizeRecovery(result.object("recovery"), "routedExtension")
	}
	result = normalizeExtensionHealth(result, diagnostics)
	result["daemon"] = value("ok")
	result["daemonVersion"] = value(version)
	result["daemonVersionName"] = value(versionName())
	result["daemon_supported_versions"] = value([]string{protocolVersion()})
	result["supported_versions"] = value([]string{protocolVersion()})
	result["protocol_version"] = value(protocolVersion())
	connected := d.snapshot()
	result["extensionConnected"] = value(len(connected) > 0)
	result["connectedExtensions"] = value(connected)
	if !diagnostics {
		return result
	}
	result["socketPath"] = value(d.config.address)
	// Advertise the usable feed-free command explicitly. Older releases can
	// contain an update command but lack the configuration needed to use it.
	result["nativeUpdateSupported"] = value(nativeUpdateFeedURL == "" && nativeUpdateKeysJSON == "" && updateGitHubValidateEndpoints() == nil)
	result["extensionUpdateSupported"] = value(true)
	result["transport"] = value(d.config.address)
	proxy := object{"enabled": value(false), "endpoint": value[*string](nil)}
	if d.config.network == "tcp" {
		host, _, err := net.SplitHostPort(d.config.bind)
		if err == nil && host != "localhost" && (net.ParseIP(host) == nil || !net.ParseIP(host).IsLoopback()) {
			proxy["enabled"] = value(true)
			proxy["endpoint"] = value(d.config.bind)
		}
	}
	result["proxy"] = value(proxy)
	recovery := object{"daemon": value(d.telemetry.snapshot("daemon"))}
	if extensionRecovery != nil {
		recovery["routedExtension"] = value(extensionRecovery)
	}
	result["recovery"] = value(recovery)
	return result
}

// unresponsiveHealth is the daemon's own health for a ping whose routed
// extension stayed silent. Its native connection is still live, so it stays in
// connectedExtensions; extension "unresponsive" replaces the extension's "ok".
func (d *daemon) unresponsiveHealth(pending *pendingRequest, waited time.Duration) object {
	result := d.health(nil, pending.params.boolean("diagnostics"))
	result["extension"] = value("unresponsive")
	// Unknown, not the daemon's versions: readers fall back to those otherwise.
	result["extension_supported_versions"] = value([]string{})
	result["unresponsiveExtension"] = value(object{"extensionId": value(pending.target.id), "waitedMs": value(waited.Milliseconds())})
	return result
}

func (d *daemon) route(p *peer, request object) {
	d.initServices()
	parkedUntil, acceptedAt := request.number(parkedUntilKey), request.number(parkedSinceKey)
	delete(request, parkedUntilKey)
	delete(request, parkedSinceKey)
	id, method := request.text("id"), request.text("method")
	params, err := optionalObject(request, "params")
	if !validID(id) || method == "" || err != nil {
		p.respond(failure(id, "INVALID_REQUEST", "Invalid bridge request."))
		return
	}
	if _, ok := catalog.Methods[method]; !ok {
		p.respond(failure(id, "INVALID_REQUEST", unknownMethodMessage(method)))
		return
	}
	meta, err := optionalObject(request, "meta")
	if err != nil || (request["session_id"] != nil && !bytes.Equal(request["session_id"], []byte("null"))) {
		p.respond(failure(id, "INVALID_REQUEST", "Invalid bridge metadata."))
		return
	}
	request["params"] = value(params)
	if method == "sensitive.read" {
		if response := d.sensitiveReadPolicy(p, id, params); response != nil {
			p.respond(response)
			return
		}
	}
	// Recorded bodies leave the browser machine just like sensitive.read ones.
	if method == "session.start" && params.boolean("bodies") && d.refusesRemoteSensitiveReads(p) {
		p.respond(remoteSensitiveReadDenied(id, "response_body"))
		return
	}
	if err := validateMethodParams(method, params); err != nil {
		p.respond(failure(id, "INVALID_REQUEST", err.Error()))
		return
	}
	if method == "health.ping" && params["diagnostics"] != nil && !jsonBoolean(params["diagnostics"]) {
		p.respond(failure(id, "INVALID_REQUEST", "diagnostics must be a boolean."))
		return
	}
	normalizeDaemonRequestMeta(meta)
	request["meta"] = value(meta)
	for _, field := range []string{"target_extension", "target_browser", "target_profile"} {
		if _, exists := meta[field]; exists {
			text := meta.text(field)
			if !validText(text, 256) {
				p.respond(failure(id, "INVALID_REQUEST", "meta."+field+" must be a non-empty routing label without control characters."))
				return
			}
			meta[field] = value(strings.TrimSpace(text))
		}
	}
	if tab := request["tab_id"]; tab != nil && !bytes.Equal(tab, []byte("null")) && (request.number("tab_id") <= 0 || request.number("tab_id") > 9_007_199_254_740_991) {
		p.respond(failure(id, "INVALID_REQUEST", "tab_id must be a positive safe integer or null."))
		return
	}
	if !requestVersionPattern.MatchString(meta.text("protocol_version")) || strings.Split(meta.text("protocol_version"), ".")[0] != strings.Split(protocolVersion(), ".")[0] {
		p.respond(failure(id, "INVALID_REQUEST", "Client and daemon protocol majors differ."))
		return
	}
	if p.role == "extension" && method != "health.ping" && method != "setup.get_status" && method != "setup.install" {
		p.respond(failure(id, "ACCESS_DENIED", "Native-host requests are limited to health and local setup."))
		return
	}
	for _, pending := range d.pending {
		if pending.owner == p && pending.original == id {
			d.localResponse(p, request, failure(id, "INVALID_REQUEST", "Duplicate pending request id."))
			return
		}
	}
	if d.setupPending[p][id] {
		d.localResponse(p, request, failure(id, "INVALID_REQUEST", "Duplicate pending request id."))
		return
	}
	if d.localService(p, request, params) {
		return
	}
	switch method {
	case "daemon.metrics":
		agents := 0
		for peer := range d.peers {
			if peer.role == "agent" {
				agents++
			}
		}
		d.baselines.prune()
		var uptime, average int64
		if !d.started.IsZero() {
			uptime = time.Since(d.started).Milliseconds()
		}
		if d.processed > 0 {
			average = (d.responseMillis + d.processed/2) / d.processed
		}
		d.localResponse(p, request, success(id, object{"uptimeMs": value(uptime), "activeAgents": value(agents), "pendingRequests": value(len(d.pending)), "activeExtensions": value(len(d.snapshot())), "requestsProcessed": value(d.processed), "requestsFailed": value(d.failed), "avgResponseTimeMs": value(average), "domBaselineOwners": value(len(d.baselines.owners)), "scheduler": value(d.schedulerMetrics()), "timings": value(d.timings.snapshot()), "recovery": value(d.telemetry.snapshot("daemon"))}))
		return
	case "protocol.describe":
		d.localResponse(p, request, success(id, describe(params)))
		return
	case "skill.get_runtime_context":
		d.localResponse(p, request, success(id, catalog.Runtime))
		return
	case "log.tail":
		limit := int(serviceClampInt(params, "limit", 1, protocol.DaemonRecentLogLimit, protocol.DefaultLogTailLimit))
		if limit > len(d.logs) {
			limit = len(d.logs)
		}
		d.localResponse(p, request, success(id, object{"entries": value(d.logs[len(d.logs)-limit:])}))
		return
	}
	candidates := []*peer{}
	browser, profile := meta.text("target_browser"), meta.text("target_profile")
	waitingForName := false
	for target := range d.peers {
		if target.role != "extension" || (meta.text("target_extension") != "" && meta.text("target_extension") != target.id) {
			continue
		}
		name, label := target.identity.text("browserName"), target.identity.text("profileLabel")
		if (browser != "" && browser != name) || (profile != "" && profile != label) {
			if target.settling() && (browser == "" || name == "" || browser == name) && (profile == "" || label == "" || profile == label) {
				waitingForName = true
			}
			continue
		}
		candidates = append(candidates, target)
	}
	if isVisualBaseline(method) {
		var handled bool
		candidates, handled = d.prepareVisualRequest(p, request, params, candidates)
		if handled {
			return
		}
	}
	if usesBaselineOwner(method) {
		if !baselineIDPattern.MatchString(params.text("baselineId")) {
			d.localResponse(p, request, failure(id, "INVALID_REQUEST", "baselineId is invalid."))
			return
		}
		d.baselines.prune()
		owner := d.baselines.owners[params.text("baselineId")].target
		matching := []*peer{}
		for _, target := range candidates {
			if target == owner && target.access {
				matching = append(matching, target)
			}
		}
		candidates = matching
		if len(candidates) == 0 {
			response := failure(id, "DOM_BASELINE_NOT_FOUND", "DOM baseline is missing, expired, released, or its browser destination disconnected.")
			err := response.object("error")
			err["details"] = value(object{"baselineId": params["baselineId"]})
			response["error"] = value(err)
			if method == "dom.baseline.release" {
				response = success(id, object{"baselineId": params["baselineId"], "released": value(false)})
			}
			d.localResponse(p, request, response)
			return
		}
	}
	if len(candidates) == 0 {
		if method == "health.ping" && meta.text("target_extension") == "" && meta.text("target_profile") == "" && meta.text("target_browser") == "" {
			d.localResponse(p, request, success(id, d.health(nil, params.boolean("diagnostics"))))
		} else {
			response := failure(id, "EXTENSION_DISCONNECTED", "No connected extension matches the requested browser profile.")
			reason := "browser_target_disconnected"
			if meta.text("target_extension") == "" && meta.text("target_browser") == "" && meta.text("target_profile") == "" {
				reason = "extension_disconnected"
			}
			// A browser that just disconnected usually comes back within
			// seconds; wait for it rather than failing the agent's call.
			if d.parkForReconnect(p, request, response, reason, parkedUntil, acceptedAt) {
				return
			}
			d.routingError(p, request, response, reason)
		}
		return
	}
	if len(candidates) > 1 && method != "health.ping" {
		d.routingError(p, request, failure(id, "TAB_MISMATCH", "Multiple browser profiles match. Select extensionId; tabId alone does not select a profile."), "ambiguous_browser_target")
		return
	}
	// A second profile can still announce the same name. Do not select a
	// browser by the order in which its identity lookup finished.
	if waitingForName && method != "health.ping" && meta.text("target_extension") == "" {
		response := failure(id, "TAB_MISMATCH", "Another browser is still identifying itself. Select extensionId to choose a profile.")
		if !d.park(p, request, response, "ambiguous_browser_target", time.Now().UnixMilli(), acceptedAt) {
			d.routingError(p, request, response, "ambiguous_browser_target")
		}
		return
	}
	sort.Slice(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if a.access != b.access {
			return a.access
		}
		if a.active != b.active {
			return a.active > b.active
		}
		return a.id < b.id
	})
	if len(d.pending) >= 128 || p.pending >= 16 {
		busy := failure(id, "BRIDGE_BUSY", "The daemon is at its pending-request limit. Nothing was dispatched; retry shortly.")
		busyError := busy.object("error")
		busyError["details"] = value(object{"retryAfterMs": value(500), "pending": value(len(d.pending)), "dispatched": value(false)})
		busy["error"] = value(busyError)
		d.localResponse(p, request, busy)
		return
	}
	// Remap request IDs on the daemon side so two agents may choose the same
	// identifier without stealing or cancelling each other's response.
	routedID := uniqueID()
	target := candidates[0]
	// Forwarded now, a mutation would skip the scheduler and could overlap
	// other work on its tab.
	if target.settling() && !target.identity.boolean("mutationScheduling") && stringIn(method, catalog.MutationMethods) {
		response := failure(id, "EXTENSION_DISCONNECTED", "The browser is still reconnecting. Retry shortly.")
		if !d.park(p, request, response, "extension_disconnected", parkedUntil, acceptedAt) {
			d.routingError(p, request, response, "extension_disconnected")
		}
		return
	}
	if !target.updateReadyAt.IsZero() {
		response := failure(id, "EXTENSION_DISCONNECTED", "This extension is applying a browser-store update. Reconnect after the update; browser actions are not replayed.")
		errorDetails := response.object("error")
		errorDetails["details"] = value(object{"reason": value("extension_updating"), "dispatched": value(false)})
		response["error"] = value(errorDetails)
		d.localResponse(p, request, response)
		return
	}
	meta["transport_owner"] = value(p.owner)
	meta["artifact_ack"] = value(true)
	timeout := daemonOperationTimeout(method, params)
	if method == "health.ping" {
		timeout = min(timeout, healthResponseBudget)
	}
	timeout = remainingOperationTimeout(timeout, acceptedAt, time.Now())
	if timeout <= 0 {
		d.routingError(p, request, failure(id, "EXTENSION_DISCONNECTED", "The browser reconnected too late for this request."), "extension_disconnected")
		return
	}
	meta["deadline_ms"] = value(time.Now().Add(timeout).UnixMilli())
	request["id"], request["meta"] = value(routedID), value(meta)
	pending := &pendingRequest{owner: p, target: target, original: id, method: method, baselineID: params.text("baselineId"), started: time.Now(), meta: meta, hazard: replayHazard(method, params)}
	if method == "health.ping" {
		pending.params = params
	}
	if isVisualBaseline(method) {
		pending.params = params
		pending.visualEpoch = target.accessEpoch
		if method == "screenshot.baseline.compare" {
			pending.visual = d.baselines.visual[pending.baselineID]
			request["params"] = value(pending.visual.params)
		} else {
			pending.params = mcpPick(params, "selector rect")
			request["params"] = value(pending.params)
		}
	}
	pending.requestedTab = request.number("tab_id")
	if !d.scheduleMutation(routedID, pending) {
		d.localResponse(p, request, failure(id, "BRIDGE_BUSY", "Mutation scheduling capacity reached. Nothing was dispatched; retry after running work settles."))
		return
	}
	request["meta"] = value(meta)
	d.pending[routedID] = pending
	p.pending++
	pending.timer = time.AfterFunc(timeout, func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		if d.pending[routedID] == pending {
			if pending.method == "health.ping" {
				pending.unresponsive = true
				d.cancelBrowserRequest(routedID, pending)
				d.finish(routedID, success(id, d.unresponsiveHealth(pending, timeout)))
				return
			}
			response := d.interrupted(routedID, pending, "TIMEOUT", "Extension did not respond in time.")
			if d.queuedBehindCanceled(routedID) {
				err := response.object("error")
				err["message"] = value("Mutation stayed queued behind canceled work on this tab that the browser has not settled. The page may be unresponsive; navigation.reload can take over the tab.")
				err["details"] = value(object{"reason": value("queued_behind_canceled_mutation"), "tabId": value(d.scheduler.entries[routedID].tab), "dispatched": value(false)})
				response["error"] = value(err)
			}
			d.cancelBrowserRequest(routedID, pending)
			d.baselines.abandon(routedID, pending)
			d.finish(routedID, response)
		}
	})
	p.dataTargets[target] = true
	if !target.enqueue(object{"type": value("extension.request"), "request": rawObject(request)}, nil) {
		// Nothing reached the extension, so the request fails now instead of
		// waiting for its timeout.
		response := failure(id, "RESULT_TOO_LARGE", "The request could not be delivered to the browser: it is over the 1 MiB transport limit or the extension connection is closing. Nothing was dispatched.")
		d.baselines.abandon(routedID, pending)
		d.finish(routedID, response)
	}
}

func daemonPendingTimeout(params object) time.Duration {
	// Clamp before adding the margin: raw callers can send MaxInt64, which
	// otherwise overflows into a negative duration and expires immediately.
	timeout := min(params.number("timeoutMs"), protocol.MaxDaemonPendingTimeoutMS-protocol.DaemonPendingTimeoutMarginMS)
	return time.Duration(max(protocol.DefaultDaemonPendingTimeoutMS, timeout+protocol.DaemonPendingTimeoutMarginMS)) * time.Millisecond
}

func (d *daemon) cancelBrowserRequest(id string, pending *pendingRequest) {
	if d.peers[pending.target] {
		pending.target.send(object{"type": value("extension.request_cancelled"), "requestId": value(id)})
	}
}

// interrupted reports a request that ended without an extension reply. A
// scheduled mutation runs only after its grant, so one that never received it
// certainly did not start and stays safe to retry.
func (d *daemon) interrupted(id string, pending *pendingRequest, code, message string) object {
	entry := d.scheduler.entries[id]
	if entry == nil || !entry.granted.IsZero() {
		if pending.hazard {
			message += " Inspect postconditions before retrying a mutation."
		}
		return failure(pending.original, code, message)
	}
	response := failure(pending.original, code, message+" Nothing was dispatched.")
	err := response.object("error")
	err["details"] = value(object{"dispatched": value(false)})
	response["error"] = value(err)
	return response
}

func isProfileRoutingError(reason string) bool {
	return reason == "browser_target_disconnected" || reason == "ambiguous_browser_target"
}

func enabledProfiles(connected []object) []object {
	var profiles []object
	for _, profile := range connected {
		if profile.boolean("accessEnabled") && profile.text("extensionId") != "" {
			profiles = append(profiles, profile)
		}
	}
	return profiles
}

func (d *daemon) routingError(p *peer, request, response object, reason string) {
	err := response.object("error")
	connected := d.snapshot()
	details := object{"reason": value(reason), "connectedExtensions": value(connected), "dispatched": value(false)}
	if isProfileRoutingError(reason) {
		hint := "Use health.ping to find the intended extensionId in connectedExtensions."
		if len(enabledProfiles(connected)) > 0 {
			hint += " For responsive, enabled profiles, use MCP tabs.list to select extensionId and tabId together."
		}
		hint += " Do not disable unrelated windows or fall back to another profile."
		err["recovery"] = value(object{"retry": value(false), "alternativeMethod": value("health.ping"), "hint": value(hint)})
	}
	err["details"] = value(details)
	response["error"] = value(err)
	// Pre-dispatch failures never reach finish. Record the daemon's reason,
	// not the requested target, parameters, or connection snapshot.
	entry := requestLogEntry(request.text("id"), request.text("method"), request.object("meta"), false)
	entry["code"], entry["reason"], entry["dispatched"] = err["code"], value(reason), value(false)
	d.pushServiceLog(entry)
	d.localResponse(p, request, response)
}

func (d *daemon) finish(id string, response object) {
	pending := d.pending[id]
	if pending == nil {
		return
	}
	pending.timer.Stop()
	delete(d.pending, id)
	d.cancelMutation(id)
	pending.owner.pending--
	if artifactKind(pending.method) != "" {
		d.cleanupArtifacts(id, "", "", response.boolean("ok"))
	}
	d.recordCompletion(pending, response.boolean("ok") && !pending.unresponsive)
	response["id"] = value(pending.original)
	meta := response.object("meta")
	if meta == nil {
		meta = object{}
	}
	meta["method"] = value(pending.method)
	meta["protocol_version"] = value(protocolVersion())
	meta["timing"] = value(requestTiming(pending))
	response["meta"] = value(meta)
	protectResponseRecovery(response, pending.method, pending.hazard)
	envelope := agentResponseEnvelope(response)
	if pending.owner.role == "agent" && pending.target.identity.boolean("tokenEstimates") && !privateEstimate(pending.method) && pending.method != "tabs.list" {
		pending.owner.rememberEstimate(id, pending.target.id)
		envelope["estimateId"] = value(id)
	}
	if response.boolean("ok") && (pending.method == "dom.baseline.create" || pending.method == "screenshot.baseline.create") {
		result := response.object("result")
		release := func() {
			id := result.text("baselineId")
			if pending.method == "screenshot.baseline.create" {
				delete(d.baselines.visual, id)
				return
			}
			if d.baselines.owners[id].target == pending.target {
				delete(d.baselines.owners, id)
			}
			if d.peers[pending.target] {
				d.releaseOrphan(pending.target, result)
			}
		}
		accepted := pending.owner.enqueue(envelope, func(ok bool) {
			if !ok {
				d.mu.Lock()
				defer d.mu.Unlock()
				release()
			}
		})
		if !accepted {
			release()
		}
	} else {
		pending.owner.send(envelope)
	}
	d.pushServiceLog(requestLogEntry(pending.original, pending.method, pending.meta, response.boolean("ok")))
	d.grantExtensionReload(pending.target)
}

func requestLogEntry(id, method string, meta object, ok bool) object {
	entry := object{"at": value(time.Now().UTC().Format(time.RFC3339Nano)), "id": value(id), "method": value(method), "ok": value(ok), "source": value[*string](nil)}
	if source := meta.text("source"); source != "" {
		entry["source"] = value(source)
	}
	if era := meta.text("mcp_era"); era != "" {
		entry["mcpEra"] = value(era)
	}
	if caller := meta["caller"]; caller != nil {
		entry["caller"] = caller
	}
	return entry
}

func (d *daemon) response(p *peer, response object) {
	id := response.text("id")
	pending := d.pending[id]
	if pending == nil {
		d.removeMutation(id, p)
		if d.baselines.abandoned[id].target == p {
			delete(d.baselines.abandoned, id)
			if response.boolean("ok") {
				d.releaseOrphan(p, response.object("result"))
			}
		}
		return
	}
	if pending.target != p {
		return
	}
	if !bytes.Equal(response["ok"], []byte("true")) && !bytes.Equal(response["ok"], []byte("false")) {
		d.finish(id, failure(id, "INVALID_REQUEST", "Malformed extension response."))
		return
	}
	d.removeMutation(id, p)
	if isVisualBaseline(pending.method) && response.boolean("ok") {
		d.visualResponse(p, pending, response)
		return
	}
	if artifactKind(pending.method) != "" {
		if !d.store(len(rawObject(response)), false, func() func() {
			valid := true
			if response.boolean("ok") {
				result := response.object("result")
				valid = result.text("delivery") != "artifact" || d.artifacts.matches(result.object("artifact"), pending.owner.owner, id, artifactKind(pending.method))
			}
			return func() {
				if d.pending[id] != pending {
					return
				}
				if !valid && pending.localError == nil {
					pending.localError = failure(id, "ARTIFACT_TRANSFER_INVALID", "Artifact metadata does not match a committed transfer.")
				}
				d.completeResponse(p, pending, response)
			}
		}) {
			d.finish(id, failure(id, "ARTIFACT_QUOTA_EXCEEDED", "Storage queue capacity reached."))
		}
		return
	}
	d.completeResponse(p, pending, response)
}

func (d *daemon) completeResponse(p *peer, pending *pendingRequest, response object) {
	id := response.text("id")
	if response.boolean("ok") {
		if pending.localError != nil {
			d.finish(id, pending.localError)
			return
		}
		if pending.method == "health.ping" {
			// Health is reconstructed by the daemon. Extension cost estimates and
			// other response metadata describe the discarded extension envelope.
			health := d.health(response.object("result"), pending.params.boolean("diagnostics"))
			// Only the responding peer owns access.routeTabId. The snapshot can
			// contain multiple enabled profiles, even with identical tab IDs.
			health["extensionId"] = value(p.id)
			response = success(id, health)
		}
	}
	response = d.baselineResponse(p, pending, response)
	d.finish(id, response)
}

func (d *daemon) disconnect(p *peer) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.initServices()
	delete(d.peers, p)
	d.cleanupArtifacts("", p.owner, "", false)
	if p.role == "extension" {
		d.cleanupArtifacts("", "", p.id, false)
		d.disconnectRecordings(p.id)
		d.baselines.clear(p)
		d.lastExtensionAt = time.Now()
	}
	d.dropParked(p, "")
	for id, action := range d.windowActions {
		if action.source == p || action.target == p {
			d.finishWindowAction(id, "The browser disconnected. Try again.")
		}
	}
	releasedTargets := map[*peer]bool{}
	for id, pending := range d.pending {
		if pending.owner == p {
			releasedTargets[pending.target] = true
			d.cancelBrowserRequest(id, pending)
			d.baselines.abandon(id, pending)
			if artifactKind(pending.method) != "" {
				d.cleanupArtifacts(id, "", "", false)
			}
			d.recordCompletion(pending, false)
			pending.timer.Stop()
			delete(d.pending, id)
			d.cancelMutation(id)
			p.pending--
		} else if pending.target == p {
			d.finish(id, d.interrupted(id, pending, "EXTENSION_DISCONNECTED", "The selected browser profile disconnected."))
		}
	}
	// Dropping an agent's requests can leave an extension with nothing in
	// flight. Grant a waiting reload now, as finish does, instead of leaving
	// the extension refusing work until the update window lapses.
	for target := range releasedTargets {
		if target != nil {
			d.grantExtensionReload(target)
		}
	}
	for target := range p.dataTargets {
		if d.peers[target] {
			target.send(object{"type": value("extension.owner_disconnected"), "ownerId": value(p.owner)})
		}
	}
	for other := range d.peers {
		delete(other.dataTargets, p)
	}
	if p.role == "extension" {
		for id, entry := range d.scheduler.entries {
			if entry.target == p {
				d.removeMutation(id, p)
			}
		}
		d.windows()
		if p.settling() {
			d.retryParked()
		}
	}
}

// lockWithin reports whether d.mu could be taken within the timeout. On
// success the lock is held and the caller must release it.
func (d *daemon) lockWithin(timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if d.mu.TryLock() {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (d *daemon) initServices() {
	if d.artifacts == nil {
		d.artifacts = newArtifactStore(filepath.Join(d.config.home, "artifacts"))
	}
	if d.recordings == nil {
		d.recordings = newRecordingStore(filepath.Join(d.config.home, "recordings"))
	}
	if d.baselines == nil {
		d.baselines = newBaselineRegistry()
	}
	if d.windowActions == nil {
		d.windowActions = make(map[string]*pendingWindowAction)
	}
}

func (d *daemon) localResponse(p *peer, request, response object) {
	meta := response.object("meta")
	meta["method"] = request["method"]
	response["meta"] = value(meta)
	protectResponseRecovery(response, request.text("method"), replayHazard(request.text("method"), request.object("params")))
	if request.text("method") != "session.journal_read" && request.text("method") != "session.journal_delete" {
		d.recordOutcome(request.text("method"), request.object("meta"), response.boolean("ok"))
	}
	p.respond(response)
}

func (d *daemon) localService(p *peer, request, params object) bool {
	method, id := request.text("method"), request.text("id")
	if (method == "artifact.read" || method == "artifact.delete") && !artifactIDPattern.MatchString(params.text("artifactId")) {
		d.localResponse(p, request, failure(id, "INVALID_REQUEST", "artifactId is invalid."))
		return true
	}
	if method == "session.journal_read" || method == "session.journal_delete" {
		valid := recordingIDPattern.MatchString(params.text("journalId"))
		for key := range params {
			if key != "journalId" && (method != "session.journal_read" || (key != "offset" && key != "maxBytes")) {
				valid = false
			}
		}
		if !valid {
			d.localResponse(p, request, failure(id, "INVALID_REQUEST", "Invalid journal capability or parameters."))
			return true
		}
	}
	switch method {
	case "setup.get_status":
		d.setupRequest(p, request, d.setupStatus, "INTERNAL_ERROR")
		return true
	case "setup.install":
		if !localControlPeer(p) {
			d.localResponse(p, request, failure(id, "ACCESS_DENIED", "setup.install is restricted to local Browser Bridge clients."))
			return true
		}
		d.setupRequest(p, request, func() (object, error) { return setupInstall(d.config, params) }, "INVALID_REQUEST")
		return true
	case "artifact.delete", "artifact.read", "session.journal_read", "session.journal_delete":
		d.storageRequest(p, request, func() object { return d.localStorageResponse(p.owner, request, params) })
		return true
	default:
		return false
	}
}

func (d *daemon) localStorageResponse(owner string, request, params object) object {
	method, id := request.text("method"), request.text("id")
	var result object
	var err error
	fallback := "INTERNAL_ERROR"
	switch method {
	case "artifact.delete":
		result, err = d.artifacts.delete(params.text("artifactId"), owner)
	case "artifact.read", "session.journal_read":
		offset, offsetOK := serviceInteger(params, "offset")
		limit, limitOK := serviceInteger(params, "maxBytes")
		if params["offset"] == nil || bytes.Equal(params["offset"], []byte("null")) {
			offset, offsetOK = 0, true
		}
		if params["maxBytes"] == nil || bytes.Equal(params["maxBytes"], []byte("null")) {
			limit, limitOK = artifactChunkBytes, true
		}
		if method == "artifact.read" {
			offset, limit = serviceClampInt(params, "offset", 0, artifactMaxBytes, 0), serviceClampInt(params, "maxBytes", 1, artifactChunkBytes, artifactChunkBytes)
			offsetOK, limitOK = true, true
		}
		if !offsetOK || !limitOK || offset < 0 || limit < 1 || limit > artifactChunkBytes {
			err = serviceFailure("INVALID_REQUEST", "Invalid read range.")
		} else if method == "artifact.read" {
			result, err = d.artifacts.read(params.text("artifactId"), owner, offset, limit)
		} else {
			result, err = d.recordings.read(params.text("journalId"), offset, limit)
			fallback = "ARTIFACT_NOT_FOUND"
		}
	case "session.journal_delete":
		result, err = d.recordings.delete(params.text("journalId"))
		fallback = "ARTIFACT_NOT_FOUND"
	}
	if err != nil && fallback == "ARTIFACT_NOT_FOUND" {
		var typed *serviceError
		if !errors.As(err, &typed) {
			err = serviceFailure("ARTIFACT_NOT_FOUND", "Recording journal unavailable.")
		}
	}
	return serviceResponse(id, result, err, fallback)
}

// sensitiveReadSources lists every sensitive.read source in protocol order.
var sensitiveReadSources = []string{"local_storage", "session_storage", "response_body", "indexeddb"}

// gatedSensitiveSource reports whether a source sits behind the sensitive-data
// gates. Web Storage predates them; any other value, known or not, is gated.
func gatedSensitiveSource(source string) bool {
	return source != "local_storage" && source != "session_storage"
}

// sensitiveReadPolicy rejects unknown sources with the supported list and
// refuses gated sources from agents that may be on another machine, unless the
// browser machine opted in. It runs before dispatch, so nothing reaches Chrome.
func (d *daemon) sensitiveReadPolicy(p *peer, id string, params object) object {
	source := params.text("source")
	if !stringIn(source, sensitiveReadSources) {
		response := failure(id, "INVALID_REQUEST", "source must be one of "+strings.Join(sensitiveReadSources, ", ")+".")
		e := response.object("error")
		e["details"] = value(object{"reason": value("unsupported_source"), "supportedSources": value(sensitiveReadSources), "dispatched": value(false)})
		response["error"] = value(e)
		return response
	}
	if !gatedSensitiveSource(source) || !d.refusesRemoteSensitiveReads(p) {
		return nil
	}
	return remoteSensitiveReadDenied(id, source)
}

func (d *daemon) refusesRemoteSensitiveReads(p *peer) bool {
	return d.remoteCapableAgent(p) && !d.config.remoteSensitiveReads
}

func remoteSensitiveReadDenied(id, source string) object {
	response := failure(id, "ACCESS_DENIED", "Gated sensitive reads are refused over the remote proxy transport. On the browser machine, run `bbx proxy enable --remote-sensitive-reads allow` to allow them.")
	e := response.object("error")
	e["details"] = value(object{"reason": value("remote_sensitive_reads_disabled"), "source": value(source), "setting": value("proxy.remoteSensitiveReads"), "dispatched": value(false)})
	response["error"] = value(e)
	return response
}

// remoteCapableAgent reports whether an agent connection may come from another
// machine: a TCP agent while proxy mode is on, or any TCP agent when the daemon
// binds a non-loopback address. A loopback bind without proxy mode (the default
// Windows transport) is local-only. Unknown connection state counts as remote.
func (d *daemon) remoteCapableAgent(p *peer) bool {
	if p.role != "agent" {
		return false
	}
	if p.conn == nil || p.conn.RemoteAddr() == nil {
		return true
	}
	if network := p.conn.RemoteAddr().Network(); network == "unix" || network == "pipe" {
		return false
	}
	if d.config.proxyTransport {
		return true
	}
	host, _, err := net.SplitHostPort(d.config.bind)
	return err != nil || !loopbackHost(host)
}

func localControlPeer(p *peer) bool {
	if p.role == "extension" {
		return true
	}
	if p.conn == nil {
		return false
	}
	addr := p.conn.RemoteAddr()
	if addr.Network() == "unix" || addr.Network() == "pipe" {
		return true
	}
	return false
}
