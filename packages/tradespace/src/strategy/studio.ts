/**
 * A test is a calculation, not a place: one bar step and the door's own question over closed bars, in a sandbox of its own with no bindings, with fills priced by the costs the test is given. It saves only its report, named by its hash.
 *
 * Owns:    tests, the test machine
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/reflex/studio.ts: reads everything a test can read, and hands it to the sandbox in one batch
 * Today:   host-old/src/reflex/backtest-impl.ts: the engine as an answerer: what the blocks say once over every bar, the door's own question, and fills per set of costs
 * Today:   createTest in host-old/src/reflex/studio.ts
 * Today:   scan.go in cel_wasm: a whole run's bars, held once
 * Was:     services/trading/backtest/backtest-service.ts
 * Was:     services/trading/backtest/invariant-backtester.ts
 * Was:     services/strategy/probe-measurement-service.ts
 * Was:     infrastructure/queues/backtesting/processor.ts
 * Was:     infrastructure/queues/backtesting/worker.ts
 * Spec:    docs/concepts/strategies.mdx#three-ways-to-try-a-strategy
 * Spec:    docs/concepts/strategies.mdx#a-test (costs are the test's settings, one value or a range)
 * Gap:     margin, so shorts and perps can be tested: build plan 3.2b
 * Status:  built, moving
 */
export {};
