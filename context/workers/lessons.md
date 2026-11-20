# Lessons

Gathered by the manager from workers' notes and reviews. The ones that recur move into the handbook's "Mistakes already made here".

- 2026-11-19 (6.7c): piping test output through `tail` hid progress; a long run cancelled early lost its result. Log to a file and read it.
- 2026-11-19: Gemini workers ended four of four turns mid-test with no report and went silent. Never end a turn on "running".
- 2026-11-20 (6.8a): a worker's "my files are green" hid 12 failures in the full suite. The manager's full suite is the gate.
- 2026-11-20 (6.8b): a fake door in a test and a hard-coded `"paper:eth"` fallback in `src` were rejected. No fakes or fallbacks in `src`.
- 2026-11-20 (6.8c): a worker silently never started the converter, and 1.5 hours were lost. Report what you are doing, with evidence.
- 2026-11-20 (6.8c): dropping `scout_on` broke six test files that still inserted it. Grep tests for raw `INSERT`s of a dropped column.
- 2026-11-20 (6.9b/6.8c): the 277 KB indicators manifest, re-parsed on every room and tool lookup, made `permutations` 40% slower and flaky. Cache what doesn't change, keyed by content.
- 2026-11-20: a woken check-in turn had a file write denied. Report it; don't retry there.
- 2026-11-20 (9.1 A2): a worker carried on past a STOP milestone into the next one. STOP means report and end the turn.
- 2026-11-20 (9.1 A2): this host's API has no `/api` prefix. Check an assumption about route shapes against `server.ts` before building on it.
- 2026-11-20 (6.10a R1): a stop-less template can't become a strategy file (`convert.ts:230`). Tests that need one add a positive, unreachable stop, and prove it changes nothing.
