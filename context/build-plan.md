# Build plan: bring the code to the specs (from 2026-11-02)

This replaces `open-issues.md`. The answers to those issues now live in the specs. This file is
only the order of work and its status, and it is deleted once every line is done.

## How each step is done

1. **Failing tests first.** Each rule the step adds gets a test that fails on the code before it.
2. **Prove the test guards it.** Remove the rule, and its test must fail.
3. **Change behind the existing seam.** The old functions keep their names while their insides
   change, so the 403 tests keep guarding everything else (Fowler's "branch by abstraction").
4. **Ratchet the old style down.** A test counts `as` casts and spelled-out state lists, and the
   count may never rise. Each step replaces the casts in the code it touches.
5. **Everything green:** tests, `tsc`, `state:check`, `docs:check`.
6. **Flip the docs:** the spec's "not built" note becomes "built".
7. **One commit per step.**

## The order, from the root up

```
L0  ground      units and ids · one writer per table · fail points
L1  mechanisms  kill switch · books · reads through one router · valuation · capabilities
L2  processes   the door's checks · statement and reconciliation · the reflex's fixes · compliance officer
L3  edges       MCP gateway · secrets · agx test
L4  flows       07 deployments · 08 truthful views
L5  proof       the deterministic simulator, then the Effect decision
```

### Orders considered, and why this one

| Option | What it costs |
|---|---|
| Books after valuation | the USD limits get written on today's position maths, then rewritten when the books land. **Rejected** |
| Kills after books | the suspense freeze gets raised through today's halts, then moved. **Rejected** |
| Statement before books | there is nothing to reconcile the statement against. **Rejected** |
| Reflex fixes before the read router | the reflex's read path is written twice. **Rejected**: one internal router comes in L1, and the outside MCP endpoint in L3 |
| Kills before types | fine: types reach only 20 money sites, so redoing them is cheap. But putting types first means every new mechanism starts typed. **Types first** |
| Simulator first | mechanisms are still changing shape, so it would churn. **After L2**, when their shapes are fixed |
| Big rewrite | everything breaks at once, with no tests guarding it. **Rejected**: one step at a time, always green |

## Steps

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| 0.1 | **Money carries its asset**: one `Money` type whose arithmetic refuses two assets. Asset ids `type:address`. Branded ids for orb, sector, mission and action | the 20 money sites; `journal`, `door`, `positions`, `trading` | adding two assets throws; an orb id isn't accepted as a mission id (a type test) | every amount in the host is a `Money` |
| 0.2 | **Action ids of 32 characters or fewer** | `door.mint` | an id is at most 32 characters, from a fixed alphabet | — |
| 0.3 | **One writer per table**: a test that maps each table to the one module allowed to write it. The studio stops writing tables: a test is a calculation over the tape that saves only its report, so its scratch database and fake sector, orb and thread go | `studio.ts` and other cross-writers | the ownership test fails on the code as it stands; a test that leaves any row besides its report fails | the test passes, and the studio opens no second database |
| 0.4 | **Named predicates**: `inFlight` and the rest, written once; a spelled-out state list anywhere else fails the ratchet | 8 places | the ratchet | — |
| 0.5 | **Fail points**: named spots in the code a test can switch on to crash, delay or error (as TiKV does) | infrastructure | a crash between a threshold's two halts (the gap left from Flow 05) | the two changes untested so far get tests |
| 1.1 | **The kill switch**: a registry of reasons, three levels and six scopes, with the door asking one function. It replaces the nine halt keys | 7 source files, about 20 test assertions | each rule on the spec page, and every level against every action | the kill switch page reads "built" |
| 1.2 | **The books**: double-entry postings per orb, a trading account per coin, and suspense. Fills post entries; positions and balances are read from the books. `positionOf` and the rest keep their names | `positions`, `trading`, `door`, `reflex`, `scout` | an entry that doesn't balance is refused; a position read from the books equals the old sum of fills, across the fuzzer | the fuzzer's S1–S13 still hold |
| 1.3 | **Reads through one router**: the reflex, scout and managers read thread resources through one host function, scoped to an orb, with fingerprints and no stored bars | `host.ts` readBars, `tape.ts`, `scout.ts` | a decision cites a fingerprint; no bars are stored | the `tape` table holds fingerprints only |
| 1.4 | **Valuation**: any `Money` to USD as of a time, from your price source, refusing when the price is old | new; used by the door and views | no price means refusal; a USDC that slips changes the USD value | — |
| 1.5 | **Capabilities and instruments**: the manifest's `capabilities` parsed; `instruments://` read | `manifest.ts`, paper threads, fault threads | an undeclared order type or side is refused; a size off the lot step is rounded or refused | the install view shows the `account` sentence |
| 2.1 | **The door's checks before a trade, in USD**: limits, instruments, your long-or-short mandate, and threshold rules that can be known before the trade | `door.ts` | the $100 limit stops a 5 ETH trade; a short is refused without both keys | fix 2 closed |
| 2.2 | **The statement and reconciliation's code half**: paper threads answer `statement://orb`; match, suspense, freeze; reduce-only closes capped by the venue's position | `reconcile.ts` replaced; paper and fault threads | an exit on a position the venue already closed sends nothing; a waiting stop no longer blinds the check | fixes 1 and 5 closed |
| 2.3 | **The reflex's fixes**: a stored marker so every closed bar runs in order; same-bar batches; direction from the probe; missions pinned to their version; rules about outcomes run on each fill | `reflex.ts`, migrations | a late timer skips no bar; two strategies on one bar resolve to the earlier signal; a short signal opens a short where allowed | fixes 4, 6, 7, 8 and 9 closed |
| 2.4 | **The compliance officer**: investigates suspense, proposes entries; code verifies; you approve above a size; the daily close | `agents/` | a proposal that doesn't balance is refused; the agent can't lift a kill | the reconciliation page reads "built" |
| 3.1 | **The MCP gateway**: one endpoint for the tradespace, with the router from 1.3 behind it, and the door's commands; `read:orb` for extensions | `api/` | an outside MCP client reads but can't trade except through the door | — |
| 3.2 | **Secrets**: an encrypted store; a panel can write one, nothing can read it back | `sandbox/` | a secret never appears in a response, a log or the journal | — |
| 3.3 | **`agx test`**: the conformance kit, run on the paper and fault threads | new package | each capability's tests | paper threads pass |
| 4.1 | **Flow 07**: deployments fitted, approved, paused and wound down, as a strategy scope on the kill switch; a template states its own values (pairs, interval, size) and fitting fills only what it leaves out, from the scout when on and from you otherwise; a trade you ask for is a one-trade deployment, and `POST /missions` goes | `api/`, `scout.ts`, `commands.ts`; the 18 tests that start missions through `POST /missions` | a trade without a deployment is refused; a one-trade deployment winds down when its mission closes | roadmap |
| 4.2 | **Flow 08**: views in USD, with units, `as_of` and coverage, from the books | | | roadmap |
| 5.1 | **The simulator**: the whole host on a fake clock and fake venues, driven by a seed | | | thousands of seeds checking S1–S13 |
| 5.2 | **Decide on Effect** from what the simulator finds | | | |

The wallet and transfers wait for the first chain thread.

## Where each open issue went

| Issue | Spec | Step |
|---|---|---|
| Limits in USD | [thread spec](../docs/threads/spec.mdx) | 1.4, 2.1 |
| A waiting stop blinds the check | [reconciliation](../docs/threads/reconciliation.mdx) | 2.2 |
| Signals on the same bar | the agents page (to add) | 2.3 |
| Trades the venue makes without us, and the accidental short | reconciliation, thread spec (reduce-only) | 2.2 |
| A manual trade with no strategy | **your choice: require a stop or not** | 2.1 |
| Exit rules pinned | — | 2.3 |
| One kill switch | [kill switch](../docs/threads/kill-switch.mdx) | 1.1 |
| Balance changes with no trade | reconciliation | 2.2, 2.4 |
| Long and short | thread spec | 1.5, 2.1, 2.3 |
| Rules checked after the fact | — | 2.1, 2.3 |
| Bars skipped | — | 2.3 |
| Storing tape | thread spec | 1.3 |
| Transfers and signatures | [wallet](../docs/threads/wallet.mdx) | with the first chain thread |
| Crash testing | — | 0.5, 5.1 |
| Ids too long for Binance | thread spec | 0.2 |
| Connecting to a venue | thread spec: secrets, and the install description | 3.2 |

## Status

| # | State |
|---|---|
| 0.1 | **done.** `Money` and `Amounts` in `src/units/money.ts`; one wire shape, `MoneyWire`; asset names `type:address`; a limit in another asset refuses the trade instead of skipping it. Positions stay plain numbers until the books (1.2) give each one its account. Branded ids come module by module as the ratchet replaces casts, since no bug so far came from swapped ids |
| 0.2 | **done.** Action ids are `act_` and 28 hex characters |
| 0.3 | **done.** `host-old/tests/rules.test.ts` reads each table's owner from the write-ups and fails on any other writer; it failed on 13 writes, 8 of them the studio's. The studio is a calculation over the tape that calls the reflex's own decision functions and writes nothing; its reports are the same as before, to the hash, on six templates. Two writers remain, each named in its owner's write-up until its code moves: the door mints actions, and composition writes boots |
| 0.4–5.2 | not started |
