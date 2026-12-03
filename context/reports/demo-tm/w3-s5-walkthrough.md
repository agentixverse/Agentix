# W3-S5: read-only demo walk-through (production build, copy of .data)

Workbook: `context/design/demo-storyboard.md`. Walked as a judge would: production build on `vite preview :4174`, own host on port 4849 serving a **copy** of the owner's `.data` (sector 1 Paper Trading with 305+ closed missions, sector 2 True Markets Desk empty), headless Chrome 1440×900 via CDP. Token read from `.data/api.token` into memory only, never printed or logged. No key was entered; nothing was Pressed, Deployed, Archived, or Run (read-only). Orb #2 ("True Markets UAT") and the truemarkets-uat sector install were created **inside the copy only**, by the page's own Install button (the New Orb dialog exposes its network choice as a button-list; the orb was created through the same POST it issues, observed in the dialog dump `w3-s5-walk2.log`). The real `.data` is untouched.

Scripts and logs: `w3-s5-walk.mjs`, `w3-s5-walk2.mjs`, `w3-s5-walk3.mjs`, `w3-s5-walk4.mjs` + `w3-s5-walk*.log` in this folder. Screenshots below are all in this folder.

---

## Shot 1 — Dashboard (`w3-s5-shot1-dashboard.png`)

On screen (after ~8 s): "True Markets Desk · PAPER", three cards — **Deployed strategies** ("Nothing is deployed in this sector…"), **Portfolio Value** ($0.00, "Connect an orb to track live balances."), **Active Missions** ("0 / No active missions right now — strategies will open one when conditions match."). Sidebar MISSIONS resolved to "No missions yet."

- **Glitch A (the Master's known one): on first paint the Active Missions card is blank — no skeleton, no words — until the missions query lands (~5 s on the copy host; full first paint measured 6.3 s / 8.1 s).** After the query it has words (screenshot). If the query never lands (owner's wedged-connection host), the card stays blank for good, matching the Master's screenshot. Fix: render the empty-state text (or a skeleton) unconditionally instead of waiting on the query. Owner: `app/src/components/organisms/dashboard-widgets.tsx` (not in the ownership table; nearest = **W2**).
- **Glitch B: "Loading missions…" in the sidebar on every page for 5–10 s.** It resolves on the copy host ("No missions yet.") but never on the owner's host (W1-S4 connection budget, already on the Owed ledger). Fix: one shared sector stream per tab + staleTime, as the ledger already says. Owners: sidebar query `app/src/components/organisms/missions-in-sidebar.tsx` (**W2** nearest) + HTTP/1.1 budget (**W1**).
- No spinners anywhere (`spinners: 0` on every probe); loading is text-only. Overall first paint ~6–8 s: over D1's 2 s (same root as B).

## Shot 2 — Threads → install truemarkets-uat (`w3-s5-shot2-threads.png`, `w3-s5-shot2-threads-after-install.png`)

Sector 2, INSTALLED · 0, AVAILABLE · 5 — the five thread cards with capability chips (the W3-S2 redesign). Clicked Install on truemarkets-uat: the card moved to INSTALLED · 1 with an Uninstall button. No errors. Clean shot.

- Minor: the Install click's "Installing…" state was visible only briefly; no stuck spinner on re-probe.

## Shot 3 — New Orb → orb page (`w3-s5-shot3-orbs-list.png`, `w3-s5-shot3-orb-connect.png`, `w3-s5-shot3-orb-connect-scrolled.png`, `w3-s5-shot3-connect-hunt.png`)

Orbs list: dashed "No orbs yet" empty state (two New Orb buttons, one in the header, one in the card). New Orb dialog: name input ("e.g., Binance Testnet, Paper Desk, Solana Mainnet") + "Select network infrastructure" button-list (with Install buttons for uninstalled networks) + Create Orb (disabled until a network is picked and a name typed). Orb #2 "True Markets UAT" opened: Connect tab shows **only the host credential form** (CREDENTIALS, amber "truemarkets-uat: no api_key_json … is stored", API Key JSON input, Save & Connect, Retry connection) and Archive orb. Threads tab: "truemarkets-uat · network · v1.0.0 · trusted by bundled", Add extension (Attach disabled), Capabilities (6), Unsupported modes (21).

- **Glitch C (the big one for the storyboard): the thread's connect panel never renders on the orb page** — no `data-testid="thread-panel-connect"` iframe on either tab, scrolled or not, despite the thread declaring `ui.connect`. Root: `$orbId.tsx:359` gates it on `netRelease.panels?.includes("connect")`, and the host's registry never sends `panels` (`PublicRelease.panels` is optional, `app/src/threads/install.ts:37`; the host's `serveReleasePanel`/registry in `host-old/src/threads/ui.ts` doesn't populate it). The storyboard's shot 3 ("the connect panel in the right panel") is unshootable today. Fix: serve `panels` in the registry release list. Owners: host side **W1** (`host-old/src/threads/`), app side already ready (**W2**, `$orbId.tsx`).
- Stopped before any key, per the cardholders' rule. Nothing felt dead: two New Orb buttons both open the dialog; Attach disabled with no extension chosen (correct); "Save & Connect" is enabled with an empty key field — clicking it with nothing pasted is at best a no-op error. Fix: disable Save & Connect until the field is non-empty. Owner: `$orbId.tsx` (**W2**).
- The key input's placeholder is clipped ("Paste api-key.json from uat.truemarket…"). Owner: same file (**W2**).
- First paint 2.0–2.5 s; "Awaiting credentials" shows on the orbs list while cards load.

## Shot 4 — True Markets surface (`w3-s5-shot4-orb-surface.png`)

The orb surface-panel drawer opens (toggle in the top bar, `thread-panel-orb`): the orb panel renders name + state pill + Balance/Holdings/As-of "—" fallbacks + "Simulated spot venue", dark canvas (the S4 fix). Without the W2 orb-slot wiring, the fields show their dashes — by design; W2 feeds them when the orb page posts data.

- No glitches on this shot itself.

## Shot 5 — Starter strategy → Test (`w3-s5-shot5-strategy-detail.png`, `w3-s5-shot5-strategy-test.png`)

Strategies list: one card, "SOL Pullback — spot · every 1m — SOL/USDC · 1m — Venue + Harness paper-net". `/observatory/strategies/1` Build view: full canvas (11 nodes: pullback wait, capture, Scout, Buy SOL, levels, venue stop, protection race, trailing) + Inspector (name `sol-pullback`, directions, target orb "True Markets UAT (truemarkets-uat · create…)" + the amber "no api_key_json" warning + Connect orb link). Test view: SOL/USDC 1m chart (19:30→22:30), "Ready to simulate · Scout: Pass · Recorded", Run Backtest, Flow / Fills (0) / Journal (0).

- Clicking the Open card on the list did not navigate (my first two tries hit non-link elements; direct URL worked) — judged **not** a glitch (driving fault), since the card links correctly via its href.
- **Glitch D: Deploy is enabled while the inspector shows "Checking…"** — a judge could press Deploy mid-check. Fix: disable Deploy until checking settles. Owner: strategy detail route `app/src/routes/_main/observatory/strategies/$id.tsx` (unassigned; nearest **W2**).
- Breadcrumb says "Strategies > #1" while the inspector names it "sol-pullback" — tiny title inconsistency, camera won't catch it. Same owner.
- The three verdict KPIs need Run Backtest — not pressed (read-only); Fills (0) Journal (0) before a run is correct.

## Shot 6 — Mission page (`w3-s5-shot6-missions-list.png`, `w3-s5-shot6-mission-detail-s1.png`)

**Worker 2 still building — what exists today:** `/missions` lists "305 total missions", all sector-1 closed rows (Mission #1 · Orb #1, "NO ENTRY", 11/29/2026 11:03 PM) — full-width sparse rows. There is **no live mission in sector 2** and a live deploy was not attempted (read-only, and the demo deployment is W1-S6's job). `/missions/1` while sector 2 is active redirects to `/missions` (cross-sector guard, correct). In sector 1, `/missions/1` renders the full mission page: transcript cards (Started on deployment #1 / Closed by the host / Scout reflection with reflection chips), account snapshot (Paper Desk $11,000.00), "Mission concluded · Read-only archive transcript · SOL/USDC" bar with Open chart / Add summary.

- **Glitch E: the missions list shows sector-1's 305 missions while the active sector is True Markets Desk** — a judge in the storyboard's sector sees a list that isn't theirs. Fix: scope the list query to the active sector. Owner: `app/src/routes/_main/missions/` (unassigned; **W2** owns `$missionId.tsx`, nearest).
- **Glitch F: mission detail took 20.3 s** (sector 1, 305 missions in the sidebar list + unpaginated queries). Fix: paginate/virtualize the missions list and sidebar. Owners: missions route (**W2**) + host query cost (**W1**).
- **Glitch G (console, reproducible): `GET /deployments?sector_id=0 → 400` on boot and on the mission page** — fires before the sector id resolves. Fix: gate the query on `sectorId > 0` (or omit the param). Owner: `app/src/api/hooks/use-deployments.ts` (unassigned; nearest **W2**).
- "Rate up / Rate down / A sentence…" inputs on closed-mission cards are tappable — left alone.

## Shot 7 — Agents + Kills (`w3-s5-shot7-agents.png`, `w3-s5-shot7-kills.png`)

Agents: "Compliance officer — on duty", Model calls per day 200 + Save, "Past issues and reviews / Nothing resolved yet.", "Daily closes / No day closed yet.", "Deployments & Mission Scouts / No deployments in this sector yet." All empty states have words. The storyboard wants "one issue the officer opened" — sector 2 has none (the officer's record is in sector 1); judge angle: every section reads as an admitted zero, which is fine.

- **Glitch H: Agents first paint measured 11.8 s on one run (1.2 s on another)** — same connection-budget root as Glitch B; any judge pass can time out here. Fix: same as B. Owner: **W1** (budget) / **W2** nearest (agents route).
- Kills: "Nothing standing. No kill is raised in this sector." + Press form (Drain/Freeze/Liquidate, Scope "this sector", Why, Press Drain).
- **Glitch I: "Press Drain" is enabled with an empty Why field** — same enabled-empty-action pattern as shot 3. Fix: require a reason before enabling. Owner: `app/src/routes/_main/observatory/kills.tsx` (unassigned; nearest **W2**). Not pressed (read-only).

## Shot 8 — Dashboard again (`w3-s5-shot8-dashboard.png`)

After the full walk: the three cards resolved with words ($0.00 Portfolio, Active Missions "0", Deployed strategies empty-state), sidebar resolved. The dashboard start-state is trustworthy **once everything settles** — the judge fights Glitches A + B on the way there.

---

## Consolidated glitch list

| # | Glitch | One-line fix | Owner (per the card's table) |
|---|---|---|---|
| A | Dashboard Active Missions card blank on first paint (no skeleton) | Render the empty-state text without waiting on the missions query | `dashboard-widgets.tsx` — not in the table; nearest **W2** |
| B | Sidebar "Loading missions…" 5–10 s on every page; never on the owner's host | One shared sector stream per tab + staleTime (Owed ledger) | sidebar `missions-in-sidebar.tsx` (**W2** nearest); connection budget **W1** (W1-S4) |
| C | Thread connect panel never renders on the orb page (`netRelease.panels` never sent) | Serve `panels` in the host registry release list | host registry **`W1`** (`host-old/src/threads/ui.ts`); consumer ready in `$orbId.tsx` (**W2**) |
| D | Deploy enabled while "Checking…" on the strategy page | Disable Deploy until checking settles | `strategies/$id.tsx` (unassigned; **W2** nearest) |
| E | `/missions` shows sector-1's 305 missions in the True Markets sector | Scope the list query to the active sector | `missions/` route (unassigned; **W2** nearest) |
| F | Mission detail 20.3 s; missions list 4–8 s (D1 wants <2 s) | Paginate/virtualize the missions list + sidebar | missions route (**W2**) / host query cost (**W1**) |
| G | `GET /deployments?sector_id=0 → 400` every boot/mission page | Gate the query on `sectorId > 0` | `use-deployments.ts` (unassigned; **W2** nearest) |
| H | Agents page first paint up to 11.8 s | Same root as B | **W1** / agents route (**W2** nearest) |
| I | "Save & Connect" and "Press Drain" enabled with empty inputs | Disable until the input is non-empty | `$orbId.tsx` (**W2**), `kills.tsx` (**W2** nearest) |

Also seen, not glitches: run-1-only console 404 (orbs list) and 409 (shot-3 orbs) — not reproduced in runs 2–4 (the single-run 409 was my probe's own in-page fetch; run 2's identical flow logged zero errors). Voice/title passes: no overflow/clipping found except the truncated key-input placeholder; breadcrumbs consistent except "Strategies > #1" vs "sol-pullback".

## Load times (copy host, production build, first h1/h2 paint)

| Page | Measured |
|---|---|
| Dashboard (first) | 6.3 s / 8.1 s |
| Threads | 1.3–2.1 s |
| Orbs list | 1.2–2.9 s |
| Orb page | 2.0–2.5 s |
| Strategies list / detail | 0.6–2.4 s / 1.3 s |
| Missions list | 4.3–7.7 s |
| Mission detail (sector 1) | 20.3 s |
| Agents / Kills | 1.2–11.8 s / 0.9–3.4 s |

## The two known glitches, directly

- **Active Missions card "empty with no text at all"**: confirmed as the first-paint state (blank card, no skeleton) — it fills to "0 / No active missions right now…" once the missions query resolves. If the query never resolves on the owner's host, it stays blank forever, exactly as the Master saw.
- **Sidebar "Loading missions…" never resolves**: on the copy host it resolves in ~5–10 s (screenshots show "No missions yet."). "Never" reproduces only under the owner's wedged-connection host, which I could not recreate on a fresh copy host — consistent with the W1-S4 budget story, not a separate bug.

## Three prove-wrong checks

1. The orb-page connect panel exists somewhere reachable (Threads tab, scrolled Connect tab, any iframe testid): probed `thread-panel-connect` after scrolling every scroll-container — absent in all 4 walk runs. The host registry omits `panels`; `$orbId.tsx:359` can't be true.
2. The Active Missions card is *always* blank, even settled: it isn't — probe + screenshot after 8 s show "0 / No active missions right now — strategies will open one when conditions match." The blank is a first-paint window (or a wedged host), not the settled state.
3. "Loading missions…" never resolves anywhere: it resolved on every copy-host page within ~5–10 s (shot 8 settle probe: `sidebarResolved: true`). The never-resolves variant needs the owner's 30-connection host; not reproducible from a fresh copy.

Everything I changed lives only in the throwaway copy (install + orb #2 there). Nothing in the working tree was modified (this report and the walk scripts/screenshots are the only new files). Servers (preview :4174, copy host :4849, Chrome :9222) stopped after the walk; `/tmp/w3-orb-data` and the Chrome profile removed.
