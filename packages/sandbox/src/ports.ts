/**
 * What sandbox needs to know about the world, answered by whoever wires it. It never reads a business table.
 *
 * Owns:    —
 * Offers:  SandboxPorts: orbFacts(orb) → { archived, networkThread, fillsMoved }; onHealth(scope, unhealthy); mayAct(orb) for the wallet
 * Asks:    —
 * Today:   the SQL on orbs, threads, actions and journal in host/src/sandbox/sandboxes.ts
 * Spec:    —
 * Status:  to build
 */
export {};
