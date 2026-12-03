# Demo storyboard: Agentix on True Markets (owner ask 2, 2026-11-29)

**The target.** True Markets' "Call for Builders" (Gateway API). As reported, the judging is on **UI/UX, production readiness and uniqueness**, and submissions are due **Nov 29**. These details come from participants' posts; the owner should confirm the exact deadline and time zone on True Markets' own page.

**The length.** 2:30 to 3:00. It is one continuous story, from a clean sector to a live, protected trade. Record it on the **production build** (step D1), never the dev server, which takes about 22 s to load.

## What makes Agentix unique (say each one once)

- **Threads:** VS Code-style extensions for venues. True Markets is one, installed per sector, sandboxed, and its capabilities shown in plain words before you trust it.
- **Strategies are a readable tree** (blocks, CEL), and **the same cycle runs a test and live**. The backtest isn't a separate engine.
- **The door:** every order passes written laws. Sizes are fitted to the venue's lot, prices to its tick, on the safe side, and resting sells never lock more than you hold.
- **Agents are roles in a firm:** a scout per mission, and a compliance officer that opens issues and blocks risk. They never get keys.
- **Kill switch levels** (Drain, Freeze, Liquidate) and a reconciled record, the journal.

## What to show of True Markets

- **The Gateway API as the venue:** the account statement, quotes, bars, and market and limit orders, through our `truemarkets-uat` thread (`threads/truemarkets-uat/`).
- **Its EC P-256 API key** goes in through the thread's own connect panel, held in Agentix's key store, never seen by an agent.
- **UAT as the safe environment.** It is simulated money, so say so on screen.
- **Ask the owner first** which True Markets assets to trade (crypto, or tokenized U.S. stocks if the UAT lists them). Never claim a feature we haven't run.

## Shots

| # | Time | Screen | What happens | Line on screen or in voice-over |
|---|---|---|---|---|
| 1 | 0:00–0:12 | Dashboard, a sector named "True Markets Desk" | A slow pan | "Agentix is a trading desk where AI agents work like a firm, and every order passes the law." |
| 2 | 0:12–0:35 | Threads page (redesigned, D3) | Find **truemarkets-uat** under Available, read its plain-word capabilities, click **Install** | "Venues are threads, installed per sector. You see what each one can do before you trust it." |
| 3 | 0:35–0:55 | New Orb, then the connect panel in the right panel | Paste the UAT API key; the orb connects | "Your key goes to the key store, never to an agent." |
| 4 | 0:55–1:10 | Orb page, with the right panel showing **True Markets** surface (D4) | Balances from the True Markets statement, and the thread's own orb panel | "The orb is your True Markets account, read from the venue itself." |
| 5 | 1:10–1:40 | Strategy page | Open the starter strategy, click a block, then **Test**; the report's KPIs appear | "A strategy is a readable tree. The test runs the same cycle live will run." |
| 6 | 1:40–2:15 | Deploy, then the mission page; the right panel opens itself to **Strategy** (D5) | "Waiting for: close 143.2 > ema 142.9 → yes", the entry fills, the stop rests at a fitted price | "Live, you see exactly what it waits for and what's at the venue." |
| 7 | 2:15–2:35 | Agents (the compliance officer) and Kill switch | One issue the officer opened; press **Drain** | "Agents can stop risk, never start it. You hold the kill switch." |
| 8 | 2:35–2:50 | Back to the dashboard | The portfolio value, with the mission in the Active Missions card | "Agentix on True Markets: open, safe and readable." |

## Before recording (the D-steps must be done)

- [ ] The production build serves the app, and pages load in under 2 s (D1).
- [ ] There is a sector with truemarkets-uat installed and an orb connected with a real UAT key. The owner gives the key through `request_secret`.
- [ ] One deployment ready to enter within about a minute of starting (a short interval) on a True Markets pair.
- [ ] No hanging spinners: every orb's balances answer, or show "venue not answering" fast (D2).
- [ ] The dashboard portfolio shows real values (D2).
