/**
 * tradespace's public surface: the commands host's API and the app call. Offices are internal; only commands leave.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    —
 * Today:   new
 * Spec:    —
 * Status:  to build
 * Note:    asks point one way: workflows → strategies, studio, agents → missions, execution → kill-switch, policy → positions, portfolio → accounts, sectors, orbs, threads, provisioning → activity, notifications
 * Note:    a lower office tells a higher one by filing in the journal, never by calling it
 * Gap:     a backtest needs a whole tradespace on a scratch database, so tradespace must be built by createTradespace({ db, clock, act, reads, harness }) with no module-level state
 */
export {};
