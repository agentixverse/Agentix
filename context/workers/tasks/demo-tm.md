# Phase D: the True Markets demo (set by the Master, 2026-11-29)

Owners: Workers 1, 2 and 3, all in the **main checkout**, each in its own files. The Master reviews every step.

The specs are `context/design/demo-storyboard.md` and `context/design/right-panel-surfaces.md`.

## Rules for this phase (they override the handbook where they differ)

1. **There is no helper.** There is no Sol, and you don't delegate. When you're stuck after 2 tries, message the **Master** (thread `d26fe141-4dbe-4882-82ef-9004bda956f7`) with what you tried and the exact error. Then STOP.
2. **You get one step at a time.** Do it, report to the Master with `t3_thread_send`, and STOP. The Master replies "next".
3. **Never delete or restyle existing UI.** Move it, wrap it, add to it. This is the owner's hardest rule. Before any UI step is done, list every component or element you touched, and say for each: kept, moved, or added.
4. **Stay in your own files** (the table below). Need another worker's file? Ask the Master.
5. **Leave everything uncommitted.** Run `git status` first, and never revert anything already modified.
6. **Every report has:**
   - changed file:line;
   - the commands, with exit codes and log paths in `context/reports/demo-tm/`;
   - one screenshot per UI step (Chrome DevTools MCP against `localhost:3000`, or the D1 build);
   - three prove-wrong checks.
7. **Don't touch** the owner's running `bun host-old/src/main.ts` (port 4848) or `vite dev --port 3000`. Need a host of your own? Run it on a copy of `.data` and another port.

## Who owns what

| Worker | Files |
|---|---|
| **W1: host and demo-blockers** | `host-old/src/**`, `host-old/tests/**`, `app/vite.config.ts`, `app/package.json` scripts, `threads/*/logic/**` |
| **W2: the right panel and the strategy pane** | `app/src/components/organisms/surface-panel.tsx` (new), `app/src/stores/*-surfaces-store.ts` (new), `app/src/components/molecules/header.tsx`, `app/src/routes/_main/observatory/orbs/$orbId.tsx`, `app/src/routes/_main/missions/$missionId.tsx`, `app/src/components/organisms/mission-pane-drawer.tsx`, `app/src/components/organisms/strategy-surface.tsx` (new), `app/src/components/molecules/thread-panel.tsx` (to add the `orb` slot) |
| **W3: the Threads page and the threads' own UIs** | `app/src/routes/_main/observatory/threads/**`, `app/src/threads/**`, `threads/*/ui/**`, `threads/*/agx.json` (the `ui` key only) |

## W1 steps

- [x] **W1-S1, prod build (read and run).**
  1. Run `cd app && bun run build`, then serve it with `vite preview` on port 4173. Vite's `preview.proxy` must reach the host on 4848: check `vite.config.ts:67`, and add the proxy to `preview` if it's missing.
  2. Measure with the DevTools MCP: the time to the first data request on `/observatory/orbs/1`. On dev it is about 22 s today.
  3. Report the number. Add one `demo` script to `app/package.json` that builds and serves.
- [ ] **W1-S2, no page waits on one slow orb.**
  - **The problem:** `GET /orbs/2/balances` takes 10 s, because binance-testnet times out on its statement, even though Binance's ping answers in under 1 s.
  - **Find out why.** Orb 2 is pinned to a superseded release (`cb9e0494…`), see M5 in `host-issues-threads`.
  - **The rule:** a slow venue answers fast with its last known statement, marked stale, or with "venue not answering". It never holds the request for 10 s.
  - Red test first. Report the cause and the fix plan, then STOP before you fix anything.
- [x] **W1-S3, the dashboard says $0.00 with 2 orbs.** Find why the Portfolio Value card shows $0.00 when `/orbs/1/balances` returns $10,000 (paper USDC). Red test, fix, then report.
- [ ] **W1-S4, the HTTP/1.1 connection budget.**
  - **The problem:** the browser left more than 10 requests "pending" on the orb page, because two SSE streams (`/sectors/1/stream` and devtools' `/__tsd/console-pipe/sse`) hold connections out of the 6 the browser allows per origin.
  - Measure it on the D1 build. If it still queues, propose one stream per tab. Report, then STOP.
- [ ] **W1-S5, True Markets end to end on UAT (with the owner).**
  1. In a copy-free run against the real `.data`, and only with the owner's go: install truemarkets-uat in a new sector, "True Markets Desk".
  2. The owner gives the UAT key: ask the Master, who asks the owner through `request_secret`.
  3. Verify the statement, quotes, bars, one market buy and one limit sell on UAT.
  4. Write each result in `context/reports/demo-tm/w1-s5.md`.
- [ ] **W1-S6, a True Markets strategy and a demo deployment that enters within about a minute.** `sol-pullback` declares `uses.main: { orb: "paper-net" }`, so it can never run on a True Markets orb. Make a True Markets copy as a new template file, `templates/truemarkets-starter.json`, with `uses.main: { orb: "truemarkets-uat" }`, a pair the UAT lists (from its `instruments` answer), and directions that name True Markets. It must pass `check`, and it needs the Master's OK before it's deployed. A starter template on a True Markets pair with a short interval. Report the deployment id.

## W2 steps (spec: `right-panel-surfaces.md`)

- [ ] **W2-S1, inventory (read-only).**
  - For each of the five Strategy-surface questions, list which field of `GET /missions/:id`, `/journal`, or what the existing `live-strategy` pane reads, already answers it. Write "MISSING" where none does.
  - List every element in today's orb "Manage Account" drawer (`$orbId.tsx:972-1050`) and in `MissionPaneDrawer`.
  - Report, then STOP.
- [ ] **W2-S2, the `SurfacePanel` component and its store.**
  - The list view, the open view, the back arrow and close. No page uses it yet.
  - A unit test for the store.
- [ ] **W2-S3, the orb page uses it.**
  - The top-bar toggle appears on `/observatory/orbs/$orbId`, the same way the missions page does it.
  - Today's Manage Account content becomes the **Account** surface, moved unchanged. **Manage Account** opens the panel on it (ask 6).
  - One surface per attached thread, through `ThreadPanel`.
  - Screenshot each surface.
- [ ] **W2-S4, the mission page uses it.**
  - Everything in `MissionPaneDrawer` becomes surfaces, unchanged.
  - The panel opens itself when the mission is live.
  - One surface per thread the mission uses.
- [ ] **W2-S5, the Strategy surface.** It shows only the fields W2-S1 found. Any MISSING field shows "not sent yet", and goes to W1 through the Master.

## W3 steps

- [ ] **W3-S1, the Threads page redesign (ask 1).**
  - Read the Orbs page, the old app's look, and `thread-ui-v1.md`.
  - Propose ONE layout as a screenshot mock or a short markdown, before writing any code. For example:
    - a card grid;
    - each card with the thread's mark, kind, version, a short one-line description, and its capabilities as chips;
    - "Used by" chips;
    - Install as a quiet button;
    - a small empty state.
  - Report, then STOP for the Master's OK.
- [ ] **W3-S2, build the approved design.** Keep every existing testid and behaviour (`thread-row`, `thread-install`, `thread-uninstall`, the 409 sentence shown as sent).
- [ ] **W3-S3, True Markets' own UI (ask 5).**
  - Give `threads/truemarkets-uat/ui/` an **orb** panel. That's HTML and CSS only, with `data-bind`, per `panels.mdx`: the account name, the venue's state, the last statement's time, the cash balance and the open orders count.
  - Declare it in `agx.json` `ui`.
  - Bind only data the thread already publishes. A field it doesn't publish goes to W1 through the Master.
- [ ] **W3-S4, the same for paper-net and binance-testnet.**

## Host fields the Strategy surface needs (found in W2-S1; needs a 4th worker, Worker 4 if the owner agrees)

Source: `context/reports/demo-tm/w2-s1.md`. All of these come **from the host**; the app never computes them. Owned files: `host-old/src/**` (shared with W1, so coordinate through the Master).

- [ ] **H-S1.** `GET /missions/:id` gains `figures: { avg_entry, unrealized_usd, realized_usd, fees_usd }`, from the same functions the mission list rows use (`mission-list.ts`). Never a second copy.
- [ ] **H-S2.** Each action in `GET /missions/:id` carries its asked and decided prices and qty. They are stored (`positions.ts:41-42`), but `view()` drops them. Also add the last quote price for the mission's assets.
- [ ] **H-S3.** `waiting_on` while live: the node the mission is on, and the active `wait`'s `if` with each read value and the yes/no, from the composer's own trace if it has one. Step 1 is read-only: say what the composer exposes. If it exposes nothing, STOP.

## Owed, found during Phase D

- **An exit's asked price/qty isn't recorded (H-S2).** Only the fitted ticket is stored (`positions.ts:33`). The asked value exists only in the live call (`door.ts:433`, `door-bridge.ts:342`). To fix it after the demo, record it as a journal entry at admission (the journal is the one store), not as a column. Until then, the Strategy pane shows the fitted price only.
- **The host slows with mission count (W1-S4).** `/sectors/1/figures` takes 5.15 s and `/sectors/1/missions` 1.28 s at about 126 missions, and pages queue behind them. The profile is W1-S4b. The front end could also use one shared sector stream per tab, plus `staleTime`.

- **The live wait values aren't exposed (H-S3 b–d).** The active wait, the values its `if` reads at the last cycle, and the yes/no result all live only in composer WASM memory (`cycle.rs:243,575,639`). Fixing it needs a new Rust export, after the demo, with the composer owner. Until then, the Strategy pane shows the current node's `if` text without values.

## Owed, carried from earlier work (owner ask 8; on the ledger, not in this demo)

- **M5/M6, attachments move to a newer release.** The docs ruling is written: paper orbs reload automatically at a safe point, and live orbs reload only on "Reload to update". **No code yet.** Orbs #1 and #2 still pin superseded hashes.
- **The door's refusal wording.** A zero-quantity stop gets "nothing is left to lock on this coin".
- **Replay's `refused[].at` is 0,** and the entry doesn't name the block or tool.
- **The pinned-release check** (`studio.ts:463-469`) doesn't refuse `take_profit` against a release that lacks it. Verify it after the E2 work.
- **e2e reds from the v2 rewrite:** compare (19), composer-host (41), agents (2 plus a scout timeout), capabilities (1). Uncommitted edits to agents, compare and composer-host tests are in the tree, unfinished.
- **The Threads cross-check on a copied host (X1)** never ran, because no browser was available.
- **9.7g items:** the docs URL is set to the GitHub docs folder, and `routes/_main/documentation.tsx` still needs deleting. The rest of 9.7g is unchanged.
