# Notes: docs-drift-audit

## Now

Audit done 2026-11-21 against `main` (`57ff7a7`). Report: `context/reports/docs-drift.md`.
16 drifts ranked (4 money-path-ish: reconciler's 3-minutes number, `gone` never sent,
data-plane's never-counted fill, policy's model-budget row), 10 waits-on-step groups,
no >40 overflow. Read-only; only the report and these notes written. Asked to report by
thread send, STOP. (Helper verdicts present in the turn count as helper usage, none blocked.)

## Facts found

- Money path (door/state-machine/kill-switch/reconciliation): code settled every rule. Drifts:
  reco "No statement for 3 minutes" is 15s (`host-old/src/composition/host.ts:312,351`
  = 3 × max(5s,1s)); statement-silence `no_statement` kill, daily `reconcile.day_closed`
  (`adjustments.ts:371`), and all state-machine boot steps verified.
- Composer: `packages/composer/src/cycle.rs:1010-1012` sends `gone: vec![]` with comment
  "none until it sends them, so the default holds" — overview rule 13's "(the host sends
  it, 6.8a)" is a drift: a missing stop is never replaced.
- Agent-channel "What the scout asks the door" is unbuilt: scout is read-only
  (`host-old/src/agents/scout.ts:28-31`), no host path takes scout→door asks (grep: no
  `arm_stop` call outside engine). No build-plan step names it.
- Notes drift systematically: several composer Notes still say "not built yet … Built in
  6.7e" / "until" for things 6.7e/6.7d/6.6a built (connections, cel, strategy-file,
  selectors, runtime×2, missions). Mastra has no `memory.db` ("Mastra is gone"
  `9b9804c`); schema.mdx's `scouts` row describes the `managers` table; codes.mdx
  `tree.too_deep` says 12, code says 16.
- The scout field is a live word everywhere as the prompt word in code (`By["kind"] =
  "scout"` in journal.ts) — the prompt words aren't stale; old-engine/automaton words I
  marked resolved elsewhere, no scope creep reported.
- `host-old/tests/permutations.test.ts` reads `permutations.mdx` and runs every cell —
  that page cannot drift without breaking `bun run test`.
- Who else is in this: Workers 1–4 + Master + subagents active (6.9 lane work); none with
  a docs-drift brief (checked `t3_thread_list` 2026-11-21).

## Tries

none — read-only audit; no tests run, no edits to `docs/`. Two initial hunches discarded
by code: (a) "daily close" — the type exists (`reconcile.day_closed`, found by following
the `closeDay` call in `host.ts:355`), so reconciliation rule 6 keeps its mention;
(b) `Mission_CLOSABLE = ["live"]` vs door rule 3's "close admitted in live/closing" —
different concepts (`CLOSABLE` is the state recorded when entering closing at
`door.ts:272`, admission is via `MISSION_HOLDING` at `engine.ts:206`), so rule 3 stands.

## Helper

Not called — no verdict was in doubt: every drift had a code anchor, and the two
judgement items (scout→door asks has no owning step; model budget belongs to the 9.x
agents screen) are plan/owner questions a helper reading the same files cannot settle.
Per handbook ("helper is a must when blocked"): I was blocked on nothing.

## Lessons

- Notes written into pages at landing time ("not built yet, built in 6.7e") become stale
  exactly when their own words say they landed — audit the Notes first, they're half the
  drift.
- The composer could be read by its spec-cases + Rust anchors; the "what code does"
  for most composer rules is a case file name, not a full Rust read. Honest scoping in
  the report beats over-claiming.
- A missing stop's trade-off (rule 13) is the only drift that is also a product gap:
  the fix is either a host send or a doc sentence — which is why it sits at #2, not in
  a batch finding.
