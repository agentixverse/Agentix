# Notes: d1-d6-docs (owner: Worker 5)

## Now
Milestone: all four edits done, STOP. Next action: wait for the manager. Uncommitted: worktree `/Users/kelvx/Dev/projects/hackathons/agentix-dd` (branch `docs/d1-d6`) docs edits, 6 files. `bun run docs:check` passes (exit 0). Open questions: Q-D6 below (needs the manager's call before commit, if the manager wants the general statements ungated). Sentence 7 untouched (journal `by` is Worker 2's, D3).

## Facts found
All cites checked on this main (`1e4b0c5`). D1: `MISSION_ENTERABLE` is exploring and live, `MISSION_HOLDING` is live and closing (`host-old/src/lifecycle/machines.ts:79-81`); `settle` returns live from closing only when position > 0, nothing busy, not after a close fill (`host-old/src/trading/engine.ts:241-246`); boot asks about unknown and resting, then closes an exploring mission only when nothing is in flight (`host-old/src/trading/trading.ts:718-722`, comment names D5). D6 as ruled (`context/workers/tasks/d3-d6.md` M2): `closeExploration` closes only when exploring and nothing is in flight, for boot, restart, archiving and the new pause/windDown/exitScope callers; a pause with an entry in flight leaves it exploring (test). Scout asks ending at restart with `timeout` is separate and still true (`docs/reference/composer/agent-channel.mdx:65`, `runtime.mdx:197` outcome kept).

## Tries
None. Read-only verification of the cites, then the edits. `bun run docs:check` from the worktree root: PASS (exit 0), log `/tmp/claude-501/w5-d1d6-docs.log`.

## Helper
Not called.

## Lessons
- Read the sibling card before editing. `d3-d6.md` M2 gates `closeExploration` on nothing-in-flight for every trigger, not just restart, so the "pause closes it" sentences needed the gate too (Q-D6).
- A verbatim diagram copy is the same claim. Grep ("fills only in part", "exploring --> closed", "is closed", "not open") found copies in `missions.mdx` and `agents.mdx` plus three narrative "exploring is closed" statements; all are fixed and listed below.

## Edits (E1-E4, all in the dd worktree)

E1 (D1). `docs/reference/laws/door.mdx:56`: entry admitted in `exploring`/`live`, close in `live`/`closing`; `closing` takes no new entry, `closed` takes nothing. `docs/reference/laws/state-machine.mdx:114`: "enterable for an entry, holding for a close, and the action is its own". `state-machine.mdx:144`: counting half now "An open mission, for the caps, is one that is `live` or `closing`... so it is not counted"; closing half kept, with "when nothing is in flight" (see Q-D6).

E2 (D2). `state-machine.mdx:137`, `missions.mdx:30`, `agents.mdx:75` (diagram edge, same label all three): "closing --> live: a sell fails or is refused, nothing in flight, something held". `missions.mdx:46` (rule 10): partial close from `live` never enters `closing`; a close fill that leaves a holding stays `closing`; returns to `live` only on failed/refused sell with nothing in flight and something held; no `mission.live` on the return.

E3 (D5). `state-machine.mdx:277-278` reordered: step 4 is the asks about `unknown` and `resting`; step 5 closes an exploration with nothing in flight and leaves one still in flight `exploring`, including after that action resolves with no fill.

E4 (D4 kept, D6 true). `missions.mdx:45` (rule 9) left standing except the gate (Q-D6): "ends only when it is stopped and nothing is in flight". Diagram edges `state-machine.mdx:134`, `missions.mdx:27`, `agents.mdx:72`: "...restarted, with nothing in flight, before any fill". Report sentences 4-5 not applied (no "pause leaves it exploring" anywhere). Sentence 7 untouched.

Same-claim hits found by grep, and what I did:
- "fills only in part": `missions.mdx:30`, `agents.mdx:75` — changed to the E2 label. (`missions.mdx:46`, `state-machine.mdx:137` are E2.)
- "exploring --> closed": `agents.mdx:72` — changed to the E4 label. (`missions.mdx:27`, `state-machine.mdx:134` are E4.)
- "is closed" / restart-close narrative: `agents.mdx:86` ("A mission still exploring with nothing in flight is closed..."), `failures.mdx:21` ("...is closed when nothing is in flight"), `runtime.mdx:197` ("...closes that mission when nothing is in flight...") — qualified. Their scout-ask-`timeout` halves are unchanged (true, agent-channel).
- "not open": only `state-machine.mdx:144` (E1). "explorations are closed": only `state-machine.mdx:277` (E3). "is open": only `door.mdx:56` (E1); other hits are other senses. Left as is: `state-machine.mdx:144` archiving sentence and `missions.mdx` rule 7 (already true).

Q-D6 (decision for the manager). E1 said change only the counting half at `:144`, and E4 said adjust only the restart wording. I also qualified pause/undeploy/kill ("with nothing in flight"), because `d3-d6.md` M2 gates `closeExploration` for every caller and tests a pause with an entry in flight. If the manager wants the general statements ungated (gate only in the E3 boot steps), drop the extra qualifiers at `:144`, `missions.mdx:45` and the three diagram edges. Left as the card left it: the `:144` archiving sentence (D6 in-flight archiving behavior is "report it, don't guess", Worker 2's item).
