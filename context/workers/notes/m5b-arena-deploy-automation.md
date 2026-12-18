# Notes: `m5b-arena-deploy-automation` (Worker 4)

## Now
- **M1 done — STOP.** `deploy/propstream/modal_app.py` + `deploy/propstream/README.md` written. Not deployed (no `modal deploy`, no `cargo`). Nothing committed.

## Facts found
- `server/src/main.ts` reads exactly: FIBER_RPC_URL (required), FIBER_RPC_TOKEN, FIBER_CURRENCY, ARENA_DB, ARENA_PAIRS, ARENA_BUY_IN_CKB, COINGECKO_API_KEY, COINGECKO_PLAN, TAPE_POLL_MS, PORT. The card's guesses `HOST`, `DB_PATH` and round-timing vars don't exist: `Bun.serve` sets no hostname, so it binds all interfaces, and round timings are `DEFAULT_CONFIG`. I did not invent them.
- Patterns taken from `agentix-full/deploy/concordium-x402/modal_app.py`: `from_registry("oven/bun:1.4.3-debian", add_python="3.12")`, `add_local_dir(copy=True, ignore=…)`, `@modal.web_server` with `subprocess.Popen`, and `min_containers`. From `deploy/modal/build_fiber.py`: FIBER_REV 1705ddcb…, rust 1.95.0, and the rustup line.
- The fnn testnet config is the same fiber scripts as `threads/propstream/src/worker.ts` FIBER_TESTNET_CONFIG, plus `rpc.listening_addr: 127.0.0.1:8227` and services fiber/rpc/ckb.
- No Modal SDK is installed locally (`import modal` fails), so the check is `py_compile` only.

## Decisions and why
- Mode is chosen by the secret: FIBER_RPC_URL set means an external node. Unset means the co-located fnn, which needs the image built with `PROPSTREAM_FNN=build` (read at deploy time, like deploy/modal/app.py reads its env). The lean image has no Rust.
- The health check is fnn `node_info` returning `pubkey` (the verified m2b wire), over Python's urllib, so the image needs no curl. Waits are 60 s external, 540 s co-located; `startup_timeout` is 600.
- `max_containers=1` (one SQLite writer) and `min_containers=1`, cpu 0.25, memory 512.
- The volume is committed every 5 s in a daemon thread (Modal persists on commit).
- `from __future__ import annotations`: Modal imports the file in the deployer's local Python.

## Tries
- `python3 -m py_compile deploy/propstream/modal_app.py` → EXIT 0 (`/tmp/claude-501/w4-m5b-pycompile.log`); __pycache__ removed (0 left).
- Env cross-check (`/tmp/claude-501/w4-m5b-envcheck.log`): every main.ts var appears in the README table and modal_app.py. The only README vars not in main.ts are FNN_CKB_PRIVATE_KEY and FIBER_SECRET_KEY_PASSWORD, which are deliberate, node-only, and in their own table.

## Prove yourself wrong
1. **Is a variable named that the server never reads (or one missed)?** A scripted grep of `env.X` in main.ts against the README and modal_app.py found all 10 covered and no stray server vars.
2. **Would the Arena be unreachable inside the container?** `@modal.web_server` needs the port on all interfaces. main.ts's `Bun.serve` sets no hostname (grep), and Bun's default is 0.0.0.0. The port is forced to 4949 by `env["PORT"]`.
3. **Can Modal's volume semantics lose money state?** Yes. A crash between commits loses up to ~5 s of SQLite writes, including possibly a claim's `sent` row, so it could be paid twice. This is written up in the README "Risks" as a blocker before mainnet. Not solved here: the fix (durable-per-write storage or a commit per obligation write) is in server/, which is outside this card.

## Open (VERIFY on first mode-2 deploy)
- `cargo build --release --locked --bin fnn` at FIBER_REV, and the `fnn -c <config> -d <dir>` flags.
- The co-located node's key setup (`<dir>/ckb/key` and FIBER_SECRET_KEY_PASSWORD) follows fnn's documented layout from memory. It is not checked against the rev.
- 512 MiB may be tight for fnn plus Bun once channels exist.
