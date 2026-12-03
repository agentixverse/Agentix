# Strategy page inventory (2026-11-30, taken before the redesign)

Every control below must still exist and work after each pass, in the same place or a better-labelled one. **Nothing on this list is removed.** It is checked off after every pass.

Files:
- `components/strategy-builder/live-builder.tsx` (1563 lines)
- `live-details.tsx` (1997)
- `live-overlays.tsx` (1009)
- `live-flow.tsx` (837)
- `live-chart.tsx` (276)
- `vela-chart.tsx`

## Top bar (`header.tsx`)
- Breadcrumb: Observatory › Strategies › #id.
- Toggles: bottom drawer and right inspector (strategy panels store).

## Right panel header (`strategy-inspector-header`, live-builder ~1184–1515)
- **Name:** editable input in Build (`aria-label="Strategy name"`), plain text in Test and Live.
- **Ticker meta:** pair · interval · thread, plus `statusMsg` ("Saved" and similar).
- **Deployment pill:** the state, with a coloured dot.
- **Kill badge:** the count. Opens the `kill` modal.
- **⋯ menu** (`aria-label="More studio actions"`):
  - Inspect JSON (`json`)
  - Dev mode (toggle)
  - Sector issues (`issues`)
  - Fidelity gaps (`fidelity`)
  - Parameter sweep (`sweep`)
  - Compare scout (`compare`)
  - Open orb (selectedOrb) link
  - Upgrade to vN (`upgrade`), when an upgrade exists
  - Undeploy #id (`undeploy`)
  - Kill switch (n) (`kill`)
- **Mode switch** (`aria-label="Studio mode"`): Build / Test / Live. Live shows a pulse dot when deployed.
- **Checks pill:** Checking… / Ready / N issues, now at the start of the ticker meta line (row 1). Opens the `checks` modal.
- **Save:** `handleSave`, the save state beside the name (Unsaved · Save / Saving… / Saved); also Cmd/Ctrl+S.
- **Mode CTA:**
  - Test: **Run Backtest** / "Starting…", or **Cancel #id** while running.
  - Live (deployed): **Pause / Resume**.
  - Otherwise: **Deploy** (`launch-freestyle-button`), which opens the `deploy` modal. In Test it is an outline button, so Run backtest is that mode's one primary action.
- Since the 2026-11-30 pass the header has two rows: (1) name, checks, meta, **save state** (`save-strategy`: "Unsaved · Save ⌘S" or "Saved"), pills, ⋯; (2) the mode tabs (the shadcn `Tabs` atom). The header has no Save icon or CTA any more: **Deploy** is in Build's "Next" (`launch-freestyle-button`, beside Backtest it), after a finished backtest, and in the Live panel; **Pause/Resume** is in the Live panel.
- **Test panel:** settings as one sentence: period menu (`backtest-period`, each option shows its bar count or "no data") and Scout menu (`backtest-scout`; items `scout-mode-pass`, `scout-mode-recorded` (disabled with a reason when nothing is recorded), and Compare both side by side); a pre-run data check line (`range-check`) that blocks Run when the venue is down or has no bars that far back; Run backtest; results Net P&L, Closed trades, Win rate, Fills, Max drawdown, bars; past runs as the shadcn data table (TanStack pagination, 6 per page, fixed height across pages) with each run's net P&L; Compare scout and Parameter sweep as links at the bottom.

## Right panel body (`LiveDetailsPanel`, live-details)
- **Overview tabs** (`aria-label="Inspector sections"`):
  - **Inspector:** STRATEGY (agentix: 2), Name, Directions textarea, Active Deployment (#id · state · vN), **Save tree as reusable group** (+ message), hint text.
  - **Surface (n):** capabilities list (uses, rooms, tools).
  - **Activity:** the activity feed.
  - **Chat:** strategy chat (`Send message`).
- **Node panel** (`live-details-panel`), when a block is clicked: Back to strategy, **Delete node** (`delete-node-button`), close, and the block's fields (Add entry, …).
- **Source panels** (`live-source-panel`, ×3): close.
- **Mission panel** (`live-mission-panel`, Live mode): close.

## Centre
- **Build:** `LiveFlow` (cards `live-card-*`, frames `live-frame-*`, **Add step** `add-step-button`), plus a collapsible bottom chart drawer.
- **Test and Live:** `LiveChart` → `VelaChartGroup`.
  - Tabs, timeframe switcher.
  - Overlay strip:
    - **Test:** range 24h/7d/30d; run status (Simulating #id… / Failed: reason / net P&L, WR, Fills, DD, bars); **Scout: Pass** (`scout-mode-pass`) / **Recorded** (`scout-mode-recorded`); `testError`.
    - **Live:** deployment state, active/total missions, orb link.
- **Bottom drawer** (`aria-label="Bottom panel"`), collapsible:
  - **Flow** tab;
  - **Fills (n)** in Test, a table with a Mission column; **Missions (n)** in Live;
  - **Journal (n)**;
  - a running or failed message in Test.

## Modals (`live-overlays.tsx`)
| Modal | What it holds |
|---|---|
| `checks` | Live composer check |
| `json` | Strategy JSON |
| `fidelity` | Studio fidelity gaps & cost sources |
| `sweep` | Parameter sweep results |
| `compare` | Scout comparison |
| `deploy` | Deploy & approve strategy: protection banner (`pre-deploy-protection-banner`), Primary orb (`deploy-primary-orb-select`), Secondary orb (`deploy-secondary-orb-select`), submit (`deploy-launch-freestyle-submit`), awaiting-approval card |
| `upgrade` | Upgrade live deployment |
| `undeploy` | Undeploy, with "Keep managed" |
| `kill` | Kill switch & standing kills |
| `issues` | Open sector issues |

## Behaviour to keep
- After deploy, `nav.go({ mode: "live", deployment })`.
- Live mode: missions animate on the flow (`live-flow.tsx:239,403,614`), the mission panel opens, and Pause/Resume works.
- Clicking a node opens its panel; Cmd/Ctrl+S saves; the `?mode=` URL param selects the mode.

**Decision from this inventory: Live mode stays.** It has real features: missions animating on the flow, the mission panel and Pause/Resume. Removing it, as 9.7g #22 planned, would lose them. The redesign changes what each mode's panel *shows*. It doesn't remove modes.

## Right panel after the 2026-11-30 sheet pass
- One layout for every mode: header (name, status, save state, ⋯, mode tabs), a body of label/value rows, and a pinned **action bar** (`panel-actions`) with the mode's main action.
  - Build: **Backtest** (opens Test) and **Deploy** (`launch-freestyle-button`); Pause/Resume instead of Deploy once deployed.
  - Test: **Run backtest** (`run-backtest`) / Cancel test #id; disabled with the check's reason when the venue is down or has no data.
  - Live: **Deploy** when not deployed, else **Pause/Resume**. Undeploy, Upgrade, Kill switch and the missions stay in the Live panel.
- Build body: Trades on, Pair, Running (→ Live), Directions; **Tool surface** and **Activity** as collapsible groups (they were the Surface and Activity tabs); **Chat with the agent** opens the chat view with a back link (was the Chat tab); Save tree as reusable group at the bottom. The Inspector/Surface/Activity/Chat tab bar is gone.
- Test body: Replays, Period (`backtest-period`), Scout (`backtest-scout`) rows, the data check (`range-check`), results, past runs, Compare scout / Parameter sweep links.

## 2026-11-30, second pass (owner's 16 points)

Removed by the owner's call (not moved):
- **Kill switch, everywhere on the strategy page:** the kill badge, the ⋯ item, the Live panel button and the `kill` modal. Kills stay on Observatory → Kills.
- **Build's action bar** (Backtest and Deploy). Build has no action bar. Deploy is in Test (after results) and Live; the Test tab is one click away.
- **The ticker meta line** ("Ready · ETH/USDC · 1m · truemarkets-uat"). The checks pill shows only when the check refuses (N issues). The line hides when the strategy is checked and saved.
- **The Build bottom panel's header.** The chart's own pair tabs and toolbar head it. `BottomPanel` drops its header row when given no `header`/`actions`.
- **Arrowheads on flow wires.**

Moved to pages over the right pane (`?page=`, with a back bar; `pane-pages.tsx`):
- `chat`: Chat with the agent.
- `tools`: Tool surface (capabilities, rooms, inputs, with Add). It was an accordion group.
- `compare`: Compare scout. It was a modal.
- `sweep`: Parameter sweep. It was a modal.
- `dev`: Developer view. It replaces Inspect JSON (the `json` modal), the Dev mode toggle (`?dev`), the block's Dev JSON drawer and the full-doc drawer. It shows Block / Strategy JSON in the shadcn-style `CodeBlock` atom with copy. While it is open the cards show raw CEL.

Reorganised:
- The ⋯ menu groups are:
  - Developer view;
  - Fidelity gaps and Sector issues;
  - Parameter sweep and Compare scout;
  - Open orb;
  - Upgrade and Undeploy.
- Build sheet rows are Trades on, Market(s), Account and Running:
  - Trades on lists every orb use (with its handle when there are several).
  - Market(s) lists every `assets` input with its mode.
  - Account shows the deployed orb, or "Chosen when you deploy".
- The **Add step** menu (shadcn DropdownMenu) has two groups:
  - Steps: Wait, Let, Set, Call.
  - Control flow: Sequence, If, All, Race, Watch. Sequence and All were missing.

## 2026-11-30, third pass

- **Capability (`uses`) page:**
  - The header is now a back bar to Tool surface, with the handle's name.
  - It has two rows:
    - **Points at**: one menu, with Orbs listed by name and #id, then data threads.
    - **In tests**: Runs as usual / Skipped / Stops the test.
  - Gone:
    - the eyebrow and the X close;
    - the Orb scope / Thread scope toggle (the kind follows from the target);
    - the "Orb network / Thread name" select;
    - the duplicate "Default" + "pass" options;
    - the raw JSON box (it's in Developer view).
- **Orb section:** an orb named by id shows that orb. If the orb isn't in this sector, it says "Orb #N isn't in this sector".
- **Deploy dialog:** a strategy with an orb id offers only that orb.
