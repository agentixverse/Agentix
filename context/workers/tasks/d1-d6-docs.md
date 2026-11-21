# Task card: d1-d6-docs, the docs half of the Master's D1–D6 rulings

**Owner:** Worker 5 · **Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-dd` · **Branch:** `docs/d1-d6` (from main `1e4b0c5`, set up; docs only, so no node_modules needed) · **Notes:** `context/workers/notes/d1-d6-docs.md` · **Written by the manager, 2026-11-21.**

## What it is

The Master ruled on D1–D6 (`context/reports/d1-d6-as-built.md`, your own report). Four of the rulings say the code is right and the docs must follow (D1, D2, D4, D5). Your report's "Docs sentences that contradict the code" proposes replacement sentences; use them, **except where this card says otherwise**, because D3 and D6 change the code (Worker 2, card `d3-d6.md`), and some sentences are true again once those land.

## The edits

- [ ] **E1 (D1): the door takes an entry in `exploring` or `live`, and a close in `live` or `closing`.**
  - `docs/reference/laws/door.mdx:56` (your sentence 1) and `docs/reference/laws/state-machine.mdx:114` (sentence 2).
  - `state-machine.mdx:144` (sentence 3): change **only the counting half**, so "open, for the caps" is no longer read as "enterable". **Keep** the closing half ("whatever stops it, a pause, an undeploy, a kill or a restart, closes it in the same commit"): D6 makes it true.
- [ ] **E2 (D2): `closing → live`.**
  - `state-machine.mdx:137` and `docs/reference/composer/missions.mdx:46` (sentence 6). The Master's words: partial closes from `live` never enter `closing`. A mission is in `closing` only for a whole-mission close, where a partial close fill stays `closing` so `driveClosing` (`host-old/src/trading/trading.ts:582`) closes the rest. It returns to `live` only when a sell fails or is refused, nothing is in flight and something is still held, and no `mission.live` is written.
- [ ] **E3 (D5): the boot order.**
  - `state-machine.mdx:277-278` (sentence 8): the asks about `unknown` and `resting` come first; then an exploration with nothing in flight is closed. One still in flight stays `exploring`, including after that action resolves with no fill.
- [ ] **E4 (D4, and keep what D6 makes true).**
  - `missions.mdx:45` and the diagram edges `state-machine.mdx:134` / `missions.mdx:27`: **leave them as they are** (sentences 4 and 5 are not applied). After D6, pause, undeploy, a kill and a restart do close an exploration. Only adjust the restart wording if E3 makes it wrong: a restart closes an exploration only when nothing is in flight.
- **Not yours:** sentence 7 (`rooms/journal.mdx:147`, `by`). D3 adds `host` to the schema, and Worker 2 changes that line with the code.

Report all four together. **STOP.**

## Rules

- Plain words, the project's own words, never renamed.
- Each changed sentence must be true of the code (or of D6 as ruled). Cite the source in your report, not in the docs.
- Grep for the same claim elsewhere in `docs/` (for example "not open", "fills only in part", "explorations are closed") and list each hit with what you did.
