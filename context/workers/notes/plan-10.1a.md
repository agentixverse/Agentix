# Notes: plan-10.1a   (owner: Worker 2)

## Now
Milestone: P1 DONE — context/reports/10.1a.md written (STOP). No code, no tests (read-only). Uncommitted: report + notes only. Next: manager review / task cards. Deliverables: full 82-file table (notes, batches 1-3, with line counts + destinations (packages/README.md)); §2 Q1-Q7 (composer adapters → tradespace/strategy/composer, paper kit → sandbox/threads/paper/, modes/ → tradespace/trading/modes/, machines registry → kernel/src/machines, spike tooling jscpd+knip / madge, stale tree lines + bus.ts-dead suspicion, starting numbers); §6 seven audit milestones (no migration/money-path).

## Facts found
### Destination table (10.1a plan) — every file in host-old/src, written in batches

Legend: destination is packages/README.md's tree; * = README tree needs a new square for this file (the write-up lines follow the README's Owns rules). Line counts re-grepped 2026-11-21.

| host-old/src file | lines | destination | note |
|---|---|---|---|
| .DS_Store | 8 | DELETE | macOS artifact; rule: tree holds source only |
| agents/compliance.ts | 151 | harness/src/agents/compliance | tree: agents/ (scout · compliance) |
| agents/model.ts | 18 | harness/src/agents/model | tree has no model square → README tree wants agents/ grown |
| agents/reads.ts | 199 | harness/src/tools/research/ (read-thread) | reads for the agent; tree's research/(read-thread) |
| agents/runner.ts | 12 | harness/src/runner | tree names runner |
| agents/scout.ts | 286 | harness/src/agents/scout | tree: agents/ |
| agx/cli.ts | 54 | sandbox/bin/agx (cli) | tree: bin/agx |
| agx/test.ts | 452 | sandbox/bin/agx (test) | tree: bin/agx; files named conformance run |
| api/server.ts | 599 | host/src/api/server | tree: api/ (server · mcp · panels · stream · routes/) |
| composition/host.ts | 481 | host/src/composition | tree: host/composition |
| composition/readiness.ts | 19 | host/src/composition/readiness | tree: host/composition |
| composition/shutdown.ts | 34 | host/src/composition/shutdown | tree: host/composition |
| fill.d.ts | 23 | DELETE (into sandbox/threads/paper kit's .d.ts if needed) | declares fill.js+binance.js JS for TS; if needed, lives with the kit below |
| infrastructure/bus.ts | 121 | sandbox/bindings/bus | tree: bindings/ (host · storage · bus · wallet · secrets · outbound) |
| infrastructure/clock.ts | 62 | kernel/src/clock | tree: clock |
| infrastructure/config.ts | 49 | host/src/infrastructure/config | tree: config |
| infrastructure/database.ts | 76 | host/src/infrastructure/database/connection | tree: database/ (connection · migrations/ …) |
| infrastructure/declared.ts | 136 | sandbox/registry | declares threads vs manifests (installedThreads/onPaper/MONEY_TOOLS); tree: registry/ (discovery · store · scan · trust · conformance) |
| infrastructure/gate.ts | 40 | sandbox/bindings/outbound | the rate-limit gate for host→thread calls; tree: bindings/(outbound); README tree's list for outbound needs this |
| infrastructure/lock.ts | 30 | host/src/infrastructure/lock | tree: lock |
| infrastructure/migrations.ts | 905 | host/src/infrastructure/database/migrations/ (index + one file per step) | tree: migrations/ |
| infrastructure/queue.ts | 71 | host/src/infrastructure/queue | tree: queue |
| infrastructure/rooms.ts | 242 | kernel/src/rooms * | pub/sub primitive; kernel's list needs this square |
| infrastructure/token.ts | 23 | host/src/infrastructure/token | tree: token |
| infrastructure/tools.ts | 139 | sandbox/bindings/host | the host's tool-call router; tree's bindings/(host…) |
| lifecycle/machines.ts | 152 | kernel/src/machines * | every stored machine's one owner (state-machine.mdx rule 1); kernel needs the square |
| main.ts | 17 | host/src/main | tree: host/main |
| modes/assets.ts | 58 | tradespace/src/trading/modes/ | tree's trading/ list needs this square |
| modes/index.ts | 132 | tradespace/src/trading/modes/ | same square |
| modes/spot.ts | 139 | tradespace/src/trading/modes/ | same square |
## Destination table (batch 2 — composer, reflex, sandbox)

| host-old/src file | lines | destination | note |
|---|---|---|---|
| composer/convert.ts | 522 | tradespace/src/strategy/composer | strategy runtime side (the composer program's host adapter); the Rust program is packages/composer |
| composer/door-bridge.ts | 219 | tradespace/src/strategy/composer | composer↔door call bridge |
| composer/manager.ts | 157 | tradespace/src/strategy/composer | composer instance manager for deployments |
| composer/runtime.ts | 360 | tradespace/src/strategy/composer | composer runtime driver |
| composer/schedule.ts | 105 | tradespace/src/strategy/composer | deployment schedules (trigger → program) |
| composer/store.ts | 32 | tradespace/src/strategy/composer | composer instance store outbox |
| composer/surface.ts | 45 | tradespace/src/strategy/composer | wasm surface ABI |
| composer/wasm.ts | 54 | tradespace/src/strategy/composer | wasm orchestration (instantiation) |
| reflex/adjustments.ts | 381 | tradespace/src/trading/reconciliation | the officer's issues (issues.opened/proposed/posted/rejected, issue.said) |
| reflex/backtest-impl.ts | 447 | tradespace/src/strategy/studio | the studio test engine with fills |
| reflex/bars.ts | 71 | tradespace/src/strategy/reflex | bars reading for the reflex |
| reflex/blocks.ts | 165 | sandbox/blocks | block registry + tools (tree: blocks/ registry · run) |
| reflex/commands.ts | 285 | tradespace/src/strategy/reflex | the reflex's commands |
| reflex/needs.ts | 131 | tradespace/src/strategy/reflex | what stays needed for the reflex |
| reflex/reconcile.ts | 316 | tradespace/src/trading/reconciliation | the reconciliation cycle + every raise |
| reflex/reflex.ts | 102 | tradespace/src/strategy/reflex | the reflex over stock inputs |
| reflex/step.ts | 130 | tradespace/src/strategy/reflex | the reflex step |
| reflex/studio.ts | 336 | tradespace/src/strategy/studio | studio editing + storage |
| reflex/winding.ts | 39 | tradespace/src/strategy/reflex | winding-down reflex |
| sandbox/bindings.ts | 120 | sandbox/bindings/host | BindingName map (tools:trading:bind) |
| sandbox/caller.ts | 13 | tradespace/src/user/provisioning | realThreads(): connect an orb through sandboxes (created→connected) |
| sandbox/capped.ts | 57 | sandbox/bindings/storage | storage write cap (decision 43) |
| sandbox/composer-spawn.ts | 188 | sandbox/spawner/workerd | spawns workerd for the composer process |
| sandbox/composer-worker.ts | 140 | sandbox/spawner/workerd | workerd worker host script |
| sandbox/config.ts | 89 | sandbox/spawner/workerd | per-sandbox workerd config (bindings/sockets) |
| sandbox/kit-host.ts | 20 | sandbox/blocks (kit host) | kit's host side |
| sandbox/kit.ts | 190 | sandbox/blocks | the kit evaluation (blocks' run side) |
| sandbox/sandboxes.ts | 771 | sandbox/spawner/workers | sandbox lifecycle for threads |
| sandbox/secrets.ts | 108 | sandbox/bindings/secrets | keychainSecret |
## Destination table (batch 3 — threads, tradespace, trading)

| host-old/src file | lines | destination | note |
|---|---|---|---|
| threads/kit/build.ts | 18 | sandbox/threads/paper/ (!* destination gap) | builds the paper-venue kit; README tree's threads/ list needs this square |
| threads/kit/fill.js | 121 | sandbox/threads/paper/ (!*) | the paper venue's pure fill helpers (used by engine + venue fills) |
| threads/kit/paper-core.js | 411 | sandbox/threads/paper/ (!*) | the paper venue's core (fill/blob/tasking) |
| threads/kit/paper-kit.js | 112 | sandbox/threads/paper/ (!*) | paper kit glue |
| threads/manifest.ts | 199 | sandbox/threads/manifest | tree: threads/ (manifest · capabilities · market · statement · report) |
| threads/market.ts | 36 | sandbox/threads/market | tree: market |
| threads/paper.ts | 33 | sandbox/threads/paper (marker) (!*) | tradesOnPaper/cantShow for paper orbs |
| threads/releases.ts | 291 | sandbox/registry (store · scan · trust) | tree: registry/ (discovery · store · scan · trust · conformance) |
| threads/scan.ts | 43 | sandbox/registry/scan | tree: registry/scan |
| tradespace/connect.ts | 43 | tradespace/src/user/provisioning | the orb connection maker |
| tradespace/errors.ts | 11 | tradespace/src/user (Refusal target) | Refused error class |
| tradespace/orbs.ts | 240 | tradespace/src/user/orbs | tree: user/ (accounts · sectors · orbs · threads · provisioning) |
| tradespace/sectors.ts | 69 | tradespace/src/user/sectors | tree: user/ |
| trading/books.ts | 83 | tradespace/src/trading/books | tree: trading/ (engine · door · books · actions · missions · positions · sweep · kill-switch · policy · reconciliation · portfolio) |
| trading/door.ts | 373 | tradespace/src/trading/door | the only caller of money tools (rule 4) |
| trading/engine.ts | 298 | tradespace/src/trading/engine | decide→Book machine |
| trading/instruments.ts | 81 | tradespace/src/trading/policy (caps) | the caps/thresholds measurement |
| trading/journal.ts | 384 | tradespace/src/activity/journal | tree: activity/ (journal · stream · outbox · notifications) |
| trading/kills.ts | 160 | tradespace/src/trading/kill-switch | tree: trading/kill-switch |
| trading/positions.ts | 184 | tradespace/src/trading/positions | the mission/position maths (MissionRow, positionsOf, closableOf, askedOf, action states) |
| trading/revoking.ts | 71 | tradespace/src/trading/kill-switch (revoke half) | revoking-trust runner; the workflow name in host/workflows is revoke-trust |
| trading/trading.ts | 1052 | tradespace/src/trading (actions · missions engine side) | the main trading engine room: missions, action admission/filling, in-flight accounting; the square name to pick from actions/missions (see Q-table) |
| trading/valuation.ts | 118 | tradespace/src/trading/portfolio | money view builder |

## Decisions and why

## Tries

## Helper

## Lessons
