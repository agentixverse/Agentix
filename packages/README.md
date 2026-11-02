# Packages

The target structure, written out before any code moves. Every file says what it will hold, what
it owns, what it offers, what it asks of others, where it comes from today, its spec, and its
status. Files that only say `export {}` are the plan, not the code. The reasoning is in
`context/architecture/structure-study.md`.

| Package | Holds | Why it is a package |
|---|---|---|
| `kernel` | money, ids, machines, the clock, one refusal, single flight | everything needs it, and it depends on nothing |
| `sandbox` | admitting and running other people's code: releases, workerd, reads, the act capability, blocks, secrets, the wallet, `agx test` | thread authors consume its spec; workerd is its own build |
| `harness` | how an agent is employed: model, memory, deadlines, tools, evidence | keeps Mastra out of the money code |
| `tradespace` | the business: the register and the three offices, filing to one journal | the domain; the app consumes its commands |
| `host` (at `host/`) | the process: wiring, API, gateway, panels, stream, beat, recovery, database, queue | the process |

## The rules, enforced by a test

1. **One owner per fact.** Every table, journal entry type and stored machine has exactly one owner. Others ask it through its exports.
2. **Asks point one way.** Across packages: `kernel` ← `sandbox`, `harness` ← `tradespace` ← `host`. Inside `tradespace`: `workflows` → `front` → `middle` → `back` → `register` → `activity`.
3. **A lower part tells a higher one by filing in the journal,** never by calling it. That's how reconciliation's breaks reach the kill switch.
4. **The door holds the only key.** Host hands sandbox's `act` capability to `middle/execution` alone. Everyone else can only read.
5. **Imports go through `index.ts` only.** No reaching inside another package.

## The front, middle and back offices

A trading firm's separation of duties: the front office never keeps its own books or lifts its own
limits. That's the control Barings lacked in 1995.

| Office | In `tradespace/src/` | Does |
|---|---|---|
| front | `front/strategies`, `front/agents` | makes trades: strategies, the reflex, backtests, the scout, managers |
| middle | `middle/execution`, `middle/kills`, `middle/surveillance`, `middle/compliance` | controls risk: the door, missions, the kill switch, checks before and after trades, the compliance officer |
| back | `back/books`, `back/positions`, `back/reconciliation`, `back/valuation`, `back/portfolio` | keeps the books |
| register | `register/*` | the accounts: you, sectors, orbs, attached threads, policy |
| activity | `activity/*` | the journal, approvals, notices |

## Gaps found by writing it out

Each is recorded as a `Gap:` line in the file that will own it.

| Gap | Owner |
|---|---|
| Four specs each need "you approve" (adjustments, signatures, deployments, the playbook), and none shared one | `activity/approvals.ts`: one maker-checker feature |
| Subscriptions reached the host, but nothing carried them on to the app | `host/src/_target/stream.ts` |
| Real money's record had no backup | `host/src/_target/backup.ts` |
| The journal is per sector; trusting a release or your price source belongs to no sector | `activity/journal.ts` |
| A backtest needs a whole tradespace on a scratch database | `tradespace/src/index.ts`: built by a factory, no module-level state |
| Allowed transfer destinations had no home | `register/policy.ts` |
| Two orbs on one venue account would reconcile against each other's money | `register/orbs.ts` |
| The simulated venue could drift from the thread spec | `front/strategies/sim-venue.ts`: runs the conformance cases |
| Data threads read with no orb | `sandbox/src/reads/router.ts` |
| Nothing served thread panels or carried their bridge | `host/src/_target/panels.ts` |
| Real money needs an export for taxes | `back/portfolio.ts` |
| `blocked` and `refused` are one idea filed by two offices | `middle/execution/door.ts`: one entry |
| One 308-line migration list holds every package's schema | each package's own `migrations.ts` |
| Three lookups answer "which thread does this on the orb?" | `register/threads.ts`: `threadFor(orb, capability)` |
| Two error types for one idea | `kernel/src/refusal.ts` |
| "Capabilities" means two things | `host/src/_target/parts.ts` |
