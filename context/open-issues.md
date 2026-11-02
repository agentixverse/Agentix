# Open issues, permuted (2026-11-02)

Every open item raised so far, tried about ten ways each. "Today" is what the code does now.
"Should" is the rule. A row where they differ is a bug. The verdicts and the cases are in the
chat; this file is the working.

## The roots

Almost every item comes from one of six missing rules:

1. **One source per fact.** A price, the market data, a reason to stop: each has exactly one
   place it comes from.
2. **Every balance change has a cause.** It's either our trade, something the venue did, a
   transfer, or a yield. Anything else is unknown, and unknown halts.
3. **Check at the moment of acting.** A rule that can be known before a trade is checked before
   it. Only rules about outcomes, like losses, run after.
4. **Every open position has an owner and an exit,** fixed when it opened.
5. **Intent is stated, never hard-coded.** The direction, which signal wins.
6. **A thread declares what it can do in `agx.json`.** Hosts, shorting, a connect form, what
   data it serves.

## 1. Limits in USD (root 1, 3)

| Permutation | Today | Should |
|---|---|---|
| Limit $100, buy 5 ETH on ETH/USDC | limit skipped | convert: 5 × ETH/USDC × USDC/USD, refuse if over |
| Pair ETH/BTC | skipped | chain the prices: BTC/USD from the price source |
| Price older than its interval allows | n/a | refuse the trade |
| Price source down | n/a | refuse the trade |
| USDC slips to $0.90 | n/a | the USD value falls with it, because USDC isn't assumed to be $1 |
| Price moves between the check and the fill | n/a | check with a small buffer; record the fill's real USD value |
| A close or a stop | not checked against limits | still not checked: taking risk off is never blocked |
| A position grows in USD as the price rises | n/a | blocks new entries, never force-sells; a threshold can do that |
| A paper sector | n/a | uses the paper venue's prices |
| The price comes from the thread that asks to trade | n/a | the price source is the one you chose, so a lying thread can't shrink its own trade |

## 2. A stop order waiting at the venue blinds the balance check (root 2)

| Permutation | Today | Should |
|---|---|---|
| Stop waiting, nothing filled | the orb is skipped | ask the stop's status in the same read, then check |
| Stop fills during the read | skipped | count the change from actions; retry next beat |
| Stop partly filled | skipped | its fills explain part of the change |
| The venue drops the stop on its own (it expired) | we think it's still waiting | a venue event: the stop becomes `done` with a reason |
| The stop fires while Agentix is off | asked at boot | same |
| A stop waits for a week | no balance check for a week | checked every beat |
| Drift with a stop waiting | hidden | caught |

## 3. Signals on the same bar, and asking you (root 5)

| Permutation | Today | Should |
|---|---|---|
| Two strategies fire on one orb and pair on the same bar, scout on | both judged separately; whichever reaches the door first wins | judged together; the scout picks one |
| Same, scout off | whichever runs first wins: not the earlier signal, as the docs promise | earlier signal wins, every time |
| Different pairs on the same bar | independent | independent |
| One is blocked by the pre-check | the other goes on | the scout sees only the one that passed |
| The scout is slow | each one waits its own 10 s | one deadline for the batch |
| Ask you instead, with a checklist | n/a | you answer within a deadline; silence is a no |
| The host restarts while it waits for you | n/a | dropped as too old, like any signal |

## 4. Trades the venue makes without us (root 2, 4)

| Permutation | Today | Should |
|---|---|---|
| Liquidation closes the position | our record stays open; the exit later sells what you no longer hold | a venue event: the fill is recorded against the mission, `started_by: venue` |
| You close it on the exchange's website | same | same |
| You open a position on the website | invisible to us | the balance check sees it: unknown, so the orb halts |
| Partial liquidation | position overstated | the venue fill is recorded |
| Coin delisted, settled in cash | open forever | a venue event, then the mission closes |
| Futures expire | same | same |
| The exit fires on a position that's gone, on a futures venue | the "sell" can **open a short** | the door refuses a close bigger than the venue's real position |
| Airdrop or fork adds a new coin | the balance check halts | a declared cause |
| The thread can't tell | the balance check halts | same |

## 5. A manual trade with no strategy (root 4)

| Permutation | Today | Should |
|---|---|---|
| `POST /missions` from you | allowed; no automatic exit, only you or its manager | your choice: allow, or require a stop |
| A Buy button in a panel | not built | same rule as yours |
| Starting a mission from chat | not built | same |
| A manual trade while the host is off | stops at the venue still hold | same |
| Its manager | watches, can close or arm a stop | same |
| A strategy's exits attached to it | n/a | optional: pick a strategy, use its exits |

## 6. An open trade's exit rules (root 4)

| Permutation | Today | Should |
|---|---|---|
| You edit the strategy's exit while a trade is open | can't edit yet; when you can, the open trade's exits change, because they're read from the current version | the trade keeps the version it opened with |
| A new template version | same | new trades only |
| You change the trade size | n/a | new trades only |
| You pause the strategy | not built | exits keep running |
| You delete the template | not built | refused while trades use it |
| A restart | exits read from the current version | read from the trade's own version |

## 7. Filling in a strategy's settings with the scout off

| Permutation | Today | Should |
|---|---|---|
| Scout off | you type size, pair and timeframe in `POST /deployments` | same; the brain may suggest |
| Scout on | you type them too | the brain may suggest; you approve |

Not a real question: you fill them in, and the brain helps when it's on.

## 8. One kill switch (root 1)

Every reason to stop anything goes through one feature. A kill has a scope, an effect, a
reason, and a rule for who may lift it.

| Reason | Scope | Effect | Lifted by | Today |
|---|---|---|---|---|
| You press it | any | stop new, or close all | you | `halt` and `force_exit`, separate paths |
| A threshold | sector | as the threshold says | it clears, or you | its own key |
| Trust revoked with a position open | every orb running that thread | stop new; the thread stays up only to close | the last position closing | not built |
| A thread stops answering | orb | stop new | it answers, or a restart | `unhealthy:` |
| A thread can't answer at boot | orb | stop everything, closes included | its actions resolved | `fenced` |
| A thread keeps lying | orb | stop new | a correct answer | `mismatch:` |
| Money moved with no cause | orb | stop new | you accept the balance | `reconcile` |
| A fill for a finished action | orb | stop new | you | `late:` |
| The host is stopping | everything | stop new; closes still go | the next boot | a flag in two places |
| A strategy is wound down | strategy | stop new | — | not built |

What's missing: one table of reasons in the code, each declaring its effect and its lifter;
scopes for a thread, a release and a strategy; and revoking trust.

## 9. Balance changes with no trade (root 2)

| Cause | Today | Should |
|---|---|---|
| Futures funding paid or received | halts | a declared cause from the network thread |
| Interest from lending or savings | halts | same |
| A rebasing token (stETH) | halts | same |
| A deposit you make | halts until you accept | same |
| A withdrawal | halts | same |
| On-chain gas fees | halts after every on-chain trade | the fill includes gas in what it moved |
| Fee rebates | halts | a declared cause |
| Staking rewards | halts | same |
| An airdrop | halts | same |
| Something nobody declares | halts | halts: still the point |

## 10. Long and short (root 5, 6)

| Permutation | Today | Should |
|---|---|---|
| Long on spot | works | works |
| Short on spot | impossible, since "buy" is hard-coded | refused: the venue declares no shorting |
| Short on a futures venue | impossible | allowed when `agx.json` declares it |
| Closing a short | n/a | a buy, through the same door |
| A stop for a short | n/a | above the price |
| P&L for a short | n/a | the sign flips |
| A USD limit on a short | n/a | the same USD value |
| The strategy picks a direction per signal | n/a | the probe returns `long` or `short` |

## 11. Rules checked after the fact (root 3)

| Rule | Can it be known before the trade? | Today | Should |
|---|---|---|---|
| Max open trades | yes | in the door | in the door |
| Max size, max position | yes | in the door | in the door, in USD |
| Pairs allowed | yes | in the door | in the door |
| A threshold's code on counts | yes | every beat, after | before the trade, then re-confirmed at commit |
| Daily loss | no: needs the fill | every beat | every beat is correct |
| Drawdown | no | every beat | same |
| A threshold that crashes | — | halts | halts |

The "impossibility" is only for rules about outcomes, and that's in their nature, not the
design's.

## 12. Bars skipped (root 3)

| Permutation | Today | Should |
|---|---|---|
| A beat runs late by more than one bar | the bar in between is never checked | check every bar closed since the last one |
| The host is off for an hour | entries: too old, correctly dropped | same; exits check the latest bar at once |
| A 1-second bar with a slow thread | bars skipped | every bar checked once its data arrives |
| The tape arrives late | checked when it arrives | same, still blocked as stale |

## 13. Storing tape (root 1)

| Permutation | Today | Should |
|---|---|---|
| A decision cites its data | the bars are stored under a fingerprint | store only the fingerprint; read the bars from the thread |
| A backtest is re-run | reads the thread again | same |
| The venue changes its history | the stored bars disagree with the venue | the fingerprint no longer matches, which says so |
| The venue keeps only 30 days | old bars kept by us | gone, honestly: the fingerprint remains |
| Storage over months | grows forever | stays small |
| Which thread is the source | the trading thread (paper-dex) | your call: the trading thread, or the network thread as the orb's data hub |

## 14. Transfers and signatures

| Permutation | Should |
|---|---|
| Send funds to an address | only to addresses you've allowed; USD limit; you confirm |
| Bridge | same |
| A token approval | exact amount, never unlimited |
| A sign-in message | shown in full; you confirm |
| Which thread may ask | only the orb's network thread |

A later feature. It needs the key store first.

## 15. Untested changes (root: crash testing)

| Gap | Should |
|---|---|
| Crash between two writes | named crash points in the code, triggered by a test |
| An entry partly filled and still waiting | a venue mode that fills half and leaves the rest waiting |
| Any crash state I didn't think of | the simulator, later |

## 16. A connect form for a thread (root 6)

| Permutation | Today | Should |
|---|---|---|
| A thread needs your API key | it starts connecting at once and gives up after 8 tries | `agx.json` declares a connect form; the orb waits for you |
| You never fill it in | n/a | the orb stays `created`, saying why |
| A wrong key | n/a | the connect fails with the venue's reason; you can retry |
| The key is revoked later | n/a | the thread stops answering: a kill, reason "unhealthy" |
| A paper thread | connects at once | same |
