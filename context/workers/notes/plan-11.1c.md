# plan-11.1c — Worker 4

Now: P1 done, ready to report STOP — `context/reports/11.1c.md` written (on main at `51a26c4`; `context/reports/11.1b.md` doesn't exist yet — Worker 5 is planning it — so 11.1b is cited by its build-plan step, said in the report). No code edited (only the report and these notes). No tests run (read-only brief).

Next: report P1 STOP to the manager.

Uncommitted: `context/reports/11.1c.md`, this note.
Open questions: none in the plan; Q1–Q13 are the decisions the manager picks at review. Most load-bearing: Q1 (S5/S10 registered never called) and Q6/Q10 (the mutation-proof test shape: `host/tests/sim-mutations.test.ts` as a permanent fixture holding mutant→seed for every rule, gates taken out per rule).

## Facts found

- Step text: `context/build-plan.md:2013-2049` (11.1c; large, :2017; Done-when :2046). Following step 11.2 (Effect decision) at :2053 depends on 11.1a-c's results — context only.
- The model to copy: `context/reports/6.9.md` (shape/depth/file:line-on-every-claim) — read first.
- 11.1a `context/reports/11.1a.md` (landed): Clock/Chance shape (§3 of its report), refusal walker Q1, worker-cannot-be-set expectation in spike 1.
- 11.1b not landed: `ls context/reports/11.1b.md` → No such file. Its step: `context/build-plan.md:1973-2011` (world/venue/scout/crash-boot named at :1984-1989; sim-rules 5-9).
- The S/L table: `docs/reference/laws/state-machine.mdx:511-528` (S5 withdrawn :517, S10 open :522, L1-L3 :526-528).
- The model's checker ports: `context/state-model/model.mjs:573-615` `check(s, cfg, fx)` (each S rule its own return: S1 :591-592, S13 :598-599, S6 :602, S2 :607, S3 :608-609, S8 :610, S12 :613, S4 :593-596, S5 :580); `INFLIGHT` at `:34`; `RULES` tear-out flags at `:24-32`.
- Simulator spec: `docs/project/state-machine-checks.mdx:21-39` (## The simulator, rules 1-13 at :25-37, run command at :39).
- Machine is the total order: the journal — `docs/reference/laws/state-machine.mdx:509` (the model's numbers "match these").
- Permutations' #properties-of-the-whole: `docs/reference/laws/permutations.mdx:146-148` (rows are tests in `host/tests/findings.test.ts` except two).
- 11.1b's faults rows: `docs/reference/laws/state-machine.mdx:536-551` (failures mapped to moves: reply lost, crash mid-send, hangs, stale market (S10!), scout late, rate limits, garbage).

## Decisions and why

Handbook, "When to stop: the ladder" (verbatim):

> **When to stop: the ladder.** Try once. Then, if it fails:
> - **Tries 1–2:** fall back to the simplest known-good version, or the documented fallback path.
> - **Try 3 fails:** stop. Name the pattern, hypotheses, tradeoffs, and one recommended choice. Summarize it as a STOP.
> - **Stop at once** and summarize: concepts aren't landing; auth/permission errors; conflicting instructions; repeated setup errors; rules with no documented fallback.
>
> Each milestone's result is read by its own instructions: its `## Done when` line. Mark milestones that are likely to stop a worker with STOP, so no worker jumps into a known blind run.

- Q1/Q2: S5 withdrawn + S10 open don't mean the checker pretends they hold — the functions exist and say so; the CLI footer names S10 as unguarded (fairness over tidy-green).
- Q3: the function-per-rule signature mirrors `check()`'s discrete returns (net: the port has a reading-for-lineing basis, not a rewrite).
- Q6/Q10: method item 2's proof becomes a permanent test (`host/tests/sim-mutations.test.ts`) — the model tear-out at `model.mjs:24-32` translated to the simulator's world flags.
- Q7: L1-L3 as quiet-period checks after the faults stop — and S rules keep running during the 30 minutes (Q13, no delayed blind window).
- Q8: day length is M1's STOP — the spike decides whether 2,000 fits in 10 minutes, and the step records it either way.

## Tries

- P1: read the Citadel-passing model — done, no code written, no test run (read-only per card).

## Helper

Not called — no helper needed (`context/state-model/model.mjs:573-615` carries the per-rule shape already; the model's own `check()` is the helper).

## Lessons

- Where a spec enumerates "one function per rule", a plan must name each function and its source of truth, or the implementer guesses — the 6.9-model habit applied here.
- "Neither the model's tear-out nor the S5/S10 statuses are optional details": an unguarded rule the checker never calls would look green while testing nothing (flagged as Q1/Q2).
- The machine revealed the pitfall: `MUST start from the last landed commit of the S/L table at state-machine.mdx:507`, since the move (10.1b) redistributes its hosts' file:lines.
