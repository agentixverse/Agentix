# Packages

The target structure, written out before any code moves. Every file says what it will hold, what
it owns, what it offers, what it asks of others, where it comes from today, its spec and its
status. A file that only says `export {}` is the plan, not the code. The reasoning:

- `context/architecture/structure-study.md`: where each part lives, from the code up
- `context/architecture/design-review.md`: how it behaves: live data, state and sync, time, Effect, names

| Package | Holds | Why it is a package |
|---|---|---|
| `kernel` | money, ids, machines, the clock, one refusal, `once`, single flight | everything needs it, and it depends on nothing |
| `sandbox` | admitting and running other people's code: releases, workerd, the contract, reading and acting on threads, blocks, secrets, the wallet, `agx test` | thread authors consume its contract; workerd is its own build |
| `harness` | how an agent is employed: model, memory, deadlines, tools, evidence | keeps Mastra out of the money code |
| `tradespace` | the business: sectors, orbs, threads, strategies, missions, execution, positions and the rest, filing to one journal | the domain; the app consumes its contract |
| `host` (at `host/`) | the process: wiring, API, gateway, panels, stream, schedule, recovery, access, database, queue | the process |

## The rules, enforced by a test

1. **One owner per fact.** Every table, journal entry type and stored machine has exactly one owner. Others ask it through its exports.
2. **Asks point one way.** Across packages: `kernel` ← `sandbox`, `harness` ← `tradespace` ← `host`. Inside `tradespace`, top to bottom, as in the table below.
3. **A lower part tells a higher one by filing in the journal,** and the higher one hears it through a subscription from its stored cursor. Never by calling it.
4. **The door holds the only key.** Host hands sandbox's `act` capability to `execution` alone. Everyone else can only read.
5. **Imports go through `index.ts` only.**
6. **The money core is synchronous,** inside SQLite transactions. Everything async (sends, reads, schedules, agents, wiring) is the shell around it.
7. **Current state from history is a projection,** written in the same transaction as its entry. **Anything done after a commit goes through the outbox.**

## Inside `tradespace`

The modules are the old plan's, by their original names. The order they may ask each other is a
trading firm's separation of duties: what makes trades (front office) never keeps its own books
or lifts its own limits (middle and back office). That's the control Barings lacked in 1995. The
office words describe the order; they are not folder names.

| Tier | Modules | Does |
|---|---|---|
| on top | `workflows` | the few commands that cross modules in one transaction |
| front office | `strategies`, `studio`, `agents` | makes trades: templates, deployments, the reflex, signals, studio tests, the scout, managers, the compliance officer |
| middle office | `missions`, `execution`, `kill-switch`, `policy` | the door, actions, sending, the sweep; the kill switch every sender asks; checks before and after trades |
| back office | `positions`, `portfolio` | the ledger, positions, reconciliation; valuation in USD and what you see |
| the accounts | `accounts`, `sectors`, `orbs`, `threads`, `provisioning` | you, sectors, orbs, the threads on them, connecting |
| the record | `activity`, `notifications` | the journal, subscriptions, the outbox, approvals; telling you |

## Gaps found by writing it out and walking every journey

Each is recorded as a `Gap:` line in the file that will own it.

| Gap | Owner |
|---|---|
| Four specs each need "you approve", and none shared one | `activity/approvals.ts` |
| A queued test is lost if the host dies before its job is added; orbs had a special step for the same problem | `activity/outbox.ts` |
| Managers poll, surveillance runs on a timer, the app has no stream, kills are recomputed | `activity/subscriptions.ts` |
| Subscriptions reached the host, but nothing carried them to the app | `host/src/_target/stream.ts` |
| One 1-second beat read 300 bars per deployment and every orb's balance, every second | `host/src/_target/schedule.ts`, `strategies/reflex.ts`, `positions/reconciliation.ts` |
| Halts recomputed from all history at 18 call sites | `kill-switch/kill-switch.ts`: a projection |
| Venues limit requests, and nothing knew a thread's limit | `sandbox/src/contract/capabilities.ts` |
| Journal shapes will change over years | `activity/journal.ts` |
| One token can do everything | `host/src/_target/access.ts` |
| "A command seen before" written 7 times | `kernel/src/once.ts` |
| Real money's record had no backup | `host/src/_target/backup.ts` |
| The journal is per sector; trusting a release or your price source belongs to no sector | `activity/journal.ts` |
| A backtest needs a whole tradespace on a scratch database | `tradespace/src/index.ts`: built by a factory |
| Allowed transfer destinations had no home | `policy/policy.ts` |
| Two orbs on one venue account would reconcile against each other's money | `orbs/orbs.ts` |
| The simulated venue could drift from the thread contract | `studio/simulated-venue.ts` |
| Data threads read with no orb | `sandbox/src/threads/read.ts` |
| Nothing served thread panels | `host/src/_target/panels.ts` |
| Real money needs an export for taxes | `portfolio/portfolio.ts` |
| One migration list holds every schema | each package's `migrations.ts` |
| Three lookups answer "which thread does this on the orb?" | `threads/threads.ts` |
| Two error types for one idea | `kernel/src/refusal.ts` |
| "Capabilities" means two things | `host/src/_target/capabilities.ts`: an open question for you |
