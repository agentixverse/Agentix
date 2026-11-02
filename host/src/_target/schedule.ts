/**
 * When work happens: each deployment at its bar's close; reconciliation after fills and on a slow schedule, inside the thread's rate limit; the sweep; idle workers. Events from the journal wake everything else.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    —
 * Today:   beat() in host/src/composition/host.ts
 * Spec:    —
 * Status:  built, moving
 * Was:      the 1-second beat read 300 bars per deployment every second and every orb's balance every second
 */
export {};
