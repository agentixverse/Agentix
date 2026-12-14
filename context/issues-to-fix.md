# Issues to fix — found 2026-12-14 (Master thread, UI simplification pass)

Each line says where it was seen. "Checked" = reproduced by me in this session.

## Host / engine (not UI)

1. **Replay sizing is broken for tiny-price tokens.** BONK RSI example: 588 buy fills of ~$0.0005 each (qty 239 BONK at $2.2e-6), 0 closed trades, return −0.0002%. The order is far below the strategy's size, so the entry fires every bar. Checked: `POST /api/studio/backtest` with the author output for "Buy BONK when RSI is oversold…". The template sizes by `qty: 50000000` (by deploy), not USD; the replay seems to read it wrong.
2. **The running SOL EMA Pullback can't be replayed:** "The pool and strategy assets differ. Rebuild this idea before replaying it." The deployed copy's pair does not match its pool. Checked: home dashboard replay of deployment #1.
3. **The prompt writer picks the wrong archetype.**
   - "Buy SOL when RSI drops below 30, sell above 70" builds a **dip buyer**, because the word "drops" wins over "RSI".
   - "Buy JUP on pullbacks in an uptrend" builds **RSI**, not EMA pullback.

   Checked: `POST /api/studio/author`.
4. **A replay blocks the host.**
   - One 30-day replay takes ~20–25 s.
   - While replays run, `/api/bootstrap` took 18 s.
   - The host looks single-threaded on backtests, so they need a worker or a queue.

   Checked: timed.
5. **No assistant model is configured** (`assistant.configured: false`). "Ask AI" answers come from the deterministic writer.
6. **The deployment never reports `lastEvalAt`.** Runtime has to show "Not reported" even after 4 h live. Checked: bootstrap deployment fields.
7. **Journal wording is raw.** Entries like `chat` and `Composer block root: idle → listening` reach the UI as-is. The host `summary` field needs plain sentences.
8. **Examples carry no USD order size, stop or take-profit in `visualGraph`.** Their action node only has `max_hold_ms`, so the cards can't show size or risk.
9. **`strategyToVisualGraph` mislabels EVM pairs.** ETH Pullback (pair `eip155:8453/erc20:…`) shows "EIP155 / EIP155". It splits on the first `:`.
9c. **The host doesn't enforce "one strategy, one run at a time".** The `deployments` table has no uniqueness on the strategy and deploy has no check, so two runs of the same strategy can be created. The app stops the old run before deploying again (App.tsx handleDeploy), but the host should refuse it, or replace the run itself. Different strategies running side by side is allowed.
9b. **Sector policy is empty** (`policy: {}`), so Guardrails has no limits to show.

## UI (app/)

10. **The strategy canvas is a lossy summary** (see the section below). It only draws Signal → When → Do from `strategyToVisualGraph`. Nested `line/if/race/watch/let/set/call` blocks (Scout calls, protection races, state writes) are not drawn.
11. **Ask AI and patching only work on the fields** the 3-node graph exposes.
12. **A strategy column shows only the latest saved version.** The API returns `versionId`/`versionCount` but no list of older versions to open or compare.
13. **Sweep "apply" in the full report** re-patches via the field key. It is untested on strategies whose field isn't in the graph.
14. **The kill switch lift** uses one DELETE per kill. It is not verified against a host with several kills.
15. **Not tested on mobile widths** (the dock moves to the bottom; the canvas is 440 px high).
16. **Dev server.** A Vite dev server on :3000 (not started by me) serves the app. The host on :4848 serves `app/dist`, so the build has to be re-run for 4848.

## Process

17. **No git history before today's snapshot.** The vendored `agentix` folder was not a repo. Commit `4ae0299` is the snapshot, and branch `look-back` keeps it.
18. **Arc's CDP port dropped once mid-session** (Arc restarted). Screenshots fell back to the Chrome DevTools MCP until Arc was back.

## Is the new canvas as strong as the old agentix-full builder? No.

- **Old builder** (`agentix-full/app/src/components/strategy-builder/live-flow.tsx`):
  - draws the **whole strategy tree**, every block with its number (1.5a.2.2·4), kind (wait/let/call/set/if/race/watch) and binding;
  - draws nested groups (IF → THEN, LINE "Manage position", RACE "first wins", WATCH "reactive watch");
  - has Add step, Build/Test/Live tabs, and per-block trace.
- **New canvas:**
  - calls `strategyToVisualGraph` (packages/harness/src/graph.ts), which walks the tree but **collapses it into 3 summary nodes**: signal, trigger (entry/exit rules) and action;
  - I then draw those as 5 fixed cards: Buy when → Buy, Sell when → Sell.

**If ETH Pullback (the screenshot) is loaded in the new UI:**
- It shows a pair card, one "Buy when" card and one "Sell when" card.
- It loses the Scout confirmation call, `resolve_verdict`, the `enter_if_go` branch, the RACE of four exits and the WATCH that bumps `high_water`.
- So it hides most of what makes the strategy readable and safe.

**Fix (proposal):** draw the real tree, using the old builder's layout and the new card style.
- Each block becomes a card in its group.
- Groups are frames.
- The 5-card view stays only as a plain-words "summary" toggle.

Source of truth: `strategy.tree`, not `visualGraph`.
