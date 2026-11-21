# Notes: docs-drift-audit

## Now

Audit done 2026-11-21 against `main` (`57ff7a7`), accepted/committed as `6db1718`. Fix round committed as `ce5a7ac`. Master round: #2/#5/#6 applied, `docs:check` exit 0, reported; #1 is Worker 2's (60 s code+doc). In progress: none — awaiting manager's merge.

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

## Fix

Fix round (docs/drift worktree): manager accepted the audit (`6db1718`) and split it — Master as decisions: #1 15s-vs-3min, #2 `gone` notice never sent, #5 scout door asks, #6 threshold-kill scopes (left untouched). Worker 5 fixes, docs only: #3 data-plane, #4 policy model-budget row + Note, #7 schema `scouts`→`managers`, #8 `memory.db` row, #9 codes `tree.too_deep` 12→16, stale Notes #10–#16. Worktree `agentix-drift`, branch `docs/drift`, from `6db1718`.
Edits applied (docs only), verified `bun run docs:check` exit 0 (`/tmp/claude-501/w5-drift-docs.log`):
- #3 `data-plane.mdx:15` rule 4: "…still arrives as a journal entry: nothing is counted until the world matches."
- #4 `policy.mdx:18` model-budget row marked not built (9.x screens) + Note flags 9.x.
- #7 schema.mdx `scouts` → `managers`; #8 `memory.db` row deleted, kept as a sentence: "The scout's memory is the journal (6.7b). There is no `memory.db` file." (per 6.7b commit `9b9804c`); #9 codes.mdx `tree.too_deep` 12→16 levels (`MAX_DEPTH=16`, `check.rs:28`).
- #10–#16 stale Notes: connections/cel/strategy-file marked built in 6.7e (dropped "not built yet"/"Until then the composer still reads latest and range"), selectors "Settled, built" (scout select 6.7d, snapshot 6.6a), runtime Note keeps synthetic-events caveat with the `gone` exception, runtime rule 12 drops the "until 6.8c" parenthetical, missions Note (schedule built 6.8b, several trades since 6.8a).
- Untouched (Master decisions): reconciliation #1, composer/overview #2, agent-channel #5, kill-switch #6. Confirmed by git status: only the 11 intended files dirty.
One edit retry along the way (schema.mdx: a bad replace duplicated the jobs.db row) — fixed and confirmed by read; docs:check re-run after. Nothing committed.

## Master round (same day)
Manager committed the fix round (`ce5a7ac`). Master ruled: #1 (60 s) is Worker 2's (code+doc together); #2/#5/#6 back to Worker 5, docs only.
Applied: #2 `overview.mdx:32` rule 13 no longer says "(the host sends it, 6.8a)" — reads "The host doesn't send it yet; build plan 9.4a owns that."; `runtime.mdx:16` Note now ends "…which the host does not send yet; build plan 9.4a owns that." (three places agree: rule 13, this Note, and the earlier #14 clause).
#5 agent-channel: "What the scout asks the door" section deleted → "### No door call" + "Nothing. The scout acts only through its four block tools… It has no door call…" Rule 8 rewritten; cases last row ("the scout wants to close a trade") deleted. Also fixed `overview.mdx:40` rule 18 the same way ("The scout may close or reduce a trade…" — beyond the named list, same error family). `docs/` grep for others: only `docs/concepts/agents.mdx` lines 12, 23, 40, 96 remain (out of my audit scope; flagged to the manager, not edited).
#6 kill-switch.mdx registry: both threshold rows now "the sector the threshold sits on (and the tradespace, build plan 8.1b)".
`docs:check` exit 0 (`/tmp/claude-501/w5-drift-docs2.log`); only the 5 intended files dirty. Uncommitted.
