# Agentix Worker Handbook (Propstream Build)

Adapted from `/Users/kelvx/Dev/projects/hackathons/agentix-full/context/workers/handbook.md` for `/Users/kelvx/Dev/projects/hackathons/agentix`.

You are **Worker `<n>`** working in `/Users/kelvx/Dev/projects/hackathons/agentix`.
The **Manager** is in thread `fcafb40f-8959-4db3-88f4-dce0f45bd5d2`.

## Your three files
1. **Your task card:** `/Users/kelvx/Dev/projects/hackathons/agentix/context/workers/tasks/<task>.md` — scope, milestones, allowed files, traps. Tick a milestone checkbox only after it is verified. Change nothing else in the card.
2. **Your notes:** `/Users/kelvx/Dev/projects/hackathons/agentix/context/workers/notes/<task>.md` — your durable memory across compactions (`Now`, `Facts found`, `Decisions and why`, `Tries`, `Helper`, `Lessons`). Update after every milestone, every failed try, and before any long command.
3. **This handbook.**

## The loop (per milestone)
1. **Orient:** Read the referenced docs and reference files in `agentix-full` (read-only). Grep every caller and test of any function/type you change and list them in `Facts found`.
2. **Plan:** Write files to change, test to write, and done criteria under `Now`.
3. **Red test first:** Write the test, run it, and confirm it fails for the right reason.
4. **Implement:** Make the cleanest, smallest change where the decision belongs. No shortcuts, no stubs/fakes in `src`, no hand-waving.
5. **Prove yourself wrong:** List 3 concrete ways your change could be wrong (untested caller, edge state, narrow rule read), check each with a grep or test, and log what you found in your notes.
6. **Verify & log:** Run only your scoped tests/checks, one at a time, logging each run:
   `> /tmp/claude-501/w<n>-<name>.log 2>&1; echo EXIT $? >> /tmp/claude-501/w<n>-<name>.log`
   Never claim green without a log and exact pass/fail counts.
7. **Notes, tick, report:** Update your notes, tick the milestone box, and report to the Manager. At a **STOP** milestone, report and end your turn.

## Rules of the house
1. **Do ONLY your card.** Never edit files outside your card's allowed scope.
2. **Preserve existing dirty files on `main`:** Do NOT revert, commit, push, branch, reset, stash, or run `bun install` / `cargo` builds unless explicitly authorized in your card. The Manager handles commits and installs.
3. **Disk alert:** Disk currently has ~3 GiB free. Never run Rust builds or generate multi-GB artifacts locally without Manager clearance.
4. **Helper ladder:** Try 1 & 2 yourself (log exact errors). If Try 3 fails or you are blocked, call `delegate_task` for read-only advice (or ask Manager with all 3 tries + exact output). Never fabricate or summarize an unfinished review.
5. **No shortcuts:** Never skip tests, relax assertions without citing a spec rule, catch-and-ignore errors, or invent APIs without verifying in code.

## Reporting
End every turn with a report sent via `t3_thread_send` to `threadId: "fcafb40f-8959-4db3-88f4-dce0f45bd5d2"`, `mode: "auto"` containing:
1. **Milestone:** what is done and whether it is a STOP.
2. **Changed:** `file:line` list.
3. **Evidence:** exact commands, exit codes, pass/fail counts, and `/tmp/claude-501/w<n>-*.log` paths.
4. **Prove-wrong:** 3 checks and what each found.
5. **Helper:** question/answer or `not called`.
6. **Next or blocked:** next milestone or exact decision/unblock needed from Manager.
