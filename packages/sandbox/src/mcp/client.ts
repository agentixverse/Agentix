/**
 * The MCP client for a thread: JSON-RPC over the worker's own unix socket, never a TCP port, with a timeout on every call. No answer in time is unknown, never failed, so a sender never guesses. read, act and the readiness ping all go through it.
 *
 * Owns:    —
 * Offers:  callThread(socket, method, params, timeoutMs)
 * Asks:    —
 * Today:   post in host-old/src/sandbox/sandboxes.ts
 * Today:   the ping and call in host-old/src/sandbox/sandboxes.ts that use it
 * Was:     services/system/threads/thread-service.ts (a TCP port per worker)
 * Was:     interfaces/neural/index.ts (an MCP server per thread for the agent)
 * Spec:    docs/reference/threads/tools/overview.mdx
 * Status:  built, moving
 */
export {};
