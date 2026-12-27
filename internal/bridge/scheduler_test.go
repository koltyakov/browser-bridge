package bridge

import (
	"strings"
	"testing"
	"time"
)

func TestMutationSchedulerSerializesTabsAndHoldsCanceledInput(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	first, second := serviceTestPeer(t, d, "agent"), serviceTestPeer(t, d, "agent")
	route := func(owner *peer, tab int64) object {
		t.Helper()
		request := newRequest("input.click", object{"target": value(object{"selector": value("button")})}, nil, tab)
		d.route(owner, request)
		forwarded := serviceNextMessage(t, extension).object("request")
		if !forwarded.object("meta").boolean("mutation_schedule") {
			t.Fatal("mutation was not scheduled")
		}
		return forwarded
	}
	a, b, c := route(first, 12), route(second, 12), route(second, 34)
	ready := func(request object, tab int) {
		d.handle(extension, object{"type": value("extension.mutation_ready"), "requestId": request["id"], "tabId": value(tab)})
	}
	ready(b, 12)
	if len(extension.out) != 0 {
		t.Fatal("later preparation passed the earlier unknown target")
	}
	ready(a, 12)
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != a.text("id") {
		t.Fatalf("wrong first grant: %s", value(grant))
	}
	ready(c, 34)
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != c.text("id") {
		t.Fatalf("independent tab was blocked: %s", value(grant))
	}
	d.handle(first, object{"type": value("agent.cancel"), "requestId": value(d.pending[a.text("id")].original)})
	if cancel := serviceNextMessage(t, extension); cancel.text("type") != "extension.request_cancelled" {
		t.Fatalf("cancel was not delivered: %s", value(cancel))
	}
	<-first.out
	if len(extension.out) != 0 || d.schedulerMetrics().number("canceling") != 1 {
		t.Fatal("caller cancellation released an input that has not settled")
	}
	d.response(extension, success(a.text("id"), object{}))
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != b.text("id") {
		t.Fatalf("settled input did not release its slot: %s", value(grant))
	}
	d.response(extension, success(b.text("id"), object{}))
	d.response(extension, success(c.text("id"), object{}))
	if len(d.scheduler.entries) != 0 {
		t.Fatal("completed mutations retained scheduler entries")
	}
}

func TestMutationSchedulerDoesNotScheduleReadsOrTrustAgentMetadata(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	request := newRequest("page.get_state", nil, object{"mutation_schedule": value(true)}, 12)
	d.route(agent, request)
	forwarded := serviceNextMessage(t, extension).object("request")
	if forwarded.object("meta")["mutation_schedule"] != nil || len(d.scheduler.entries) != 0 {
		t.Fatal("agent metadata enabled scheduling for a read")
	}
	d.response(extension, success(forwarded.text("id"), object{}))
	response := serviceNextMessage(t, agent).object("response")
	if response.object("meta").object("timing").boolean("scheduled") {
		t.Fatal("read timing claimed scheduling")
	}
}

func TestMutationSchedulerRevokesQueuedWorkButRetainsRunningSlots(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	ids := []string{}
	for i := 0; i < 2; i++ {
		d.route(agent, newRequest("input.perform", object{"steps": value([]object{})}, nil, 12))
		id := serviceNextMessage(t, extension).object("request").text("id")
		ids = append(ids, id)
		d.mutationReady(extension, object{"requestId": value(id), "tabId": value(12)})
		if i == 0 {
			serviceNextMessage(t, extension)
		}
	}
	d.handle(extension, object{"type": value("extension.access_update"), "accessEnabled": value(false)})
	for i := 0; i < 2; i++ {
		if serviceNextMessage(t, agent).object("response").object("error").text("code") != "ACCESS_DENIED" {
			t.Fatal("revoked mutation did not fail")
		}
		if serviceNextMessage(t, extension).text("type") != "extension.request_cancelled" {
			t.Fatal("revoked work did not receive cancellation")
		}
	}
	if d.schedulerMetrics().number("canceling") != 1 || len(d.scheduler.entries) != 1 {
		t.Fatal("revocation released running input or retained unstarted input")
	}
	d.response(extension, failure(ids[0], "ACCESS_DENIED", "settled"))
	if len(d.scheduler.entries) != 0 {
		t.Fatal("settled revoked input retained its slot")
	}
}

func TestMutationSchedulerCapacityOwnershipAndQueuedCancellation(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	other := serviceTestPeer(t, d, "extension")
	agent := serviceTestPeer(t, d, "agent")
	for i := 0; i < 32; i++ {
		id := uniqueID()
		pending := &pendingRequest{target: extension, method: "input.perform", meta: object{}}
		if !d.scheduleMutation(id, pending) {
			t.Fatal("queue filled early")
		}
		d.removeMutation(id, other)
		if d.scheduler.entries[id] == nil {
			t.Fatal("another profile released the scheduling slot")
		}
	}
	if d.scheduleMutation(uniqueID(), &pendingRequest{target: extension, method: "input.click", meta: object{}}) {
		t.Fatal("unbounded per-profile queue")
	}
	for id := range d.scheduler.entries {
		d.cancelMutation(id)
	}
	if len(d.scheduler.entries) != 0 {
		t.Fatal("unstarted canceled work retained capacity")
	}
	delete(d.peers, other)
	id := uniqueID()
	pending := &pendingRequest{target: extension, owner: agent, method: "input.click", original: id, meta: object{}, started: time.Now()}
	if !d.scheduleMutation(id, pending) {
		t.Fatal("capacity did not recover")
	}
	d.pending[id] = pending
	agent.pending++
	pending.timer = time.AfterFunc(time.Hour, func() {})
	d.mutationReady(extension, object{"requestId": value(id), "tabId": value("wrong")})
	if serviceNextMessage(t, agent).object("response").object("error").text("code") != "INVALID_REQUEST" {
		t.Fatal("invalid scheduling target was not rejected")
	}
}

func TestMutationSchedulerSlowPreparationDoesNotBlockKnownOtherTabs(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	d.route(agent, newRequest("input.click", nil, nil, 12))
	first := serviceNextMessage(t, extension).object("request")
	d.route(agent, newRequest("input.click", nil, nil, 34))
	second := serviceNextMessage(t, extension).object("request")
	d.mutationReady(extension, object{"requestId": second["id"], "tabId": value(34)})
	if serviceNextMessage(t, extension).text("requestId") != second.text("id") {
		t.Fatal("slow preparation blocked a known independent tab")
	}
	d.mutationReady(extension, object{"requestId": first["id"], "tabId": value(99)})
	if serviceNextMessage(t, agent).object("response").object("error").text("code") != "INVALID_REQUEST" {
		t.Fatal("preparation changed an explicitly requested tab")
	}
	d.response(extension, success(second.text("id"), object{}))
}

func TestMutationSchedulerNavigationTakesOverCanceledTurn(t *testing.T) {
	t.Run("reload queued before cancellation", func(t *testing.T) { testNavigationTakeover(t, true) })
	t.Run("reload queued after cancellation", func(t *testing.T) { testNavigationTakeover(t, false) })
}

func testNavigationTakeover(t *testing.T, queueFirst bool) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	route := func(method string) object {
		t.Helper()
		d.route(agent, newRequest(method, nil, nil, 12))
		request := serviceNextMessage(t, extension).object("request")
		d.mutationReady(extension, object{"requestId": request["id"], "tabId": value(12)})
		return request
	}
	click := route("input.click")
	serviceNextMessage(t, extension) // grant
	typed := route("input.type")
	var reload object
	if queueFirst {
		reload = route("navigation.reload")
		if len(extension.out) != 0 {
			t.Fatal("navigation preempted live input")
		}
	}
	d.handle(agent, object{"type": value("agent.cancel"), "requestId": value(d.pending[click.text("id")].original)})
	if cancel := serviceNextMessage(t, extension); cancel.text("type") != "extension.request_cancelled" {
		t.Fatal("expected cancellation before navigation grant")
	}
	serviceNextMessage(t, agent)
	if !queueFirst {
		if len(extension.out) != 0 {
			t.Fatal("input ran beside an unsettled canceled command")
		}
		reload = route("navigation.reload")
	}
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != reload.text("id") {
		t.Fatalf("navigation could not recover the tab: %s", value(grant))
	}
	d.response(extension, success(reload.text("id"), object{}))
	serviceNextMessage(t, agent)
	if len(extension.out) != 0 {
		t.Fatal("input ran before the canceled command settled")
	}
	d.response(extension, failure(click.text("id"), "TIMEOUT", "settled"))
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != typed.text("id") {
		t.Fatalf("settled command did not release queued input: %s", value(grant))
	}
	d.response(extension, success(typed.text("id"), object{}))
}

func TestMutationSchedulerReleasesUnsettledCanceledTurn(t *testing.T) {
	grace := canceledMutationGrace
	canceledMutationGrace = 10 * time.Millisecond
	t.Cleanup(func() { canceledMutationGrace = grace })
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	d.route(agent, newRequest("input.click", nil, nil, 12))
	click := serviceNextMessage(t, extension).object("request")
	d.mutationReady(extension, object{"requestId": click["id"], "tabId": value(12)})
	serviceNextMessage(t, extension)
	d.route(agent, newRequest("input.type", nil, nil, 12))
	typed := serviceNextMessage(t, extension).object("request")
	d.mutationReady(extension, object{"requestId": typed["id"], "tabId": value(12)})
	d.mu.Lock()
	if d.scheduler.entries[click.text("id")].deadline.Before(time.Now().Add(time.Second)) {
		t.Fatal("scheduled work did not record its request deadline")
	}
	d.scheduler.entries[click.text("id")].deadline = time.Now()
	d.handle(agent, object{"type": value("agent.cancel"), "requestId": value(d.pending[click.text("id")].original)})
	if !d.queuedBehindCanceled(typed.text("id")) {
		t.Fatal("queued work did not report the canceled blocker")
	}
	d.mu.Unlock()
	serviceNextMessage(t, extension) // request_cancelled
	deadline := time.Now().Add(time.Second)
	for {
		d.mu.Lock()
		released := d.scheduler.entries[click.text("id")] == nil
		d.mu.Unlock()
		if released {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("unsettled canceled work held the tab past its grace period")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != typed.text("id") {
		t.Fatalf("expired turn did not release queued input: %s", value(grant))
	}
	d.mu.Lock()
	d.response(extension, success(click.text("id"), object{}))
	d.mu.Unlock()
	if d.scheduler.entries[typed.text("id")] == nil {
		t.Fatal("a late settlement released another request's slot")
	}
}

func TestMutationSchedulerInvalidTargetReleasesExtensionAndAccessRegrants(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	d.route(agent, newRequest("input.click", nil, nil, 12))
	first := serviceNextMessage(t, extension).object("request")
	d.mutationReady(extension, object{"requestId": first["id"], "tabId": value(99)})
	if message := serviceNextMessage(t, extension); message.text("type") != "extension.request_cancelled" || message.text("requestId") != first.text("id") {
		t.Fatalf("rejected preparation left the extension waiting: %s", value(message))
	}
	serviceNextMessage(t, agent)
	extension.access = false
	d.route(agent, newRequest("input.click", nil, nil, 12))
	second := serviceNextMessage(t, extension).object("request")
	d.mutationReady(extension, object{"requestId": second["id"], "tabId": value(12)})
	if len(extension.out) != 0 {
		t.Fatal("mutation granted without access")
	}
	d.handle(extension, object{"type": value("extension.access_update"), "accessEnabled": value(true)})
	for len(extension.out) > 0 {
		if message := serviceNextMessage(t, extension); message.text("type") == "extension.mutation_granted" {
			return
		}
	}
	t.Fatal("restored access did not grant ready work")
}

func TestInterruptedMutationsReportWhetherTheyStarted(t *testing.T) {
	d := serviceTestDaemon(t)
	extension := serviceTestPeer(t, d, "extension")
	extension.identity["mutationScheduling"] = value(true)
	agent := serviceTestPeer(t, d, "agent")
	route := func() object {
		d.route(agent, newRequest("input.click", object{"target": value(object{"selector": value("button")})}, nil, 12))
		request := serviceNextMessage(t, extension).object("request")
		d.mutationReady(extension, object{"requestId": request["id"], "tabId": value(12)})
		return request
	}
	running := route()
	if grant := serviceNextMessage(t, extension); grant.text("requestId") != running.text("id") {
		t.Fatalf("wrong grant: %s", value(grant))
	}
	waiting := route()
	cancel := func(request object) object {
		d.handle(agent, object{"type": value("agent.cancel"), "requestId": value(d.pending[request.text("id")].original)})
		return serviceNextMessage(t, agent).object("response").object("error")
	}
	if err := cancel(waiting); string(err.object("details")["dispatched"]) != "false" || !strings.Contains(err.text("message"), "Nothing was dispatched") || !err.object("recovery").boolean("retry") {
		t.Fatalf("a queued click looks like it may have run: %s", value(err))
	}
	if err := cancel(running); err.object("details")["dispatched"] != nil || !err.object("details").boolean("outcomeUncertain") || err.object("recovery").boolean("retry") {
		t.Fatalf("a dispatched click looks safe to repeat: %s", value(err))
	}
}
