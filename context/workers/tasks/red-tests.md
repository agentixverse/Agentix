# Task card: red-tests, why the host tests fail on main

**Superseded 2026-11-22 before it was sent:** the owner chose to rewrite the suite first (Worker 7, `tasks/tests-rewrite.md`) and compare old and new through the Master, instead of investigating the old red files.
**Owner:** Worker 1 · **Where:** read-only in a fresh worktree of main (`/Users/kelvx/Dev/projects/hackathons/agentix-red`, set up by the manager). Edit only your report and your notes. · **Notes:** `context/workers/notes/red-tests.md` (main checkout) · **Output:** `context/reports/red-tests.md` · **Written by the manager, 2026-11-22.**

## What it is

10.1a's serial run counted 145 failing tests in 22 host files. The manager doubts some of these, because other workers ran host tests on the same machine at the time, and that load fails tests that pass on a quiet machine. The manager's own full run of main, one file at a time, is at `/tmp/claude-501/gate-main-1122.txt`. Start from its list of red files.

The question for each red file: **is it really red, and why?** Find; don't fix.

## Milestones

- [ ] **P1: real or load.** Re-run each red file alone, three times, each run logged. Before each run, write down what else is running (`ps aux | grep -c "bun test"`). Mark each file:
  - **red**: fails all three times, with the same tests;
  - **flaky**: fails sometimes;
  - **green**: passes all three times.

  Report the table, then carry on.
- [ ] **P2: why, for each red file.**
  - Take the first failing test: its name, the exact error, and the file:line where it starts.
  - Sort it into one of these:
    - (a) the product is wrong: the code breaks a docs rule (quote it);
    - (b) the test is out of date: the docs or a later step changed what's right (name the step and the commit);
    - (c) the environment: ports, temp folders, a missing build, a missing binary or key;
    - (d) the test itself is broken.
  - **When it turned red:** run the file at the merge commits on main since 2026-11-20 (`git log --merges --oneline`), newest to oldest, until it goes green. Use `git worktree add` at that commit, never `checkout` in a shared tree. Name the merge that turned it red.
  - Use your helper for any file whose cause you can't tell in two tries. It's a must when you're blocked: `target: { providerInstanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "medium" }] }`. Paste its result in full.
- [ ] **P3: the report.** `context/reports/red-tests.md`:
  - a table: file, P1 mark, the first failing test, the cause type (a/b/c/d), the merge that turned it red, and a one-line suggested fix with the step that should own it;
  - then the files grouped by cause, so the manager can split the fixes.

  **STOP.**

## Rules

- Run one test file at a time, with nothing else of yours running. Log every run.
- Don't edit code or tests. Every claim carries a file:line and a log path.
- Remove each worktree you made for bisecting when you're done with it (disk is tight).
