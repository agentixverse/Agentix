/**
 * A test is a calculation, not a place: the template's blocks and the door's checks over closed bars on the tape clock, with fills priced by the costs the test is given. It saves only its report, named by its hash.
 *
 * Owns:    tests, the test machine
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/reflex/studio.ts: the reflex's own decisions (exitFires, probeFires, conditionFails in host-old/src/reflex/reflex.ts) over the tape, writing nothing
 * Today:   createTest in host-old/src/reflex/studio.ts
 * Was:     services/trading/backtest/backtest-service.ts
 * Was:     services/trading/backtest/invariant-backtester.ts
 * Was:     services/strategy/probe-measurement-service.ts
 * Was:     infrastructure/queues/backtesting/processor.ts
 * Was:     infrastructure/queues/backtesting/worker.ts
 * Spec:    docs/concepts/strategies.mdx#three-ways-to-try-a-strategy
 * Spec:    docs/concepts/strategies.mdx#a-test (costs are the test's settings, one value or a range)
 * Gap:     today the fee and slippage come from a backtest section in the thread's manifest; build plan 2.4 moves them
 * Status:  built, moving
 */
export {};
