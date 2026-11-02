/**
 * The journal with a live tail: after each commit, readers waiting on matching entries hear at once. Each reader stores its last seen seq and catches up from it at boot, so nothing is missed and nothing is heard twice. Managers, the kill switch's projection, notifications and the app's stream all hear this way.
 *
 * Owns:    —
 * Offers:  subscribe(name, from_seq, filter)
 * Asks:    activity/journal
 * Today:   the seen_seq polling in host-old/src/agents/managers.ts, every second
 * Was:     services/trading/trade-stream-service.ts (its broker; the SSE part goes to the API)
 * Spec:    context/architecture/design-review.md (2.2: how a part learns what happened)
 * Status:  to build
 */
export {};
