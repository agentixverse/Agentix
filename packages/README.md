# Packages

The layout. Each file starts with its write-up; until its code moves in from `host-old`, the write-up and
`export {}` are all it holds. A write-up names where the file comes from:

- **Today:** the running code that does it now, in `host-old/src`
- **Was:** the old host file it replaces, in `agentix-retarded/host/src`
- **Spec:** the docs section that specifies it

The grouping follows the old host's areas:

- `services/system/threads`, its `extensions/` and `interfaces/rpc` become `sandbox`
- `interfaces/neural` becomes `harness`
- `services/user/tradespace-service`, `services/strategy` and `services/trading` become `tradespace`
- `server.ts`, `infrastructure/` and `interfaces/api` become `host`

```
packages/
  spec/             schemas/ · cases/ · tests/      what the docs show and the code imports
  composer/         the Rust program that runs every strategy, built to WebAssembly (build plan phase 6)
  kernel/src/       money · ids · hash · rows · machine · machines · clock · refusal · once · single-flight · rooms
  modes/            mode registry · assets · trades (moves out of host-old/src/modes/, build plan 10.1c)
  sandbox/          bin/agx
    src/            threads/     manifest · capabilities · market · statement · report · paper/
                    registry/    discovery · store · scan · trust · conformance
                    spawner/     workers · workerd · health
                    bindings/    host · storage · bus · wallet · secrets · outbound
                    mcp/         client · read · act
                    blocks/      registry · run
                    ports
  harness/src/      agents/      scout · compliance · fitting · template · model
                    tools/       execution/ (close-mission, arm-stop) · research/ (read-thread)
                                 · compliance/ (propose-adjustment)
                    config · runner · context · tool-authorization · ports
  tradespace/src/   user/        accounts · sectors · orbs · threads · provisioning
                    strategy/    templates · deployments · reflex (+ reflex/cel_wasm, in Go) · studio · composer/
                    trading/     engine · door · books · actions · missions · positions · sweep · kill-switch
                                 · policy · reconciliation · portfolio
                    activity/    journal · stream · outbox · notifications
                    contract
host/src/           main · composition · readiness
                    workflows/       archive-orb · revoke-trust
                    api/             server · mcp · panels · stream · routes/ (sectors, orbs, threads, strategy, missions, portfolio)
                    infrastructure/  config · queue · schedule · lock · token
                                     database/ (connection · migrations/ index and one file per step)
```

`tradespace/src/strategy/reflex/cel_wasm` is the one folder in Go: cel-go is the only CEL with a type checker (build plan S1). It sits beside the reflex that runs it. `bun run build:cel` builds it into `dist/cel_wasm.wasm`, which isn't committed, and `bun run test:cel` tests it; and `load.ts` beside it is the only way TypeScript reaches it.

`host/` is the new host, written out like the packages. `host-old/` is the code that runs today; it empties as each part moves. Tests arrive with the code and mirror `src`, as the old host's `tests` mirrored its `src`.

## The rules

1. **One owner per fact.** Every table, journal entry type and stored machine has one owner. Others ask it through its exports.
2. **One database.** Every table lives in `agentix.db`, created by the steps in `host/src/infrastructure/database/migrations/`, one file each, run in order at boot. Tables reference across packages both ways, so they can't be split. The queue's `jobs.db` is a separate file, owned by its library. Agents keep no database of their own: a scout's memory is its mission's journal.
3. **Packages never import each other's code.** `kernel` sits under all of them. `sandbox`, `harness` and `tradespace` are siblings, and `host` wires them together: it answers the `ports.ts` that sandbox and harness declare, and hands tradespace the `act` capability. `modes` (build plan 10.1c) sits beside `kernel`: both `sandbox` (through `bin/agx`) and `tradespace` import it, so it imports nothing but `kernel` itself. This is the old plan's rule (`repository-structure.md` §7).
4. **The door holds the only key.** Host hands sandbox's `act` to `trading/door` alone. An agent's tools reach the door through `harness/ports.ts`.
5. **Imports go through `index.ts` only.**
6. **There is one tradespace.** A paper sector simulates a whole strategy on the wall clock. A studio test is a replay: a calculation that saves only its report.

`host-old/tests/rules.test.ts` checks rules 1, 3 and 5 on the code, wherever it sits. It reads each table's owner from the
write-ups' `Owns` lines, and allows a write only from that owner or from a host-old file its `Today` lines name, so the
allowance shrinks as each file moves.

## Not carried over

Each of these old host files has no place here, for the reason given.

- `services/trading/sentiment-service.ts`, `interfaces/neural/tools/trade-research/items/get-sentiment-tool.ts`, `interfaces/neural/tools/trade-research/items/global-search-tool.ts`: outside research (Exa); not in the docs
- `services/trading/backtest/backtest-executor.ts`, `services/trading/backtest/backtest_runner.py`, `services/trading/backtest/backtest_validator.py`, `services/trading/backtest/backtest_wrapper.py`, `services/strategy/probe_measure.py`, `infrastructure/python/python-env.ts`: the Python backtest; a studio test is a calculation in the host
- `services/system/email-service.ts`, `services/system/payment/payment-service.ts`, `services/system/payment/refund-service.ts`, `services/system/payment/subscription-service.ts`, `infrastructure/cron/user/daily-reports.ts`: empty
- `services/system/local-wallet.ts`: kept private keys in plain text; the wallet spec forbids it
- `services/system/threads/extensions/log-impl.ts`: never bundled
- `interfaces/neural/tools/trade-building/index.ts`, `interfaces/neural/tools/trade-building/items/lock-orb-selection.ts`: the scout's fitting of a deployment replaces choosing an orb
- `interfaces/neural/tools/trade-execution/items/execute-trade.ts`: only an order block asks the door to open a trade, never an agent's tool
- `interfaces/neural/tools/journal/index.ts`, `interfaces/neural/tools/journal/items/log-ai-thought-tool.ts`: the scout has no tool for writing to the journal; the harness writes every turn itself
- `models/JournalEntry.ts`, `models/Orb.ts`, `models/Sector.ts`, `models/Strategy.ts`, `models/Thread.ts`, `models/User.ts`: Kysely row types; `bun:sqlite` needs none
- `types/orb.ts`, `types/permissions.ts`, `types/strategy.ts`: unused
- `infrastructure/database/migrations/`: the old schema's history; the rewrite starts a new schema
- `scripts/seed-dev-fixtures.ts`: test fixtures live in `host-old/tests/fixtures`
