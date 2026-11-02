/**
 * What decides 'now': the wall clock live, the tape clock in a studio test.
 *
 * Owns:    —
 * Offers:  Clock
 * Asks:    —
 * Spec:    docs/concepts/tape-and-clock.mdx#the-clock
 * Spec:    context/build-plan.md (step 5.1, the simulator: the whole host on a fake clock)
 * Status:  to build with the simulator
 * Note:    a studio test is a calculation, so its tape clock is the bar it is on, and live reads the wall clock; the only clock to hand in is the simulator's
 */
export {};
