/**
 * Signs only an admitted action's payload: checks it is that action, simulates it, checks your limits, asks you above a size, records the hash. Owns the nonce.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    ports.mayAct, an approvals port
 * Today:   new
 * Spec:    docs/threads/wallet.mdx
 * Status:  to build, with the first chain thread
 */
export {};
