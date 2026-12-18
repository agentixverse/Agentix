# Propstream

A network thread whose venue is the **Propstream Arena**: rolling `perp::isolated` trading rounds in virtual USD,
where only the buy-in and the payout are real money, paid in CKB over [Fiber](https://github.com/nervosnetwork/fiber).

The thread runs its **own Fiber node** (`custody: "thread"`). Its seed is made once inside the thread and kept only in
`env.secrets`. The node's store is kept in `env.store`, as a snapshot plus deltas.

## What it does
- **Joins** a round's cool-off by paying the buy-in, only when the budget left (`PROPSTREAM_BUDGET_CKB`) and one
  ready channel both hold the buy-in plus a fee reserve. Otherwise it waits as `paused_insufficient_funds`.
- **Trades** `perp::isolated` orders on the Arena while its round is active. Outside one, an order is a report
  `{ state: "rejected", reason: "not_in_active_round" }`.
- **Claims** whatever the Arena owes, to a fresh invoice of its own node, whenever it wakes.
- **Says `venue_down`** when the Arena doesn't answer or its price tape is older than the Arena's own limit.

## Settings (`THREAD_ENV`)
| Key | Default | |
|---|---|---|
| `PROPSTREAM_ARENA_URL` | `http://127.0.0.1:4949` | The Arena's origin |
| `PROPSTREAM_BUDGET_CKB` | `0` | The most the thread may spend on buy-ins. `0` spends nothing |
| `PROPSTREAM_FEE_RESERVE_CKB` | `0.01` | Kept aside for Fiber fees on each join |

## Fiber
`logic/fiber_wasm.js` and `logic/fiber_wasm_bg.wasm` are built remotely by `deploy/modal/build_fiber.py`. Until
they exist, the wallet shows **Fiber not built yet** and the thread pays nothing.
