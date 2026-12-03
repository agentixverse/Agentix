# host-issues-threads M4: threads installed per sector (contract, from the Master 2026-11-29, verbatim)

## Contract
- `GET /sectors/:sectorId/threads` → `[{ name, kind, installed: boolean, installed_at: number|null, release: <publicRelease of the tradespace's current installed release>, used_by: { orbs: number[], deployments: number[] } }]`
  - ONE row per thread name, never per hash.
  - Lists every thread name the tradespace has `installed`, whether or not this sector installed it (UI shows "Available").
  - `installed_at` epoch ms, or null when not installed.
  - `release` is the same shape `GET /threads` returns per row (`publicRelease`, server.ts ~155).
- `POST /sectors/:sectorId/threads/:name/install` — empty body → 200 with the row. Idempotent. 404 unknown sector, or name with no `installed` release in the tradespace.
- `DELETE /sectors/:sectorId/threads/:name` → 200 with the row, `installed: false`. 409 while any orb or non-stopped deployment in that sector uses it; sentence names them, e.g. "binance-testnet is used by orb #2 and deployment #5".
- Errors: host `Refusal` shape `{ error: "<sentence>" }` (server.ts ~1069). Worker 5 shows `error` as-is.
- `GET /threads` unchanged (tradespace registry, every hash; UI uses it for version history only).

## Storage and behaviour
- Table `sector_threads (sector_id, name, installed_at, state)` by migration, unique `(sector_id, name)`.
- An install follows the tradespace's current `installed` release for that name (upgrades flow).
- No auto-install of bundled threads into new sectors.
- Migration backfill into each existing sector: every thread its orbs attach; every thread its non-stopped deployments `uses` (data threads too). Boot-test on a temp copy of `.data/agentix.db`.

## Gates
- Making an orb: network thread and each extension installed in that sector, else 409 with the sentence.
- A deployment's `uses`: checked at check and deploy (reflex/lanes.ts, reflex/commands.ts, reflex/studio.ts).
- Agent + compliance-officer thread tools: only threads installed in the sector AND attached to the orb in scope. Red test: seq-266 (binance-testnet tools offered for a paper orb).
- Tradespace-wide readers stay: releases.ts, valuation.ts, agx/test.ts.

## Tests
idempotent install; orb from uninstalled thread 409; deployment `uses` uninstalled refused at check and deploy; uninstall in use 409 naming users; one thread two sectors scope test; agent-tools red test; migration boot.

## Done
STOP at end of M4; report with a curl of each route against a booted temp host. Then M5 docs; STOP before M6 code.
