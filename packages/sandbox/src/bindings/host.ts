/**
 * The server behind a thread's bindings: each binding calls back over this thread's own socket, and only for what its manifest asked. A thread never holds the socket.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    —
 * Today:   hostServer and hostSide in host-old/src/sandbox/sandboxes.ts; the binding modules in host-old/src/sandbox/bindings.ts
 * Was:     interfaces/rpc/index.ts
 * Was:     interfaces/rpc/middleware/localhost-only.ts
 * Was:     interfaces/rpc/middleware/auth.ts (empty)
 * Was:     interfaces/rpc/targets/log-target.ts
 * Spec:    docs/threads/spec.mdx#what-the-host-gives-a-thread
 * Status:  built, moving
 */
export {};
