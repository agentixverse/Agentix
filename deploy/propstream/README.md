# Propstream Arena: deploy

The Arena server (`server/`) runs rolling `perp::isolated` rounds in virtual USD and settles CKB buy-ins and
payouts over Fiber. `modal_app.py` runs it on Modal as one always-on container, either against your own `fnn` node or
with an `fnn` node in the same container.

## Run it locally

```sh
FIBER_RPC_URL=http://127.0.0.1:8227 bun deploy/propstream/server/src/main.ts
```

It listens on port 4949, which is the thread's default Arena (`threads/propstream`, `PROPSTREAM_ARENA_URL`).
The tests and the typecheck need no install:

```sh
bun test deploy/propstream/server/tests/
bun run --cwd deploy/propstream/server check
```

## Environment

These are exactly the variables `server/src/main.ts` reads.

| Variable | Default | What it is |
|---|---|---|
| `FIBER_RPC_URL` | required | The Arena's `fnn` JSON-RPC endpoint. On Modal, unset means "run the co-located node". |
| `FIBER_RPC_TOKEN` | none | A bearer token, if the node asks for one. |
| `FIBER_CURRENCY` | `Fibt` | The invoice network: `Fibb` mainnet, `Fibt` testnet, `Fibd` dev. |
| `ARENA_DB` | `arena.sqlite` (Modal: `/var/lib/propstream/arena.db`) | The SQLite ledger. |
| `ARENA_PAIRS` | `solana,bitcoin,ethereum` | CoinGecko ids, comma-separated. |
| `ARENA_BUY_IN_CKB` | `100` | The buy-in per player, in CKB. |
| `COINGECKO_API_KEY` | none | Optional. Without it the public API's rate limits apply. |
| `COINGECKO_PLAN` | `demo` | `demo` or `pro`, which decides which key header is sent. |
| `TAPE_POLL_MS` | `10000` | How often prices are polled. |
| `PORT` | `4949` | Set by `modal_app.py`. |

Round timings, fees and leverage are the code's defaults (`server/src/types.ts` `DEFAULT_CONFIG`). No variable sets them.

Only the co-located node (`modal_app.py`) reads these. The server never does:

| Variable | What it is |
|---|---|
| `FNN_CKB_PRIVATE_KEY` | The node's CKB key, hex. It is written once to `/var/lib/propstream/fnn/ckb/key` (mode 600). |
| `FIBER_SECRET_KEY_PASSWORD` | The password `fnn` encrypts its key store with. |

## Deploy on Modal (2 steps)

**1. Create the secret**, once. Pick one of the two modes.

Mode 1, an existing node:

```sh
uvx modal secret create propstream-arena-secret \
  FIBER_RPC_URL=https://your-fnn-node:8227 FIBER_RPC_TOKEN=... \
  ARENA_BUY_IN_CKB=100 COINGECKO_API_KEY=...
```

Mode 2, a node in the container:

```sh
uvx modal secret create propstream-arena-secret \
  FNN_CKB_PRIVATE_KEY=0x... FIBER_SECRET_KEY_PASSWORD=... \
  ARENA_BUY_IN_CKB=100 COINGECKO_API_KEY=...
```

**2. Deploy.**

```sh
# mode 1 (external node)
uvx modal deploy deploy/propstream/modal_app.py

# mode 2 (co-located node: builds fnn at FIBER_REV into the image, once)
PROPSTREAM_FNN=build uvx modal deploy deploy/propstream/modal_app.py
```

Modal prints the URL. Point the thread at it with `PROPSTREAM_ARENA_URL=<that url>`. The container waits for the
node to answer `node_info` before it serves. In mode 2 that can take several minutes on a fresh store, so
`startup_timeout` is 600 s.

## Cost

There is one container: `min_containers=1`, `max_containers=1`, 0.25 vCPU and 512 MiB, always on. That fits inside
Modal's $30/month free credit. Mode 2's image build (compiling `fnn`) is a one-time build charge. A co-located `fnn`
may need more than 512 MiB once it holds channels, so watch the container's memory.

## Risks to know

- **The volume is committed every 5 s, not on every write.** Modal persists a volume when it is committed. If the
  container dies between commits, the last few seconds of SQLite writes are lost. The worst case is a claim whose
  payment went out but whose `sent` row was lost: it would read claimable again and could be paid twice.
  Before mainnet money, move the ledger to storage that is durable per write, or commit after every obligation write.
- **There is one writer.** `max_containers=1` keeps two Arenas off one SQLite file. Don't raise it.
- **Unverified fnn details.** The co-located node's build command (`cargo build --release --locked --bin fnn`) and its
  flags (`fnn -c <config> -d <dir>`) at `FIBER_REV` are not verified yet. They are marked `VERIFY` in `modal_app.py`.
  Check them on the first mode-2 deploy.
- In mode 2 the node's RPC listens on loopback only (`127.0.0.1:8227`), and only the Arena's port 4949 is exposed.
