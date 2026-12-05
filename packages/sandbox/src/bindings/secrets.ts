/**
 * A thread's secure storage: a private, encrypted key-value store for one thread on one orb. What it does with a value is its own business.
 *
 * Owns:    instance_secrets
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/sandbox/secrets.ts
 * Spec:    docs/reference/threads/bindings/secrets.mdx
 * Status:  built, moving
 * Note:    a table in our database rather than a file of its own, measured fast enough; one master key per data folder, in the OS keychain
 */
export {};
