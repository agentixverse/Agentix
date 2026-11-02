/**
 * The wallet: keys made and kept on this machine, exported only by you. It signs only an admitted action's payload: it checks it is that action, simulates it, checks your limits, asks you above a size, and records the hash. It owns the nonce.
 *
 * Asks:    ports.mayAct, an approvals port
 * Spec:    docs/threads/wallet.mdx
 * Status:  to build, with the first chain thread
 */
export {};
