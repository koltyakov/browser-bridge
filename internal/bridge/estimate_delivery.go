package bridge

import (
	"context"
	"time"
)

// Only the connection that received a response can report its estimate.
// Keep no request body, tab data or long-lived references to disconnected peers.
type estimateRoute struct {
	routed, extension string
	expires           time.Time
}

func (p *peer) rememberEstimate(id, extension string) {
	now := time.Now()
	for len(p.estimateRoutes) > 0 && (len(p.estimateRoutes) >= 128 || !now.Before(p.estimateRoutes[0].expires)) {
		p.estimateRoutes = p.estimateRoutes[1:]
	}
	// Use the daemon's unique ID even if a client reuses its own request ID.
	// A CLI batch can take four waves of two-minute operations.
	p.estimateRoutes = append(p.estimateRoutes, estimateRoute{id, extension, now.Add(10 * time.Minute)})
}

func (d *daemon) forwardEstimate(p *peer, message object) {
	id := message.text("requestId")
	text, textOK := serviceInteger(message, "estimatedTextTokens")
	image, imageOK := serviceInteger(message, "estimatedImageTokens")
	if !validID(id) || !textOK || text <= 0 || text > maxMessageBytes || !imageOK || image < 0 || image > maxMessageBytes {
		return
	}
	for i, route := range p.estimateRoutes {
		if route.routed != id {
			continue
		}
		p.estimateRoutes = append(p.estimateRoutes[:i], p.estimateRoutes[i+1:]...)
		if time.Now().Before(route.expires) {
			for target := range p.dataTargets {
				if target.id == route.extension && d.peers[target] {
					target.send(object{"type": value("extension.estimate"), "requestId": value(route.routed),
						"estimatedTextTokens": value(text), "estimatedImageTokens": value(image)})
					break
				}
			}
		}
		return
	}
}

// One receipt per output, or per item for a batch. Sequential internal reads
// (selector lookup, extraction, retries) attribute only the final result.
// Each worker must have its own receipt. Split before starting parallel reads
// or disable tracking for discovery that combines multiple destinations.
type tokenDelivery struct {
	client  *client
	id      string
	text    int
	private bool
	items   []tokenDelivery
}

type deliveryKey struct{}

func (report *tokenDelivery) track(ctx context.Context) context.Context {
	return context.WithValue(ctx, deliveryKey{}, report)
}

func withoutDelivery(ctx context.Context) context.Context {
	return context.WithValue(ctx, deliveryKey{}, (*tokenDelivery)(nil))
}

func deliveryFrom(ctx context.Context) *tokenDelivery {
	report, _ := ctx.Value(deliveryKey{}).(*tokenDelivery)
	return report
}

func (report *tokenDelivery) split(n int) []tokenDelivery {
	if report == nil {
		return make([]tokenDelivery, n)
	}
	report.items = make([]tokenDelivery, n)
	return report.items
}

// The response envelope advertises support only when the daemon and the
// routed extension both support feedback. Never send new commands to old peers.
func (report *tokenDelivery) send(text, image int) {
	if report.client == nil || report.private || text <= 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	message := object{"type": value("agent.estimate"), "requestId": value(report.id),
		"estimatedTextTokens": value(text), "estimatedImageTokens": value(image)}
	if written, err := report.client.writer.sendContext(ctx, message); err != nil && written {
		report.client.fail(err) // An incomplete frame cannot share the stream.
	}
}

func (report *tokenDelivery) complete(result object) {
	if report.client != nil {
		report.send(deliveredTokens(result))
	}
	for i := range report.items {
		item := &report.items[i]
		item.send(item.text, 0)
	}
}
