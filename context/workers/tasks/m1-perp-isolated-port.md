# Task Card: `m1-perp-isolated-port` (owner: Worker 4)

## Objective
Port the `perp::isolated` trading mode cleanly from `agentix-full` into `agentix/packages/modes/` so Propstream (and any perp thread) can trade native isolated perpetuals (long/short, leverage, `reduce_only`, `mark`, `funding`, `margin`) on any CoinGecko pair without hardcoded synthetic spot tokens.

## Reference (read-only)
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/host-old/src/modes/perp-isolated.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/host-old/src/modes/index.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/host-old/tests/unit/modes.test.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix/docs/reference/modes/perp-isolated/overview.mdx`
- `/Users/kelvx/Dev/projects/hackathons/agentix/docs/reference/modes/contracts/overview.mdx`
- `/Users/kelvx/Dev/projects/hackathons/agentix/packages/modes/src/index.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix/packages/modes/src/spot.ts`

## Allowed files (strictly disjoint from Worker 3 & existing dirty files)
- `packages/modes/src/perp-isolated.ts` (new)
- `packages/modes/src/index.ts` (register `perpIsolated` in `MODES`, remove `"perp::isolated"` from `SPECCED`)
- `packages/modes/tests/perp-isolated.test.ts` (new)
- `packages/modes/tests/spot.test.ts` (only if needed)
- Your notes at `context/workers/notes/m1-perp-isolated-port.md`
- **Do NOT edit** `app/`, `host/`, `deploy/`, `packages/harness/`, `package.json`, or `bun.lock`. If you find callers in `packages/tradespace/` or `packages/sandbox/` that hardcode `spot`-only assumptions or break when `perp::isolated` is registered, list every `file:line` in your notes and STOP to report them to the Manager rather than editing outside scope.

## Milestones

- [x] **M1: Orient & Caller Audit**
  - Read `agentix-full/host-old/src/modes/perp-isolated.ts` whole (194 lines) and compare against `packages/modes/src/index.ts` and `packages/modes/src/spot.ts` in `agentix`.
  - Grep every usage of `MODES`, `SPECCED`, `readTrade`, `modeProblem`, `modeOf`, and `"perp::isolated"` across `packages/` and `host/` in `agentix`. Record every caller and whether it already handles `perp::isolated` in `context/workers/notes/m1-perp-isolated-port.md`.

- [x] **M2: Red Tests + Port `perp::isolated` into `packages/modes/` (STOP)**
  - Write `packages/modes/tests/perp-isolated.test.ts` first (red test!) covering:
    1. `readTrade` accepts valid `perp::isolated` market/limit/stop_loss/take_profit orders on both `long` and `short` sides, with `leverage`, `reduce_only`, and `margin` rules.
    2. `openProblem` rejects `reduce_only: true` on open, rejects invalid side/leverage.
    3. `fit` enforces `lot_step`, `min_qty`, `tick_size`, `min_notional`, and `max_leverage`.
    4. `close` generates `reduce_only: true` on the opposite side (`long` → `short`, `short` → `long`).
    5. `heldAs`, `meets`, `atRisk`, `matches`, `orderRole`, and `modeProblem` (requires `instruments.kinds` to include `"perp"`).
    6. `SPECCED` no longer lists `"perp::isolated"`, while unbuilt modes (e.g. `"perp::cross"`) are still refused as specced-not-built.
  - Run `bun test packages/modes/` and confirm it fails before implementing.
  - Port `packages/modes/src/perp-isolated.ts` and register `perpIsolated` in `packages/modes/src/index.ts`.
  - Run (logged to `/tmp/claude-501/w4-*.log`):
    - `bun test packages/modes/`
    - `bun test packages/tradespace/`
    - `bun test packages/sandbox/`
    - `bun run --filter @agentix/modes check`
  - **Prove yourself wrong** (3 checks in notes), tick M1 & M2, and **STOP and report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
