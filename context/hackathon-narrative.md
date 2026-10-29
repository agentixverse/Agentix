# Agentix hackathon narrative: Kit 11 + Kit 07

Written 2026-10-22. Builds on `deep-validation.md` (root causes RC1–RC11, contracts C1–C7, flows 01–08). Read that first if a code like "C2" or "07 F03" is unfamiliar.

**The two kits:**

- **Kit 11, x402 Business Agents:** "Run three agents from one account. Rebalance limits when supplier costs rise." Setup: funded Metal testnet wallet.
- **Kit 07, Portfolio Lending Agent:** "Collect repayments and size a new advance without breaching a reserve floor."

**The merge in one sentence:** *your account is the bank, your trading agents are the borrowers, and the data and inference they buy are the suppliers.*

---

## 1. The story

You have money. You want several trading agents working it, but you don't trust any of them with all of it, and you don't want to watch them all day.

Agentix gives each agent an **advance**: a credit line from your treasury. The agent spends that advance on two things:

1. **Trades** on a DEX.
2. **Supplies**: price feeds, signals and model inference, which it pays for per call over x402.

When a trade closes in profit, the agent **repays** your treasury first: principal back, then its share of the profit. An agent that repays reliably, and whose profit is more than what it spends on supplies, earns a bigger advance next round. An agent that loses money, or whose suppliers get too expensive, gets its line cut and the money moves to a better agent.

One rule always holds: **the treasury never drops below the reserve floor you set.** No advance, rebalance or supplier payment can break it. If an agent asks for more than the floor allows, the request is cut down or refused, with the arithmetic shown.

One **supervisor** runs this desk. It's the same Agentix supervisor from the beta design, the "admin at a dashboard". It acts as your credit officer. It sizes advances, watches supplier prices and proposes rebalances. When a change goes beyond the terms you approved, it stops and asks you.

**Tagline:** *Agents that borrow from you, pay their own bills, and earn the right to more.*

---

## 2. Why this fits what Agentix already is

The merge doesn't add a new product. It gives the beta architecture a financial story judges can follow.

| Kit asks for | Agentix piece | Already planned? |
|---|---|---|
| Three agents, one account (11) | One **sector** (the account) with three **orbs**, each with its own wallet and blocks | Yes: flow 02 |
| Limits per agent (11) | Per-orb **scope and capability**: what it may spend, sign and trade | Yes: C1 |
| Rebalance when supplier costs rise (11) | Supervisor reads each orb's **net edge** (profit minus supply spend) and proposes moving budget | Supervisor yes (C5, flow 06); net edge is new but small |
| Collect repayments (07) | Profit sweep from orb to treasury, credited only from **host-verified** P&L | P&L cross-check proposed in §3.7; sweep is new |
| Size a new advance (07) | Sizing rule on verified track record | New, but just a pure function |
| Never breach a reserve floor (07) | One invariant checked at the money door, not in the UI | Same pattern as RC1: check at the point of action |
| Funded Metal testnet wallet (11) | A **network/wallet thread** for Metal testnet, next to `paper-net` | Thread model is settled; this is one more thread |
| x402 payments (11) | A **payment thread**: a financial facility entering Agentix, which is the definition of a thread | Fits the thread definition exactly |

Note on lending: Kit 07's lending was on the "after beta" list as an external lending thread. We skip that. The account itself is the lender, so lending becomes **internal capital allocation**, not a DeFi integration. That's much less work and fits Agentix better.

---

## 3. The three agents

Pick strategies that make the supplier-cost story visible. Each orb depends on a supplier, and the suppliers' prices differ a lot.

| Orb | What it does | What it buys over x402 | Cost profile |
|---|---|---|---|
| **Sniffer** | The candle sniffer from the beta test: spots a move, pings the supervisor, enters, arms a stop | Fast candle/price feed, per request | Cheap, frequent |
| **Steady** | Slow rebalancing/DCA between two assets | Oracle price, a few times an hour | Very cheap, rare |
| **Oracle-of-vibes** | Trades on sentiment or news | **Model inference** per signal | Expensive. This is the one whose supplier raises prices in the demo |

The sniffer is the same block as the beta "it works" test. The hackathon demo and the beta test run the same strategy code.

---

## 4. The rules, written plainly

All money values carry asset and decimals (C7). The treasury is one asset (testnet USDC) to keep the demo honest.

**Available to lend**

```
available = treasury_balance − reserve_floor − outstanding_advances − pending_operations
```

`pending_operations` matters. A payment or trade whose result is still unknown (C2's "we don't know yet" state) counts as spent until it's confirmed. That's what stops a timeout from leading to a double spend that breaches the floor.

**Net edge per orb** (over a window, e.g. last 24h or last N closed trades)

```
net_edge = host_verified_realized_pnl − supplier_spend − venue_fees
```

The P&L is the **host's** number, computed from confirmed receipts, not the number the orb or thread reports about itself. In credit terms, review 07 F03 (a grade book overwritten from 5 to 999) is a borrower faking its income to get a bigger loan. The host cross-check stops that.

**Sizing a new advance**

```
cap_from_record = base_line × trust_multiplier
    trust_multiplier grows with: on-time repayments, positive net_edge
    trust_multiplier shrinks with: drawdown, missed repayments, negative net_edge
new_advance = min(requested, cap_from_record, available)
```

A new orb starts at `base_line`. Keep the multiplier a small, explainable table (e.g. 0.5×, 1×, 1.5×, 2×). Judges should be able to check the maths in their head.

**Repayment sweep**

When a position closes and its receipt is confirmed: principal goes back to the treasury first, then profit is split (e.g. 80% treasury / 20% stays as the orb's working buffer). A loss reduces the outstanding advance's recoverable value and lowers the trust multiplier.

**Supplier cost rise → rebalance**

Each orb's supplier spend is tracked per call. When a supplier raises its price:
1. The supervisor recomputes that orb's projected net edge at the new price.
2. If it turns negative, or drops under a threshold, the supervisor proposes one of: cut the line, switch to a cheaper supplier, or slow the call rate.
3. The freed budget is proposed for the orb with the best net edge.
4. **If the new price is above what you approved for that supplier**, the supervisor doesn't act. It pings you: "Oracle-of-vibes' inference went from 0.002 to 0.006 USDC per call. Its edge is now −3 USDC/day. Proposal: cut its line from 200 to 50, move 150 to Sniffer. Approve?"

This is the "ask again if approved terms change" pattern from Kit 09 as well, so it also covers that idea.

---

## 5. The demo, about 5 minutes

| # | What judges see | What it proves |
|---|---|---|
| 1 | Fund the treasury on Metal testnet: 1,000 USDC, reserve floor 400 | Real testnet wallet, real funds |
| 2 | Create three orbs. Each asks for 300. The supervisor gives 200 / 100 / 200 (new-agent lines) and shows `available = 500` left above the floor | Sizing rule, floor respected |
| 3 | Orbs run. A live feed shows each x402 payment: supplier, price, operation ID, confirmed | Agents pay their own bills, per call, with receipts |
| 4 | Sniffer closes a winning trade. Repayment sweeps to the treasury. Its next line grows | Collect repayments, earned trust |
| 5 | We raise the inference supplier's price (we run that supplier). Oracle-of-vibes' net edge goes red | Supplier cost rise |
| 6 | The supervisor pings: cut Oracle-of-vibes, move budget to Sniffer. You approve on your phone | Rebalance limits; human stays in charge when terms change |
| 7 | Steady asks for 600. It gets 250, with the floor maths shown | The floor can't be breached, even by a polite request |
| 8 | **Kill the host in the middle of a supplier payment.** Restart. The payment shows "unknown", then reconciles to "confirmed" once, not paid twice | Money operations survive crashes (C2) |
| 9 | (Optional) Oracle-of-vibes' wallet tries to pay from Sniffer's line. Refused | One agent can't spend another's budget (C1, review 14 F04) |

Steps 8 and 9 are what set this apart from other entries. Most hackathon agents look fine until you pull the plug. Ours keeps its books straight.

---

## 6. What we build: new vs. already on the beta path

**Already on the beta path (no extra cost):**

- Flow 01 Boot, 02 Orbs, 03 Sandbox boundary, 04 Operation ledger, 06 Supervisor, 08 Truthful views
- C1 scope, C2 operations, C5 supervisor, C7 money with units

**New for the hackathon:**

| Piece | Size | Notes |
|---|---|---|
| **Treasury ledger**: advances, repayments, reserve floor invariant | Small | A table plus pure functions. The floor check lives inside the money door, like every RC1 check |
| **Sizing + net-edge functions** | Small | Pure, testable, no I/O |
| **Metal testnet network/wallet thread** | Medium | Depends on Metal's SDK. Must use operation IDs from day one (review 14 F05: no op ID on sends) |
| **x402 payment thread** | Medium | Pays HTTP 402 challenges. Every payment is an operation with an ID, a pending state and a receipt |
| **Mock x402 suppliers** (candle feed, oracle, inference) | Small | We control their price for demo step 5. Use a real x402 endpoint too if one fits |
| **Rebalance proposal as a DecisionRequest** | Small | Uses the C5 supervisor shape; just a new request type |
| **Treasury view** in the app | Medium | Lines, outstanding, available, floor, supplier spend, net edge per orb |

**Not building:** external lending protocols, interest rates, liquidations, multi-asset treasuries, third-party borrowers. Each of those turns a clear story into a fuzzy one.

---

## 7. Where trades happen

Payments need to be real on Metal testnet. Trades have options:

1. **Metal testnet has a DEX:** trade there. Best case.
2. **It doesn't:** trades run on `paper-dex` with live prices, payments and treasury moves are real on Metal testnet. Say this clearly in the pitch. Honest paper trading plus real payments beats a faked "live" trade. RC11 applies to pitches too.

Either way the strategy code is the same, because threads are swappable. That's the beta's core claim, and the demo shows it.

---

## 8. Things to check before committing

1. **What x402 means for this kit.** If it strictly means paying HTTP resources per request, our supplier side fits as is. If the kit also expects agents to *charge* for something, we could expose an orb's signals as an x402 endpoint other orbs buy. Skip that unless it's required.
2. **Does Metal testnet have a DEX** (decides §7)?
3. **Does submitting under Kit 11 allow borrowing Kit 07's idea**, or does Kit 07 need its "request platform access" setup? Plan: submit under **Kit 11**, use Kit 07's credit logic as our own design, and say so.
4. **Judging criteria**: if "uses sponsor tech" weighs heavily, make sure every money movement in the demo visibly goes through Metal.
5. **Deadline vs. flows**: if time is short, cut in this order: step 9 of the demo, then the Steady orb, then the treasury view polish. **Never cut step 8.** It's the proof.

---

## 9. How it maps back to the root causes

The credit-desk framing makes each root cause something a judge can feel.

| Root cause | In credit-desk terms |
|---|---|
| RC1 no check at point of action | An agent spends another agent's credit line |
| RC2 no operation identity / unknown state | A payment times out and gets paid twice, breaching the floor |
| RC4 no single supervisor | Two "credit officers" approve conflicting rebalances |
| RC5 lifecycle strings | A cut line still has spend in flight because "paused" was just a label |
| RC8 no units | USDC repayments added to USDT advances |
| RC11 fake success | "Repaid" shown before the transfer confirmed |
| 07 F03 overwritable grade book | A borrower inflates its income to get a bigger advance |

Fixing these is the beta work anyway. The hackathon gives that work a story and a deadline.
