# Manager handover (2026-11-24)

For the next Manager session. Read this first, then `context/build-plan.md` ("Where we are" and 10.1d/10.1e), then the memory index.

## Your job

You are the Manager of the Agentix build:
- **Decide, or escalate to the Master** (thread `d26fe141-4dbe-4882-82ef-9004bda956f7`, "Master"). The owner gets only architecture-level questions.
- **Review and merge every worker's branch.** Workers never commit to main.
- **Keep the record:**
  - On each merge, cut the step from `context/build-plan.md`, add a brief entry to `context/build-history.md`, and update "Where we are".
  - Every owed item goes on the ledger, never "later".
- Don't run the owner's real-money work.

## The owner's standing rules

These are also in memory, `MEMORY.md`.

**Secrets**
- Never paste a secret in chat; ask for it with `request_secret`.
- Testnet keys are in `~/agx-testnet-keys.json` (mode 600). Never print them.

**Reviews and helpers**
- **Sol 6.2 is retired** (2026-11-24). There is no reviewer gate: the Manager reviews and merges.
- Don't swap Opus or Neon helpers into Sol's old role unless the owner asks.
- Never kill or cancel a helper or a run that has started.

**Old things**
- **Destroy all old things** (2026-11-24): the converter, templates-as-blocks, old rows, old JS blocks and legacy shims.
- Never port or map anything old.

**The UI**
- The old app UI is the base (9.1b), **except the strategy screens.** Those are deleted and rebuilt, visual first. A non-developer never sees JSON.
- Design by starting from what the user ideally wants and walking back. Treat the agent as a user that never clicks: it points with deep links.

**Testing**
- Docs (`docs/`) are the law: drift goes to the Master as a question, and docs change before code.
- e2e runs at a load under 8, one file at a time, through the shared **e2e lock** (below).
- Speed is judged by one end number only: the full suite against the old ~50 min. Never re-run old tests for timing.
- Every P fix is red first: a failing test, then the fix.
- Never weaken an assertion.

**Your own turns**
- Never end a turn waiting on a run.
- Evidence logs go in the worktree's `context/reports/`.
- Remove merged worktrees; Rust targets take 2–3.5 GB each, and the scripts are in `context/workers/bin`.

### The e2e lock (shared lane)

1. Before each e2e **file**: `mkdir /Users/kelvx/Dev/projects/hackathons/agentix/context/workers/.e2e-lock`. If that fails, wait 60 s and retry. Also check the load is under 8.
2. Write your name and the time into `.e2e-lock/owner`.
3. When that file is done, `rm -rf` the lock.

One file per lock. If the owner file is more than 20 min old, the worker tells the Manager rather than breaking it. A full-suite run needs the Manager to clear the lane first.

## State of main

**HEAD: `63266a04`**
- tsc: 0
- host-old unit: 570/0
- packages/spec: 1839/0
- Rust composer: 180/0
- Every e2e red is fixed except the two known speed reds below: test-errors `c45f71d`, e2e-reds `dd84e2a`.

**Merged today:**
- test-errors
- e2e-reds
- docs D5/D6 (`a817273`)
- spec-green (`f6bd6f5`)
- the 10.1e docs (`448a016`)
- the proves tags (`ad31313`)
- the rule candidates (`cf6a6949`): reconciliation 9, door 30, mode-spec 4–5, trust 5
- the strategies.mdx "can't outlive what it reads" rule (`63266a04`)

**The one end number:** the full suite took 23.1 min (Worker 6's Milestone 0) against the old 50. That run was red only from load; the runner is now load-aware (F0). The final clean number comes from Worker 6's STOP run.

**Known reds** (P, ledgered in 10.1d D1, design ruled by the Master): parity's long-test host pause, and reflex's year test speed (~110 s against 100 s).

## Lanes in flight

| Worker | Model | Branch / worktree | What | State |
|---|---|---|---|---|
| **6** | Neon | `fix/10.1d` / `../agentix-10.1d` (at `23f5a691`) | 10.1d faults, one by one. Card: `context/workers/tasks/10.1d-faults.md` | F0–F10, F12 (restart half), F13 and F14 done, each committed with red and green logs. F11 is skipped (it dies with the converter). Next: F15, F16, then F17–F22 (the Master's D-rulings: D4 take-profit gap, D8 compare gap, D5 refusal order, D3 pure tools in replay, D2 `in_test` via `unsupplied`, D1 part 1 replay events in the worker). Then the STOP report and one final full run, for which you clear the lane |
| **4** | Opus | `feat/10.1e` / `../agentix-10.1e` (at `864f124b`) | 10.1e: old things gone. Inventory: `../agentix-10.1e/context/reports/10.1e/inventory.md`; port plan and provenance beside it | Steps 1 and 2 are committed (`c57fc448` port first, `7e1f753b` stopOldDeployments), plus the Master's revoke catch (`864f124b`). Next: its 8 edited e2e files through the lock, then step 3 (delete the converter) and steps 4–6. **Step 7 is the app screens:** the owner ruled to delete the old probe, strategy-blocks and compile-approval screens. Tell Worker 4 when it gets there |
| **5** | Opus | `feat/builder-mockup` / `../agentix-builder` (at `6e304c22`) | The strategy builder mockup. Spec: `context/design/strategy-builder.md`. Screenshots: `../agentix-builder/context/reports/builder-mockup/` | Done and shown to the owner. **Waiting on the owner's edits.** Two Manager fixes to apply with them: the review diff colours worse risk numbers green (they should be red or amber), and the insight card covers the flow in Build. Then it becomes the real build step, wired to the host, and replaces what 9.2e built |
| 7 | Neon | — | idle | — |
| 1–3 | Muse Ember | — | idle | — |

**Review notes to carry at merge:**
- **10.1d:** every money-path item has a review note in Worker 6's reports (F1–F9). Check that F0's 120 s wait cap can't launch e2e at high load. F13 also touched Rust: cargo 180/0 and spec 1839/0 were run.
- **10.1e:** port before delete. Check that every ported test's numbers are unchanged (provenance), and that the boot check has one test per state plus a restart.

## Waiting on the owner

- Their edits to the builder mockup. To run it: `cd ../agentix-builder/app && bun run dev`, then open `/observatory/strategies/mockup`; any `agentix.token` in sessionStorage works.
- 9.6a's live testnet run: their go, and `binance-testnet` worker.js's `onClock` backoff, which must land first. Then 9.6b, which needs the model env via `request_secret`.
- Their sign-offs on decisions P, Q/24 and R/22, to go into `docs/project/decisions.mdx`.

## Next steps, in order

1. Keep merging as the workers report:
   - 10.1d at STOP: run the final full suite, then merge.
   - 10.1e step by step.
   - The builder, after the owner's edits.
2. After 10.1e, 9.4e: the replay rests limit-type sells, with a declared-type check. Then 9.4f: an oco as an entry's stop, with rule 12 amended. The Master approved it without the studio conversion.
3. D1 part 2 (composer throughput) sits in 10.2.
4. The website host is down. Restart it only if the owner asks (2-hour background limit; token in `.data/api.token`, passed as `#token=`).

## Reference files

The owner's UI references are in `context/reports/ui-refs/` (copied from `~/Documents/Trading` via Finder; excluded in `.git/info/exclude`).
