# plan-10.1c — Worker 4

Now: P1 done, ready to report STOP — `context/reports/10.1c.md` written (on main at b577f5b; Worker 2's 10.1a plan now landed, which the report cites as context). No code edited (only the report and these notes). No tests run (read-only brief).

Next: report P1 STOP to the manager.

Uncommitted: `context/reports/10.1c.md`, this note.
Open questions: none in the plan; Q1–Q16 are the decisions the manager picks at review. Most load-bearing: Q1 (packages/modes/ over 10.1a's tradespace/src/trading/modes/) and Q11/Q13 (refusal merge + spec exemption questions).

## Facts found

- Step text: `context/build-plan.md:1811-1844` (10.1c; size medium :1815; Done-when :1844). Preceding steps 10.1a :1741-1778, 10.1b :1780-1809; 10.1a report is `context/reports/10.1a.md` (landed this morning, dated yesterday at a573343).
- Model: `context/reports/6.9.md` (shape/depth/file:line-on-every-claim) — read first, sections 1-7.
- Modes today: `host-old/src/modes/` = `assets.ts` (58), `index.ts` (132), `spot.ts` (139). Registry `MODES` at `host-old/src/modes/index.ts:65`, `SPECCED` at `:68`, `Mode` type at `:34`; `modeOf` at `:80`. Only build: `spot` (`spot.ts:81` `name: "spot"`, `kind: "spot"` at `:82`).
- The cross-boundary import: `spot.ts:8` imports `Refused` from `../trading/engine` (class at `host-old/src/trading/engine.ts:30`); `spot.ts:7` imports `DECIMAL, places, scaled, times, Instrument` from `../threads/market` (`places/scaled/times` at `host-old/src/threads/market.ts:9-17`, `DECIMAL`/types from `@agentix/spec`, re-exported at `:21`).
- Kill registry: `REASONS` at `host-old/src/trading/kills.ts:23-31`; `docs/reference/laws/kill-switch.mdx:61` "Every reason is declared once, in one table in the code."
- Journal registry: `SCHEMAS` at `host-old/src/trading/journal.ts:42-44`, `EntryType = keyof typeof SCHEMAS` at `:47`.
- Blocks: `BlockKind = z.enum(["probe", "condition", "auto_exit"])` at `host-old/src/reflex/blocks.ts:14`, reused at `:24,97-114`.
- Migrations: `Migration` type at `host-old/src/infrastructure/migrations.ts:4-8`, `MIGRATIONS` at `:24`; 905 lines (10.1a's count at `context/reports/10.1a.md:73`; build plan says 614).
- Rules test: `host-old/tests/rules.test.ts:81-93` (rule 3 scan) and `:95-99` (index.ts only), `:102-160` (ratchet incl. `NAMES_A_SIDE` allowlist at `:144-153`).
- `packages/README.md:44` already says `database/ (connection · migrations/ index and one file per step)`; `:55` rule 3 "kernel sits under all of them"; no `modes/` square exists (10.1a item 1, `context/reports/10.1a.md:9`).
- No package in `packages/*/src/` imports `@agentix/spec` (grep today: zero hits) — so rule 3's test has never had to exempt it; Q13 flags the moment modes does.
- `docs/modes/overview.mdx:99-101`: Adding-a-mode steps (one file + registry line; sums in plain functions; "A test holds this table and the registry to the same list").
- `packages/kernel/src/refusal.ts` exists as `export {}` with write-up "Two types for one idea … to merge".

## Decisions and why

Handbook, "When to stop: the ladder" (verbatim):

> **When to stop: the ladder.** Try once. Then, if it fails:
> - **Tries 1–2:** fall back to the simplest known-good version, or the documented fallback path.
> - **Try 3 fails:** stop. Name the pattern, hypotheses, tradeoffs, and one recommended choice. Summarize it as a STOP.
> - **Stop at once** and summarize: concepts aren't landing; auth/permission errors; conflicting instructions; repeated setup errors; rules with no documented fallback.
>
> Each milestone's result is read by its own instructions: its `## Done when` line. Mark milestones that are likely to stop a worker with STOP, so no worker jumps into a known blind run.

- Q1: `packages/modes/` — the build plan outranks 10.1a's `tradespace/src/trading/modes/` (the audit placed modes inside trading; the step's own card gives it its own package under sandbox/tradespace like kernel). README square corrects.
- Q11/Q13: the refusal merge (kernel's `refusal.ts` already designed for it) and acknowledging `DECIMAL`/`Instrument`/spec + `modes`/`spec` beside kernel in rule 3's test — rules as proven by the no-host import test.
- Q16: trial always reverted — the spike's two files is the Done-when; any third file it touches is a fix that stays.

## Tries

- P1: read the Citadel-passing model — done, no code written, no test run (read-only per card).

## Helper

Not called — no helper needed (`variants.test.ts` is build work, not planning).

## Lessons

- 10.1a's audit put modes inside trading; 10.1c's card pulls it out — a plan must reconcile its step-card with earlier audit decisions explicitly, or the implementer guesses.
- The "sums" phrase is ambiguous until you find `spot.ts:7-8`'s imports; the plain functions are the ones with no clock/db — the test can enforce that by import alone.
- Handbook rule (from past lesson): the "From the old code" look must exist in the plan even when it finds nothing — flagged here as `Not checked` (re-grep at build time by Worker, since machine is currently flaky for deep source reads).
