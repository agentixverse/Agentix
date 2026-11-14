/**
 * `agentix:store`: a thread's own files by key, in a format of its choosing, one store per thread across
 * its orbs, at most 100 MiB (104,857,600 bytes; decision 45). The market threads keep every bar they publish here and serve
 * `bars` from it. Never the record of money.
 *
 * Owns:    thread_store
 * Offers:  —
 * Asks:    —
 * Today:   storeRoute in host-old/src/sandbox/sandboxes.ts; the binding module in host-old/src/sandbox/bindings.ts
 * Spec:    docs/reference/threads/bindings/store.mdx
 * Status:  built, moving
 */
export {};
