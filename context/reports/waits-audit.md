# Which "Waits on you" are already decided

Read 2026-11-20, main checkout. The build plan was not edited. From step 6.9 on, 42 steps. The decisions table says the docs are already written on the answer shown, so no step waits (`context/build-plan.md:135`). A row below is **answered** when that table gives an answer, or a step records "The Master's ruling". It is **open** when the table says "open", or the wait is not a numbered decision and nothing has recorded an answer.

## Already decided, and the step still names them

These are the holds for nothing. The answer is in the table. The step's line still reads as if it waits.

| Step | Decision | Answered or open | Where | Quoted answer |
|---|---|---|---|---|
| 6.10a | 20 | answered | `context/build-plan.md:157` | "the same money sums and the same refusals from the door, and no more" |
| 6.10a | 30 | answered | `context/build-plan.md:167` | "**Decided 2026-11-15: yes,** as written" |
| 6.10b | 20 | answered | `context/build-plan.md:157` | "the same money sums and the same refusals from the door, and no more" |
| 7.1 | 34 | answered | `context/build-plan.md:171` | "yes, if the spike shows it costs under 10% more time. This replaces decision 18's answer" |
| 7.1 | 18 | answered | `context/build-plan.md:156` | "replaced by decision 34" |
| 7.2a | 31 | answered | `context/build-plan.md:168` | "a fitting's entries carry a new column, `deployment_id`, and the scout's conversation is built from them. A studio request is one turn in the current sector's journal, with `cause` naming your words" |
| 7.2a | 33 | answered | `context/build-plan.md:170` | "120 seconds" |
| 7.2b | 31 | answered | `context/build-plan.md:168` | same as 7.2a's 31 |
| 8.1a | 23 | answered | `context/build-plan.md:160` | "yes" |
| 8.1a | 36 | answered | `context/build-plan.md:172` | "a configured yearly rate, 3% unless you set one, shown with its source on the figure. Never a guessed index" |
| 8.1b | 32 | answered | `context/build-plan.md:169` | "no: only live sectors. Paper money is made up" |
| 9.1 | 37 | answered | `context/build-plan.md:173` | "no profile; in-app notifications for issues and a block's question to you only" |
| 9.2e | 1 | answered | `context/build-plan.md:139` | "**Decided 2026-11-12: yes,** with the fifteen changes in `context/reports/6.1a.md`" |
| 9.2e | 42 | answered | `context/build-plan.md:178` | "**Decided 2026-11-15 (you):** Agentix never snaps a value you wrote." |
| 9.4a | 2 | answered | `context/build-plan.md:140` | "**Decided 2026-11-12: yes, with attachments on buys only and oco as a sell,**" |
| 9.6a | 22 | answered | `context/build-plan.md:159` | "the middle, with a 1% margin" |
| 9.6b | 22 | answered | `context/build-plan.md:159` | "the middle, with a 1% margin" |
| 9.6b | 24 | answered | `context/build-plan.md:161` | "it ships" |
| 12.3a | 25 | answered | `context/build-plan.md:162` | "only you" |
| 12.4c | 37 | answered | `context/build-plan.md:173` | "no profile; in-app notifications for issues and a block's question to you only" |
| 13.2 | 21 | answered | `context/build-plan.md:158` | "J, a host name per panel: yes, since the frame needs one (thread UI plan, J). K and C to I: \"not at first\"" |

The step lines that still wait, quoted:

- 6.10a, `context/build-plan.md:930`: "Decisions 20 and 30."
- 6.10b, `:964`: "Decision 20."
- 7.1, `:1012`: "Decision 34, which replaces decision 18's answer."
- 7.2a, `:1059`: "Decision 31 (whose journal holds a fitting), decision 33 (the 120-second limit)."
- 7.2b, `:1096`: "Decision 31."
- 8.1a, `:1170`: "Decision 23 (unchanged), decision 36 (the inflation figure)."
- 8.1b, `:1206`: "Decision 32."
- 9.1, `:1314`: "Decision 37: with one user and one token, is there a profile at all, and which notifications exist inside the app?" The same step's Do list still says the page waits on it (`:1311`).
- 9.2e, `:1499`: "Decision 1 (the strategy file's shape), since the studio draws it, and decision 42 (the tick by each price field)."
- 9.4a, `:1573`: "Decision 2 (the spot order's shape)."
- 9.6a, `:1703`: "Decision 22 (limits at the middle of the quote or at the ask) is decided from the thirty fills." The table has already answered the middle. The thirty fills are this step's measurement. `docs/reference/modes/spot/order-types/market.mdx:33` already says "A USD limit measures it at the middle of the quote, 1% high."
- 9.6b, `:1733`: "Decisions 22 and 24, and the account stream decision." 22 and 24 are answered. The account stream is open, below. The feature table still owes decision 24 (`context/build-plan.md:2612`: "Whether a testnet thread ships to everyone, or moves to the store").
- 12.3a, `:2193`: "Decision 25 (who may move money between orbs)." The docs already say only the door calls `transfer`, and the user allows the destination: `docs/reference/threads/kit/overview.mdx:42` "Tools that move money are never handed to an agent." `docs/reference/threads/tools/transfer.mdx:44` "The door checks the destination against those the user has allowed."
- 12.4c, `:2287`: "Decision 37 (which notifications exist), and approving the page." 37 is answered. Approving the page is open, below. The finished shape already uses 37 (`:2279`: "an issue opening and a block asking you, as decision 37 has it").
- 13.2, `:2389`: "Decision 21 (J, a host name per panel; K, WebKit; and C to I)." The thread UI plan records the same answers: J recommended yes (`docs/project/thread-ui-plan.mdx:354`), K "Don't show panels there" (`:355`), C to I "Not at first" (`:347-353`).

Decision 34's answer is a condition the step's own spike checks ("under 10% more time"). That is not a question sitting in front of 7.1.

## The step already says the decision is settled

| Step | Line | Quoted line |
|---|---|---|
| 8.2a | `context/build-plan.md:1241` | "Nothing: decision 48 settled it." |
| 8.2b | `:1268` | "Nothing: decision 48 settled it." |
| 9.2a | `:1354` | "Nothing new. Decision 26 (a strategy with no question uses no model) means no reflection is written without a model, as above." |
| 9.2c | `:1423` | "Nothing: decision 38 settles it. The officer's one setting is its model budget, 200 model calls a day per sector, which you change on the agents screen." |
| 9.2d | `:1455` | "Nothing: decision 39 settles it. The app asks first." |
| 12.1 | `:2159` | "Which mode, when the need comes. Decision 49 is settled: an orb has no `funding` setting." |

Decision 48's answer, `context/build-plan.md:184`: "**Decided: yes.** Each order is measured against its expectations, and what the scout changed is a test you ask for." Decision 26, `:163`: "**Decided 2026-11-15: yes,** as written." Decision 38, `:174`: "its model budget only: 200 model calls a day per sector, which you change." Decision 39, `:175`: "yes." Decision 49, `:185`: "**Decided: yes.** The venue says what an account can hold; the books name each amount's source; a thread may call any API."

The two "Master's ruling" lines in the plan are finished shapes, not waits. 6.9b's wait is "Nothing" (`:882`); its shape is "The Master's ruling (2026-11-20)" (`:862`). 9.4c's wait is "Nothing" (`:1633`); its shape is "The Master's ruling (2026-11-20), law B" (`:1617`).

## Steps whose wait is "Nothing"

No decision named. `context/build-plan.md`: 6.9 `:848`, 6.9b `:882`, 7.3 `:1128`, 9.2b `:1388`, 9.3 `:1536`, 9.4b `:1605`, 9.4c `:1633`, 9.5 `:1663`, 10.1b `:1807`, 10.1c `:1842`, 10.1d `:1881`, 10.2 `:1925`, 11.1a `:1964`, 11.1b `:2005`, 11.1c `:2044`, 11.3 `:2119`, 12.3b `:2221`, 13.1 `:2353` ("Nothing; 13.1 needs nothing"), 13.3 `:2415`, 13.4 `:2443`, 13.5 `:2471`, 13.6 `:2504`, 13.7 `:2535`.

## Really open

1. **Decision 47.** Is the final host one Rust process? The table says "open" (`context/build-plan.md:183`: "open. [The future shape](future-shape.md) argues yes, for one tradespace per VM in 500 MB"). It blocks 10.1a (`:1776`: "Decision 47 (whether the final host is one Rust process), since it decides some destinations."). `context/future-shape.md:5` says nothing in phases 6 to 9 waits on it, and it decides how phase 10 moves the code. `:28`: "The host is one process, and never starts another."

2. **The account stream.** Not a numbered decision. 9.6b's wait names it (`:1733`), and the step is what writes it (`:1719`: "A written decision on the account stream in `docs/project/decisions.mdx`, with 9.6a's numbers."). `docs/project/decisions.mdx` has rows A–O only (`:11-25`); no account-stream row. `context/build-plan.md:2624`: "A user-data stream | the old route is gone. Decide from 9.6a's numbers | 9.6b." Today the statement is a poll: `docs/reference/threads/rooms/statement.mdx:8` "Published on the kit by `binance-testnet` on `clock.5s`." This waits on 9.6a's numbers, not on a decision already made. 22 and 24, named in the same sentence, do not.

3. **Whether the host uses Effect.** 11.2, `:2087`: "The decision itself is yours; this step brings it to you with the numbers." Not in the decisions table. `docs/project/decisions.mdx` has no Effect row. `context/reports/11.2.md:85`: "The decision goes to the Master with the four-kind counts once 11.1a to 11.1c have run." It blocks 11.2's own outcome, and step 12.6 only if the answer is yes (`context/build-plan.md:2065`).

4. **Which mode 12.1 builds.** `:2159`: "Which mode, when the need comes." `docs/modes/overview.mdx:10`: "**Built today is `spot`, as `[base, quote]`.** The other modes below are specs, so Agentix refuses them everywhere." Decision 49, named in the same sentence, is settled. Nothing names the mode.

5. **Approving `together.mdx`.** 12.4a, `:2247`. The page is not in the tree. `docs/concepts/strategies.mdx:47`: "`together`, a group of its own, not built (build plan 12.4a). That plan decides what happens when one side fills and the other doesn't." The approval is of a page this step writes (`:2244`).

6. **Approving the two block pages.** 12.4b, `:2267`. `docs/reference/composer/blocks/` has overview, order, logic and listen only. The pages are this step's (`:2259`).

7. **Approving `notifications.mdx`.** 12.4c, `:2287`, the second half. The page is not in the tree. Which notifications exist is decision 37, already answered (`:173`).

8. **Approving the three answers in `trust.mdx`.** 12.5, `:2316`. The page's scan step does not say when a model runs, what a wrong model does, or who runs it (`docs/reference/threads/trust.mdx:14`: "Every release is scanned before the trust prompt, and again on every update. … The report says what it didn't check. **Built so far:** eval, `new Function`, dynamic imports and addresses."). `docs/reference/threads/bindings/secrets.mdx:6`: "a model review of threads is build plan 12.5." The three answers are "this step's proposal to you" (`context/build-plan.md:2302`).

9. **6.7c's D1 to D6**, from the report, not from the step. The step's wait is "Nothing" (`context/build-plan.md:391`). `context/reports/6.7c.md:9`: "6.7c is not \"Waits on you: Nothing\". Six decisions (D1 to D6) change what the states mean, and the owner or you need to make them before the step starts." They are not in the decisions table, and no "Master's ruling" records them. The docs still disagree: `docs/reference/laws/door.mdx:56` "The mission is open and the action belongs to it." `docs/reference/laws/state-machine.mdx:144` "An open mission is one that is `live` or `closing`." Read together, an exploration's first trade is refused.

## Step plans that say they wait, or that something goes to the Master

| Report | What it says | Answered or open | Where |
|---|---|---|---|
| `context/reports/9.1.md:104` | "Decision 37 … goes to the Master in the next batch." | answered, later in the same file | `:117`: "Decision 37 is already decided (`build-plan.md:173`): no profile; in-app notifications for issues and a block's question to you only … Nothing goes to the Master." |
| `context/reports/11.2.md:85` | "The decision goes to the Master with the four-kind counts once 11.1a to 11.1c have run." | open | Not in the decisions table. See open item 3. |
| `context/reports/9.6b.md:27` | Quotes 9.6b's wait, and says decision 24 is "Decided by the Master with the 9.4a–9.6a evidence in hand" and recorded in `decisions.mdx`. | 24 is answered in the table (`build-plan.md:161`: "it ships"). The `decisions.mdx` row the plan describes is not there (`docs/project/decisions.mdx:11-25` is A–O only). | The table, not a ruling in the step. |
| `context/reports/9.6a.md:48` | Points at decision 22's wait. | answered | `build-plan.md:159`. |
| `context/reports/9.6a.md:62` and `:99` | A number the testnet contradicts, and Q4's threshold, go to the Master with the measured gaps. | open | Those measurements are the step. No ruling recorded. |
| `context/reports/9.4a.md:92` | "This plan goes to the Master for review before any milestone is built." | open as a review gate | Q1–Q6 are accepted in the same file (`:91`). The 9.4a step has no "Master's ruling" line. Decision 2, which the step waits on, is answered (`build-plan.md:140`). |
| `context/reports/9.4c.md:92` | "This plan goes to the Master with 9.4a before any milestone is built." | the law is answered; the review gate is the same open one as 9.4a | Law B is "The Master's ruling (2026-11-20)" at `context/build-plan.md:1617`. |
| `context/reports/6.8a.md:11` | "6.8a is not \"Waits on you: Nothing\"." Eight questions. | answered | `:166`: "Q1–Q8: the recommended defaults are taken as written." Decisions 2, 28 and 42 were already in the table. |
| `context/reports/6.7c.md:9` | The owner needs D1 to D6 before the step starts. | open | See open item 9. |
| `context/reports/6.6b.md:178` | Says 6.6b's wait now cites decision 50. | not a wait | Decision 50 is decided (`build-plan.md:186`). The step is before 6.9. |
| `context/reports/plan-review-2026-11-12.md` | Many "Waits on you" rows against a "Blocks" column and old line numbers. | not current | Today's table column is "Used by" (`build-plan.md:137`). The line numbers in that review do not match today's waits. |

`context/reports/6.3c.md` says "Waits on the manager" about wasm imports. That step is built and before 6.9, and the phrase is not one of the three. Left out.
