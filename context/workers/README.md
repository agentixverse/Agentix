# Workers' workspace

Where the workers who build Agentix keep what they must not lose. Code lives in each worker's worktree; this folder lives only in the main checkout (`/Users/kelvx/Dev/projects/hackathons/agentix/context/workers/`), so the manager sees it live and it survives a worktree being removed. Only the manager commits here.

| Path | Who writes it | What it is |
|---|---|---|
| `handbook.md` | the manager | The one prompt every worker gets: how to work, when to stop, when to ask the helper. |
| `lessons.md` | the manager | What went wrong before, gathered from the workers' notes. Folded into the handbook when it recurs. |
| `tasks/<task>.md` | the manager | A task card: the scope, the milestones as checkboxes, the files, the traps. The worker ticks its boxes and touches nothing else in it. |
| `notes/<task>.md` | the one worker who owns that task | The worker's scratchpad: where it is, what it found, what it tried. Its memory across a context compaction. |

## One owner per task

A task card has exactly one owner, named at its top. When a step is split across workers, each part gets its own card and its own notes (`6.8b-host`, `6.8b-run`), so no two workers ever write the same file. If a task moves to another worker, the card's owner line changes and the new worker carries on from the notes.

## The notes' shape

```markdown
# Notes: <task>   (owner: Worker <n>)

## Now
Milestone: M<k> <name>. Next action: <one line>. Uncommitted: <files>. Open questions: <or none>.

## Facts found
- file:line: what is there, in one line.

## Decisions and why
- <decision>: <reason, with the docs rule>.

## Tries
- M<k> try <n>: <what changed> → <exact error or result>.

## Helper
- Q: <one line> → A: <one line>.

## Lessons
- Lesson: <what the next worker should know>.
```

`Now` is overwritten; every other section only grows.
