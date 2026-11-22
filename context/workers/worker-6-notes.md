# Notes: 9.4a (owner: Worker 6 — Tech Lead)

## Now
Milestone: 9.4a Master Round-1 fixes (F1–F5) COMPLETE and committed (`f11d9ca` on `fix/9.4a-master-r1` in `/Users/kelvx/Dev/projects/hackathons/agentix-94a-r1`) — STOP reported to Manager.
Next action: Wait for Manager merge / Master Round-2 verdict.
Uncommitted: none (`git status -s` clean).
Open questions:
- Note to Manager: `packages/composer/dist/composer.wasm` on `main` (and copied into `agentix-94a-r1`) is the pre-9.4a wasm build (does not yet contain `5172cde`'s `venue_gone` + `inst.fills` Rust changes); `bun run build:composer` on `main` will make `gone.test.ts` pass 2/2 there (per disk-space guidance, did not run a cold cargo build in `agentix-94a-r1`).

## Facts found
- `agentix-94a` is on `step/9.4a-spot-orders-stop-adopt` at `07acf01` (includes 9.4b and 9.4c).
- `context/reports/9.4a.md`: full Master-reviewed plan (Q1–Q7, Q9, Master findings A1–A4).
- `host-old/src/infrastructure/migrations.ts`: latest migration is `0040-tradespace-policy`, so our new migration for `actions.ask_stop` is `0041-action-ask-stop`.
- `packages/composer/src/block/order.rs:102-135`, `block/mod.rs:1197-1225`, `instance.rs:187`: composer's `settle_gone` is already implemented; only `packages/spec/schemas/composer.event.schema.json` and `cycle.rs:1028` (`gone: vec![]`) + `mailbox.rs` need wiring for `venue_gone`.
- `threads/binance-testnet/logic/worker.js:179-191`: currently only sends `MARKET` or `STOP_LOSS`; `agx.json:43-46` declares `["market", "stop_loss"]`.
- `host-old/src/trading/door.ts:238`: `requireDeclared(..., brackets: !!(trade.ticket.stop_loss || trade.ticket.take_profit))` stays (Master A1 / `order.6` / `spot/overview.7`).
- `host-old/src/trading/engine.ts:227`: partial-sell refusal while stop rests stays for non-move sells.
- `host-old/src/trading/trading.ts:322-390`: `SellOwed` / `owe` / `owing` / `sellAfterCancel` pattern exists for `actions.ask_sell`; we mirror it for `actions.ask_stop`.
- `host-old/src/trading/books.ts:60-70`: `fillLegs({ missionId, opens: true, qty, moved: [] })` balances `position:<missionId>` against `trading:<coin>` with no `asset:` leg (Master A2).
- Ember model id via `orchestrator_capabilities`: `providerInstanceId: "pi"`, `model: "meta/muse-ember-1.0"`, `options: [{ id: "thinking", value: "medium" }]`.

## Decisions and why
- Parallelize disjoint layers in Wave 1 using `isolation: "worktree"`: Wave 1A (`packages/spec` + `packages/composer`) and Wave 1B (`threads/binance-testnet` + `host-old/src/agx/test.ts`) touch completely disjoint files.
- Serialize `host-old/src/trading/` changes in Wave 2 & 3 (Stop move + `ask_stop` migration -> `gone` host wiring -> Take-profit & Foreign-position adoption) to avoid merge conflicts in `trading.ts`, `door.ts`, `engine.ts`, `server.ts`.

## Tries

## Helper

## Lessons
