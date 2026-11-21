# Notes: plan-9.4-revise (owner: Worker 5)

## Now
Milestone: both plans revised, STOP. Zero stale phrases left (grepped). Next action: wait for the manager. Uncommitted: `context/reports/9.4a.md`, `context/reports/9.4c.md`, this file. Open questions: none (no disputed verdicts). Assumption to know: A3's equal/crossing specs are my calls (refused both), see Facts.

## Facts found
Every finding re-checked file:line on this main before revising; all hold, all verdicts confirmed.
- A1: order rule 6 (`docs/reference/composer/blocks/order.mdx:36`), spot rule 7 (`docs/reference/modes/spot/overview.mdx:70`), `requireDeclared` refusal (`host-old/src/trading/door.ts:233`), 6.8a Done-when ("an attached stop is refused on one without brackets", order.6); alternative is "its own order block of that type" (order rule 3). Q5 + take-profit row + point 3 rewritten (refusal stays; TP is its own block, never owed).
- A2: `ours` from postings (reconcile.ts:101-105), `foreign` vs `ours` (:135), lift at :141; "no trade to close" at door.ts:258 / trading.ts:558 (`tradesOf` needs an opening action). Normal fill posts via `post` + `fillLegs` (books.ts; `record` at trading.ts:223; unsolicited at :127). Q6 specifies the one transaction (statement check, opening action `done`, postings, three journal entries incl. `mission.live` `{ fill: seq }` — positions.ts:180).
- A3: `instrumentOf` → `Instrument` (trading.ts:343), `venueQuote` → `Quote | null` (trading.ts:361); `scaled`/`places` at host-old/src/threads/market.ts:6-13; admitStop builds trigger at door.ts:362. Specified: equal refused as no change, on/past price refused (could not rest, would fire at once). Both refused is a plan decision, not a code fact.
- A4: `sellAfterCancel` conditions (trading.ts:251-293: cancels `done` at :284, stops not in flight at :286, `sold()` guard); door rule 27 quoted verbatim in Q1.
- C1: `askedOf` (positions.ts:59) = `moves().amount`; `committedByMission` (door.ts:105-114) adds `heldOfTrade + (askedOf - filledOf)` in base units, and builds `held` by spreading `moves(ticket)`; callers door.ts:314, positions.ts:109/:121, trading.ts:545. Plan keeps askedOf base-only (0n for a spend) and splits base/quote commitments.
- C2: `apply` at trading.ts:153, base check at :166 ("the fill is in X, not Y"); `books.ts` has `post`/`fillLegs`, no `apply`. Resolved the old §7 unknown.
- C3: bridge (:138 throw, :145 qty-only convert, :163 always builds qty, :170 "the order names no qty"); Binance `reportFrom` reads `qty.decimals`/`qty.asset` (binance.js:91/:95) — demo crash for quoteOrderQty; paper `fill` reads `order.qty` (paper-core.js:76-96). All three fixed in Q7/Q8 and the §3 rows.
Old-phrase grep after the edits: 0 stale hits in both plans; one "Revised 2026-11-21" section in each.

## Tries
None. Read-only verification + plan-text revisions. No test run (plans only).

## Helper
Not called. No helper/subagent tool in this session, and none of the seven verdicts was in doubt after checking each cite — the two judgment calls (A3 equal/crossing refused) are stated as plan decisions in the revision, not as code facts.

## Lessons
- A disputed verdict is a STOP, but a forced spec choice must still be written down. A3's "say exactly what happens" cases (equal, crossing) are not in the code; refusing both is the money-safe read and is now explicit in Q2 and the tests.
- "Anchor Q4 there" also fixed the §7 "Not checked" unknown — leaving it would have contradicted the revised plan.
