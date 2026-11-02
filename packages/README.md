# Packages

The target structure, written out before any code moves. Every file says what it will hold, what
it owns, what it offers, what it asks of others, where it comes from today, its spec and its
status. A file that only says `export {}` is the plan, not the code. The reasoning:

- `context/architecture/structure-study.md`: where each part lives, from the code up
- `context/architecture/design-review.md`: how it behaves: live data, state and sync, time, Effect, names

The grouping follows the old repo's taste: a few folders by area, each holding several
well-named files, and never a folder for a single file.

```
packages/
  kernel/src/       money · ids · hash · machine · clock · refusal · once · single-flight
  sandbox/src/      contract/ (manifest, capabilities, market, report, statement)
                    threads/  (discover, store, scan, trust, read, act, storage)
                    runtime/  (workerd, spawner, health, bindings, outbound)
                    keystore/ (secrets, wallet)
                    blocks · conformance · ports · migrations
  harness/src/      agent · model · memory · deadline · tools · evidence
  tradespace/src/   accounts · sectors · orbs · threads · provisioning · contract · migrations
                    trading/    (door, actions, missions, send, sweep, ledger, positions,
                                 reconciliation, valuation, portfolio, kill-switch, policy, thresholds)
                    strategy/   (templates, deployments, reflex, signals, studio, simulated-venue)
                    agents/     (scout, playbook, managers, chat, compliance)
                    activity/   (journal, subscriptions, outbox, approvals, notifications)
                    workflows/  (archive-orb, revoke-trust, start-from-chat, accept-adjustment)
host/src/           (after the move) wiring, api, gateway, panels, stream, schedule,
                    recovery, access, capabilities, backup, infrastructure
```

| Package | Why it is a package |
|---|---|
| `kernel` | everything needs it, and it depends on nothing |
| `sandbox` | thread authors consume its contract; workerd is its own build |
| `harness` | keeps Mastra out of the money code |
| `tradespace` | the domain; the app consumes its contract |
| `host` (at `host/`) | the process |

## The rules, enforced by a test

1. **One owner per fact.** Every table, journal entry type and stored machine has exactly one owner. Others ask it through its exports.
2. **Asks point one way.** Across packages: `kernel` ← `sandbox`, `harness` ← `tradespace` ← `host`. Inside `tradespace`: `workflows` → `strategy`, `agents` → `trading` → the tradespace's nouns → `activity`.
3. **A lower part tells a higher one by filing in the journal,** and the higher one hears it through a subscription from its stored cursor. Never by calling it.
4. **The door holds the only key.** Host hands sandbox's `act` capability to `trading/send` alone. Everyone else can only read.
5. **Imports go through `index.ts` only.**
6. **The money core is synchronous,** inside SQLite transactions. Everything async (sends, reads, schedules, agents, wiring) is the shell around it.
7. **Current state from history is a projection,** written in the same transaction as its entry. **Anything done after a commit goes through the outbox.**

Inside `trading`, the order follows a firm's separation of duties. What trades never keeps its own
books or lifts its own limits: that's the control Barings lacked in 1995. The door and the sweep
ask the kill switch; the kill switch and the ledger ask nothing above them.

## Gaps found by writing it out and walking every journey

Each is recorded as a `Gap:` line in the file that will own it.

| Gap | Owner |
|---|---|
| Four specs each need "you approve", and none shared one | `activity/approvals.ts` |
| A queued test is lost if the host dies before its job is added; orbs had a special step for the same problem | `activity/outbox.ts` |
| Managers poll, thresholds run on a timer, the app has no stream, halts are recomputed | `activity/subscriptions.ts` |
| Subscriptions reached the host, but nothing carried them to the app | `host/src/_target/stream.ts` |
| One 1-second timer read 300 bars per deployment and every orb's balance, every second | `host/src/_target/schedule.ts`, `strategy/reflex.ts`, `trading/reconciliation.ts` |
| Halts recomputed from all history at 18 call sites | `trading/kill-switch.ts`: a projection |
| Venues limit requests, and nothing knew a thread's limit | `sandbox/src/contract/capabilities.ts` |
| Journal shapes will change over years | `activity/journal.ts` |
| One token can do everything | `host/src/_target/access.ts` |
| "A command seen before" written 7 times | `kernel/src/once.ts` |
| Real money's record had no backup | `host/src/_target/backup.ts` |
| The journal is per sector; trusting a release or your price source belongs to no sector | `activity/journal.ts` |
| A backtest needs a whole tradespace on a scratch database | `tradespace/src/index.ts`: built by a factory |
| Allowed transfer destinations had no home | `trading/policy.ts` |
| Two orbs on one venue account would reconcile against each other's money | `orbs.ts` |
| The simulated venue could drift from the thread contract | `strategy/simulated-venue.ts` |
| Data threads read with no orb | `sandbox/src/threads/read.ts` |
| Nothing served thread panels | `host/src/_target/panels.ts` |
| Real money needs an export for taxes | `trading/portfolio.ts` |
| One migration list holds every schema | each package's `migrations.ts` |
| Three lookups answer "which thread does this on the orb?" | `threads.ts` |
| Two error types for one idea | `kernel/src/refusal.ts` |
| "Capabilities" means two things | `host/src/_target/capabilities.ts`: an open question for you |
