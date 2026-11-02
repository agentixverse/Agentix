/**
 * Threshold rules, in two kinds. Pre-trade: rules that can be known before a trade, run inside the door against the trade's would-be result. Post-trade: rules about outcomes, such as daily loss, run on every fill and event; a breach raises a halt through the kill switch.
 *
 * Asks:    positions, valuation, kill-switch
 * Today:   thresholds() in host/src/reflex/reflex.ts, run on a 1-second timer
 * Spec:    docs/concepts/policy.mdx
 * Status:  post-trade part built, moving; pre-trade to build (2.1)
 */
export {};
