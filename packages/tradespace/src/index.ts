/**
 * tradespace's public surface: the commands host's API and the app call. Offices are internal; only commands leave.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    —
 * Today:   new
 * Spec:    —
 * Status:  to build
 * Note:    asks point one way: workflows → strategy, agents → trading → the tradespace's nouns (accounts, sectors, orbs, threads, provisioning) → activity. Inside trading, the door and the sweep ask the kill switch; the kill switch asks nothing above it
 * Note:    a lower office tells a higher one by filing in the journal, never by calling it
 * Gap:     a backtest needs a whole tradespace on a scratch database, so tradespace must be built by createTradespace({ db, clock, act, reads, harness }) with no module-level state
 */
export {};
