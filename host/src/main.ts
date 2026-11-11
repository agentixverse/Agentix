/**
 * The process: start, recover in its fixed order, report readiness, stop. Collects every package's stored machines for the boot check.
 *
 * Owns:    boots, the host machine
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/main.ts
 * Today:   the boots rows in host-old/src/composition/host.ts (record, recover)
 * Today:   host-old/src/lifecycle/machines.ts (STORED)
 * Was:     server.ts
 * Spec:    docs/reference/laws/state-machine.mdx
 * Status:  built, moving
 */
export {};
