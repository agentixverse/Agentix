# host-issues-threads (Worker 4), notes

## Step C: e2e/integration files edited for M4 (installEverythingOver after each sector is made)
17 e2e + 1 integration (the Master's count said 16 e2e; permutations-core is the 17th):
1. tests/e2e/agents.test.ts
2. tests/e2e/capabilities.test.ts
3. tests/e2e/compare.test.ts
4. tests/e2e/composer-host.test.ts
5. tests/e2e/deployments.test.ts
6. tests/e2e/door.test.ts
7. tests/e2e/findings.test.ts
8. tests/e2e/limits.test.ts
9. tests/e2e/officer-96b.test.ts
10. tests/e2e/paper.test.ts
11. tests/e2e/parity.test.ts
12. tests/e2e/permutations-core.test.ts
13. tests/e2e/revoke.test.ts
14. tests/e2e/secrets.test.ts
15. tests/e2e/templates.test.ts
16. tests/e2e/tradespace.test.ts
17. tests/e2e/valuation.test.ts
18. tests/integration/indicators.workerd.test.ts
Also edited (shared, reached by many): tests/fixtures/test-host.ts freshSector, tests/fixtures/permutations-harness.ts sectorOn.
C1 = 1-4.

## Step E1: a v2 exit sized `entry.qty` (net, off the lot) on the live door
Red test: host-old/tests/unit/e1-exit-net-qty.test.ts (log context/reports/host-issues-threads/e1-red.log).
- 1.005 x:SOL filled, 0.1% fee in base, books hold net 1.003995; lot 0.001; stop asked qty 1003995 (decimals 6).
- Today: REFUSED, `1003995 isn't a whole number of lot steps of 0.001 on SOL/USDC`. Trigger off tick refused (kept, passes).
- Path: admitStop → admitStopInner (door.ts:508, `asked: true`) → closingTrade (door.ts:423) → spot.fit as "stop" →
  spot.ts:112 `strictQty = as === "open" || asked === true` → onLot strict → Refused.

Where the decision is made: host-old/src/modes/spot.ts:110-119 (`fit`). One owner for exits and entries alike.

Callers that reach it with an exit asked `true`:
- door.ts:423 closingTrade (the one close path) ← door.ts:428 mintClose ← door.ts:383 (admitClose: sells, branch closes, resting exits)
- door.ts:471 admitStopMove's pre-check, and door.ts:508 admitStopInner: `asked === "held" ? "held" : true`
- door.ts:434 admitStop ← trading.ts:546 (the sell owed after a cancel), trading.ts:1517 (stop), trading.ts:1511 admitStopMove (move)
- trading.ts:971 exit placement for resting exits: `asked: held ? "held" : true`
- replay.ts:1042/1145 fits its own way (`false`), not through this path.

Proposed fix (money path, NOT applied):
1. spot.ts fit: `strictQty = as === "open"`; `minimum = as !== "open" ? asked !== false : true` (an exit that will be
   sent must still reach the venue's minimum, as `held` does now); the zero check applies to every asked exit, not only
   `held`. Prices unchanged: strict for an entry and for any exit price the asker wrote (spot rule 8).
   So an exit size is floored onto the lot (never up), entries stay strict, ticks stay strict.
2. "Never above what the trade holds": decideStop already refuses requested > the mission's closable (engine.ts:273),
   but with a requested size door.ts:505/469 do NOT cap to the target trade's own closable (only `held` is capped).
   Proposed: qty = min(requested, closableOfTrade(target)) before the fit, so a multi-trade mission's stop never
   exceeds its own trade (rule 13). Floor after the cap.
3. Tests: E1 red → green (1.003995 → 1.003); entry off lot still refused (existing); exit below min after floor refused
   by name; a requested stop larger than its trade (two trades on one coin) sized to its trade.

Docs draft (NOT applied), docs/reference/laws/door.mdx:
- Rule 4, replace "A price off the tick or a size off a lot step is refused, never rounded." with:
  "For an entry, a price off the tick or a size off a lot step is refused, never rounded. An exit's size is put DOWN
  onto the lot step, never up and never above what its trade holds (rule 13), and refused only if nothing of it is a
  whole lot step or it falls under the minimum; an exit's prices stay refused off the tick."
- Rule 29, rewrite for v2:
  "29. An exit's size is the door's to fit. A strategy writes it from what filled (`entry.qty`, the net base after a fee
  in base) or as a fraction in `close`; the door caps it to its trade's unlocked closable (for a stop in a move, plus
  what the resting stop locked, rule 27; never more than the venue holds, rules 13 to 15), puts it down on the lot
  step inside the transaction (rule 7), refuses a resting sell while a stop rests, and never re-sizes it while it
  rests. A market sell is the whole close (rule 16). A test sizes it the same way. There is no `"held"`."

### E1 addition: price/trigger off the tick
What `strict` controls (host-old/src/modes/spot.ts):
- :45 onLot(i, qty, minimum, strict): floors to the lot (:52); `minimum` refuses under min_qty (:53); `strict` refuses off-lot (:54).
- :59 requireTick: refuses off the tick. :81 onTick → floorTick: MOVES a trigger onto the tick by side.
- :112 strictQty = open || asked===true. :113 strictPrice = open || asked===true || "held". :114 minimum = open || "held".
- :121 a stop: trigger = strictPrice ? requireTick : onTick (moved); a stop_limit's price always requireTick.
- :125 any other exit: prices checked only when strictPrice; with asked false a limit price is NOT checked at all.
Tests (e1-exit-net-qty.test.ts, e1-red.log): live (asked true) refuses an off-tick stop trigger and limit price (pass);
replay's call (asked false) moves 105.005 → 105.01 and passes 111.005 unchanged (2 red). Worker 5's replay.test.ts
"v2 exits: refusals at admission" is the same finding end to end (context/reports/replay-v2/s11.log).

Conflict found: every template's trailing stop is computed: `max(stop, state.high_water - trail_atr * atr)`
(sol-pullback.json:214, sol-mtf-reclaim.json:231, sol-smc-sweep.json:241), and `stop` itself comes from ATR.
A computed trigger is off the tick almost always, and the live door refuses it today (asked true → requireTick).
Docs disagree: door.mdx rule 4 "a price off the tick … is refused, never rounded" vs tool-outputs.mdx:47,
composer/overview.mdx:16, blocks/call.mdx:93 "the Door fits quantities and prices to the tick". Needs a ruling.

## Step E2e: replay reaches live's answers (STOPPED on a ruling)
Fit calls in host-old/src/reflex/replay.ts, each against the live call it mirrors:
- :905 (the `stop` tool's move) → live trading.armStop (:1511/:1517) → admitStopMove/admitStop → closingTrade
  (door.ts:471, :508): `asked` = true for a size, "held" otherwise. Was `false`; now
  `parsed.data.qty !== undefined && !== "held" ? true : "held"`.
- :1116 (resting exit admission) → admitStop (door.ts:508) / admitClose → closingTrade (door.ts:423) with placement
  trading.ts:971 `held ? "held" : true`. Was `false`; now `held ? "held" : true`.
- :1145 (oco legs) `held ? "held" : true`: already live's. Unchanged.
- :1207 (an entry's attached stop) `true`: live sizes a bracket stop as an asked exit. Unchanged.
- :1530 (closeMission's "held" resting sell) `"held"` → live admitClose held (door.ts:336-346). Unchanged.
- :498 `sellable` (qty only, `as: "close"`, default false): the dust floor for a market close; live sends a market
  close with no instrument fit (closingTrade returns before fit, door.ts:422). No price, no minimum: unchanged.
Since E2b/E2c `false` differs from `true` only in skipping the minimum and the zero check.
"held" removal: NOT done. It is still reachable from a v2 file: packages/spec/types/composer.order.ts:10 and
block.ts:10-38 (`Held = "held"`; block.ts:1123 "`\"held\"` for the whole open position"), handled live at
host-old/src/composer/door-bridge.ts:366, :392, :454, :547.
v1 sentence deleted at :1071 and :1174. closeMission's "held" resting sell already sizes to
`m.position - lockedBy(m.id)` (as admitClose), so deleting :1174 can't over-commit.

The ruling needed: replay's numeric exits use per-kind pools (reservedKind), whose comment says a stop and a take
profit are "alternatives", each guarding the whole position. Live's closableOf nets every resting sell as one lock.
One-lock replay (e2e-replay-onelock.diff): Worker 5's 2 over-commit tests go green, but 8 replay unit tests go red,
all because they rest a whole-position stop AND a whole-position take_profit/limit as two orders:
tests/fixtures/strategies/tie-engine.json (t_stop + t_target, both `entry.qty`), and replay-limit-sells (1.0 limit +
1.0 stop). Live refuses the second today. No shipped template does it (each places one stop).
Kept in the tree: pools (marked HELD), fit parity, sentences deleted. Unit files 216/0.
