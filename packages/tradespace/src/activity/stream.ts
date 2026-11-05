/**
 * The journal with a live tail: after each commit, readers waiting on matching entries hear at once. Each reader stores its last seen seq and catches up from it at boot, so nothing is missed and nothing is heard twice. Managers, the kill switch's projection, notifications and the app's stream all hear this way.
 *
 * Owns:    —
 * Offers:  subscribe(name, from_seq, filter)
 * Asks:    activity/journal
 * Today:   onAppended in host-old/src/trading/journal.ts, published on the bus by host-old/src/composition/host.ts; GET /sectors/:id/stream in host-old/src/api/server.ts
 * Was:     services/trading/trade-stream-service.ts (its broker; the SSE part goes to the API)
 * Spec:    context/architecture/design-review.md (2.2: how a part learns what happened)
 * Status:  built (1.3), moving
 */
export {};
