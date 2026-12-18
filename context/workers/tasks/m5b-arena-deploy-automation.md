# Task Card: `m5b-arena-deploy-automation` (owner: Worker 4)

## Objective
Create the Modal deployment automation for the Propstream Arena server + `fnn` Fiber node at `deploy/propstream/modal_app.py` and `deploy/propstream/README.md`, following the exact pattern of `agentix-full/deploy/concordium-x402/modal_app.py` and `agentix/deploy/modal/app.py`.

## Reference (read-only)
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/deploy/concordium-x402/modal_app.py`
- `/Users/kelvx/Dev/projects/hackathons/agentix/deploy/modal/app.py`
- `/Users/kelvx/Dev/projects/hackathons/agentix/deploy/propstream/server/src/main.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix/deploy/modal/build_fiber.py` (pinned `FIBER_REV = "1705ddcb84e015b353c2271bcbe4bd5b988c4061"`)

## Allowed files (strictly disjoint from Worker 3)
- `deploy/propstream/modal_app.py` (new)
- `deploy/propstream/README.md` (new)
- Notes: `context/workers/notes/m5b-arena-deploy-automation.md`
- **Do NOT touch** `deploy/propstream/server/`, `deploy/propstream/fiber-workerd.patch`, `deploy/modal/`, `threads/`, `packages/`, `host/`, or `app/`.
- **Do NOT run `uvx modal deploy` or `cargo`** (Modal auth pending; disk ~3 GiB free).

## Milestones

- [x] **M1: Modal deploy script (`deploy/propstream/modal_app.py`) + README (STOP)**
  - Inspect `deploy/propstream/server/src/main.ts` to read every exact `process.env.*` variable it expects (`PORT`, `HOST`, `DB_PATH`, `FIBER_RPC_URL`, `FIBER_RPC_TOKEN`, `COINGECKO_API_KEY`, round timing/buy-in vars, etc.).
  - Write `deploy/propstream/modal_app.py`:
    - Uses `modal.Image.from_registry("oven/bun:1.4.3-debian", add_python="3.12")` + persistent `modal.Volume.from_name("propstream-arena-data", create_if_missing=True)` mounted at `/var/lib/propstream` (holds SQLite `arena.db` and optionally `fnn` store).
    - Supports two clean modes via secret/env (`propstream-arena-secret`):
      1. External `FIBER_RPC_URL` (connects to an existing `fnn` testnet node), OR
      2. Co-located `fnn` binary (downloaded from release / built in image) running on `127.0.0.1:8227` inside the same always-on `min_containers=1` container, backed by `/var/lib/propstream/fnn`, with clear startup health check before serving Arena HTTP on port `4949` via `@modal.web_server(4949)`.
    - Clearly documents cost (`min_containers=1`, `0.25 vCPU`, `512 MiB` RAM — covered under Modal's $30/mo credit) and the exact 2-step deploy commands in `deploy/propstream/README.md` (plus the local dev run command `bun deploy/propstream/server/src/main.ts`).
  - Verify `python3 -m py_compile deploy/propstream/modal_app.py` passes (EXIT 0, delete any generated `__pycache__`/`.pyc`) and cross-check every env var name against `deploy/propstream/server/src/main.ts`.
  - **Prove yourself wrong** (3 checks in notes), tick M1, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
