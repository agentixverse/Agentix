/**
 * Blocks with no model, at each bar's close: every closed bar checked once and in order; exits, then entries, then thresholds. A fired probe is filed as a signal.
 *
 * Owns:    signal, block.unknown
 * Offers:  —
 * Asks:    ./reflex/cel_wasm (load: check a block against its kind, evaluate it on the bar that has just closed)
 * Today:   host-old/src/reflex/step.ts (one bar: exits, then entries, for live and a test alike)
 * Today:   host-old/src/reflex/reflex.ts (trade-impl: the step's orders go to the door; a stop waits for its fill)
 * Today:   host-old/src/reflex/needs.ts (what blocks read, matched at deploy and in a test)
 * Today:   host-old/src/reflex/blocks.ts (cel_wasm in its sandbox, and the checks at save)
 * Was:     infrastructure/queues/trading/strategy-monitor/processor.ts
 * Was:     infrastructure/queues/trading/strategy-monitor/worker.ts
 * Was:     services/strategy/intent-book.ts
 * Was:     services/strategy/intent-service.ts
 * Was:     services/strategy/trigger-plate.ts
 * Spec:    docs/concepts/strategies.mdx#the-reflex
 * Status:  built, moving
 */
export {};
