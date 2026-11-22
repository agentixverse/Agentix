# Docs drift audit: reference laws and composer reference

**Audited 2026-11-21 against `main` at `57ff7a7`.** Scope: `docs/reference/laws/*.mdx`,
`docs/reference/composer/*.mdx`, `docs/reference/composer/blocks/*.mdx`. Read-only: no page
edited. Money path first (door, state machine, kill switch, reconciliation). Every claim
carries a file:line read today.

**How I read:** laws against `host-old/src` (door, engine, positions, trading, kills,
machines, reconcile, composition/host, api) and migrations. Composer pages against
`packages/composer/src/*.rs` and `packages/spec/cases/*.json` (the executable spec cases
each Note names), with deeper behavioural spot-checks on the money-adjacent rules
(stops, close retry, unknown-entry hold, door refusal). "Waits on step N" per the build
plan's own "Finished shape" where a step's name appears in the page's Note.

## Drift, ranked (money first)

Numbered to allow replies. Each fix is one line unless the drift is structural; "Doc" or
"Code" says which side is wrong where tellable.

1. **`docs/reference/laws/reconciliation.mdx:87`** — "No statement for 3 minutes | The orb
   is **unverified**: no new risk, and only closes the user starts." The host declares
   silence at `(SILENT_RECHECKS=3 × max(recheckMs, STATEMENT_EVERY_MS))` =
   `host-old/src/composition/host.ts:89,91,312,351` — `max(5s, 1s) × 3` = 15 s, and
   `noticeSilence` (`host-old/src/reflex/reconcile.ts:270`) raises `no_statement`. **Doc
   wrong.** Fix: `No statement for 15 seconds | The orb is **unverified**: ...`.
   (A reader could misjudge how long an unpriced account may run; money-adjacent.)
2. **`docs/reference/composer/overview.mdx:13`** — "The venue's word reaches the composer
   as a `gone` notice: the ask the stop was placed under, and whether Agentix cancelled it
   **(the host sends it, 6.8a)**." 6.8a landed; the host never sends one — the composer is
   fed `gone: vec![]` with the comment "none until it sends them, so the default holds"
   (`packages/composer/src/cycle.rs:1010-1012`); nothing emitting stop-gone in
   `host-old/src`. So the whole rule ("A stop that goes missing is placed again") is
   unbuilt on the host side. **Doc wrong** (parenthetical claims a landed step did it).
   Fix: drop "(the host sends it, 6.8a)" and mark the send as unbuilt, e.g. "the host
   must send it" — or build it. A missing stop is never replaced today (unprotected
   position money-wise).
3. **`docs/reference/composer/data-plane.mdx:15`** (rule 4) — "A fill no ask made, such as
   a kill's close or a sale on the venue's own site, still arrives on the trade connection."
   Post-6.8a an unmatching report is journaled (`fill.not_applied`,
   `host-old/src/trading/trading.ts`, `reported()`) and "nothing is counted" — the door
   asks nothing more, and nothing arrives on the trade connection; it shows in the journal
   (the scout listens for it: `host-old/src/agents/scout.ts:18-20`). **Doc stale.**
   Fix: "…still arrives as a journal entry (`fill.not_applied`): nothing is counted until
   the world matches." (Composer cannot learn of a venue-side sell through its connection.)
4. **`docs/reference/laws/policy.mdx:28`** Fields row "`model_calls_per_day` | each agent
   role's model budget in this sector, 200 by default … The agents screen changes it." No
   build owns this field yet; it is the agents-screen step's (`context/build-plan.md:1408`,
   the model budget over `PUT /sectors/:id/policy`). The page's Note flags 8.1b for
   `reserve_floor_usd` + tradespace layer but not this row. **Doc presents an unbuilt
   field as built.** Fix: add "… Agents screen, part of 9.2" to the row or to the Note,
   e.g. "The model budget is 9.2 screens'."
5. **`docs/reference/composer/agent-channel.mdx:46-55`** — "What the scout asks the door:
   `close(part)`, `arm_stop(trigger_price)` … They go through the door's checks like any
   action." No host path exists: the mission scout is read-only ("You have no direct door
   call" — `host-old/src/agents/scout.ts:28-31`), and nothing in `host-old/src` takes a
   scout ask to `close`/`arm_stop` (grep: no `arm_stop` call outside engine). The Note's
   "handing the messages across and the tools back is 6.8b's" doesn't cover it, and
   6.8b landed. **Doc over-promises**; an agent believes it can close while it can't.
   Fix: mark the table "Not built: no step builds scout→door asks yet" — decision work
   for the manager (which step builds it).
6. **`docs/reference/laws/kill-switch.mdx:74-75`** registry rows "A threshold whose level is
   `reduce`/`flatten` | the host | **where the threshold sits: the tradespace, a sector, an
   orb or a deployment**". The registry confines both to `scopes: ["sector"]`
   (`host-old/src/trading/kills.ts:28-31`). **Doc over-broad.** Fix: "the sector the
   threshold sits on".
7. **`docs/reference/laws/schema.mdx:26`** — "`scouts` | one per mission: its state, and the
   journal `seq` it has read to." The table is `managers` (`migrations.ts:296-302`;
   `seen_seq` = where it read the journal to); no `scouts` table exists. **Doc wrong.**
   Fix: rename the row to `managers`.
8. **`docs/reference/laws/schema.mdx:35`** — "`memory.db` | built today, and going in 6.7a
   to 6.7d: the scout's memory, kept by Mastra. The scout's memory is the journal." No
   `memory.db` file and no Mastra store remain ("the scout remembers through its journal,
   and Mastra is gone" — `9b9804c`; reads use the journal,
   `host-old/src/agents/reads.ts`); the file row is fiction. **Doc wrong.** Fix: delete
   the row, or say "a file the scout's journal replaces".
9. **`docs/reference/composer/codes.mdx:22`** — "`tree.too_deep` | A block or group sits
   deeper than 12 levels". The check is `MAX_DEPTH = 16` (`packages/composer/src/check.rs:28`),
   and `docs/reference/composer/blocks/overview.mdx:120` agrees with the code (16).
   **Doc wrong** (internal 12 vs 16 conflict). Fix: 12 → 16.
10. **`docs/reference/composer/connections.mdx:8`** Note — "…`range` goes. Built in 6.7e.
    Until then the composer still reads `latest` and `range`." 6.7e landed
    ("6.7e's composer part (three names)" `2c7bc62`): the composer hands blocks
    `{body, as_of, age}` (`packages/composer/src/connection.rs:161`), `last` is required
    (`check`: `connection.bad_room_max`, `connection.rs:534`), and `latest`/`range` read
    nowhere. **Doc stale.** Fix: strike "Until then the composer still reads `latest` and
    `range`."
11. **`docs/reference/composer/cel.mdx:6`** Note — same stale clause as 10 ("not built yet:
    a connection's names are `body` … Built in 6.7e"). Body/as_of/age and the removal of
    `range` are built (6.7e landed). Fix: drop "not built yet … Built in 6.7e", keep as built.
12. **`docs/reference/composer/strategy-file.mdx:11`** Note — "not built yet: a room
    connection names `last`, required with no default … Built in 6.7e" (6.7e landed;
    `connection.bad_room_max` enforces it). Same fix as 11.
13. **`docs/reference/composer/selectors.mdx:6`** Note — "Not built: the scout's `select`
    (6.7d), and a mission's live snapshot (6.6a)." Both built: the scout tools
    (`select`/`read`/`fill`/`set`, `host-old/src/agents/scout.ts:161-164`) in 6.7d; the
    pass's view is runtime rule 3 (built 6.6a). **Doc stale.** Fix: strike both as built.
14. **`docs/reference/composer/runtime.mdx:15`** Note — "The composer-side events of overview
    rules 11, 13, 14 and 18 … are built against synthetic events; the host sends the real
    ones in 6.7d, 6.8a and 6.8b." 6.7d/6.8a/6.8b all landed — except the rule-13 `gone`
    send (drift 2). Fix: state that the real ones are sent except the `gone` notice, which
    the host doesn't send yet.
15. **`docs/reference/composer/runtime.mdx:12`** rule 12 parenthetical — "(The rooms page's
    listener rules 3 and 4 still bind other listeners, such as reconciliation, **until
    6.8c**.)" 6.8c landed; the parenthetical is past tense. Fix: delete it.
16. **`docs/reference/composer/missions.mdx:6`** Note — "One mission is still one trade
    until 6.8a and 6.9" and "The schedule is 6.8b's." 6.8a landed (a mission holds
    several trades: `decideEntry`, `MissionView.tradesInMission`, `host-old/src/trading/engine.ts:191`;
    states diagram already says so), and the schedule exists (`host-old/src/composer/schedule.ts`).
    **Doc stale.** Fix: strike both clauses.
17. **Stale-words follow-up (not drifts — cosmetic batch):** `docs/concepts/` + `docs/project/`
    pages outside scope still say "the scout reflex"/"the live reflex" in spots
    (e.g. `docs/concepts/strategies.mdx`, `docs/concepts/composer.mdx` Notes covered by
    6.8c-docs; a few summaries while landing remain prose-only). Found while auditing;
    fixing is outside this card's scope (`docs/reference/**` only).

## Waits on step N (not drift)

- `laws/valuation.mdx` rules 1–7 + Figures + Routes — Note: "The views below are build plan
  8.1a." Waits on **8.1a** (the USD-valuation per amount is built, `valuation` in
  `build history 1.4`; routes partially present, e.g. `POST /sectors/:id/value`,
  `host-old/src/api/server.ts:379`).
- `laws/policy.mdx` rule 3 + Fields row `reserve_floor_usd` + tradespace layer rows —
  Note says 8.1b. Waits on **8.1b**.
- `composer/expectations.mdx` rules 1–13 — Note: "Settled, not built. Build plan 8.2a for
  rules 1 to 11, 8.2b for rules 12 and 13." Waits on **8.2a/8.2b**.
- `composer/overview.mdx` rule 10 ("Open: what makes data stale has no measured basis
  yet") — waits on **9.6a** per the rule's own text.
- `composer/strategy-file.mdx` rules 11–13 (scout proposals `template.proposed`, approval,
  copy), and `composer/deployments.mdx` rule 6 (upgrade) — Note: "Build plan 7.2b",
  "7.3". Waits on **7.2b/7.3**.
- `composer/deployments.mdx` rules 3–4 ("fitting", values from the scout) — Note: "fitting
  and values from the scout, 7.2a" but rule states values are checked/hashed — partially
  built today via 6.4b scout fills (`host-old/src/composer/surface.ts`) + 2.4b/4.1a;
  fitting (matching a deployed version to the newest template version) is 7.2's, state
  name exists (`machines.ts:deploymentMachine`). Waits on **7.2a** part.
- `composer/agent-channel.mdx` rule 10 (`asks_user` / `user.answered`) — Note: "A block
  that asks you (rule 10) is 9.5's." Waits on **9.5**.
- `laws/schema.mdx` rule 4 ("written as a daily journal entry") + the Note ("Until build
  plan 6.9, a deployment has one orb…") — schema Note marks lanes 6.9. Rule 4 waits on
  **8.1a** (daily `reconcile.day_closed`, `host-old/src/reflex/adjustments.ts:371`, exists
  but is the reconciler's, not the portfolio's).
- `composer/overview.mdx` rules 20–21 — Note: "rules 20 and 21 are 6.10a and 6.10b."
- `laws/door.mdx` rule 12 ("the key store signs only for an action the door has admitted")
  — transfers/signatures wait on **12.3a** (Note says so).

## Counts

- Drifts: 16 (drift 17 is cosmetic and out of scope). More than 40? No.
- Waits: 10 groups above.
- Matches: everything else in scope. Per-page verdict rows follow.

## Verdicts per page

### Laws — money path

**`docs/reference/laws/door.mdx`** (actions' diagram + rules 1–28)
Built (6.8a trades/signatures aside — see Waits): rule 8 action id minted in the
transaction before send (`host-old/src/trading/door.ts:211`); no unapproved action is
sent nor its retry re-sends (idempotent ids, `door.ts` refuse on `requested` id reuse);
rule 4 kind/access — `decide` ordering rebuilt from the DB (`door.ts:117-153`
`sectorFacts`/orb-sectors); rule 5 cap checks — `engine.ts:policy()`; rule 3 mission
gates (`engine.ts:190,206` — entry: `exploring/live`; close: `live/closing`);
rule 13 close sizing ≤ held minus in-flight and ≤ statement, FIFO per trade
(`trading.ts:485-530` `closeFit`/`closeFits`/`sendCloses`, incl. rule 14 venue
statement = min(book, statement) and rule 15 nothing-sent-if-already-flat); rule 16
dust on fit=0 journaled `position.dust` (`trading.ts:509-513`); rules 17–26 state
machine — boot: `requested→failed`, `sent→unknown` (write-off via the user's `write_off`
route, journaled), `unknown/resting` re-asked (`host-old/src/trading/trading.ts:718-726`
boot passage, `unknownAction`/`driveClosing`); rule 23 final-fill journaled + `reduce`
kill (`fill_for_final`, `kills.ts:51`); rule 27 move-stop pair: refuse the new unless the
cancel is `done` and no other stop resting/in-flight and position still held
(`trading.ts:251-293` `sellAfterCancel`); rule 28 (9.4a) waits, per its own text.
Rules 1–28 match the code.

**`docs/reference/laws/state-machine.mdx`**
Rules (1–3 are the state-storage axiom: machines + `ACTION_IN_FLIGHT`
(`machines.ts:63`), `MISSION_HOLDING/ENTERABLE/CLOSABLE` (79-83)), the deployment
machine's six states (`machines.ts`: fitting/awaiting_approval/deployed/paused/winding_down/stopped —
matches schema docs), boot steps 1–7 (verified against `trading.ts:718-726`,
`positions.ts:129-155`, `kills.ts`, D5's reordered steps 4/5 — they stand). All match,
incl. D1–D6's three edits (enterable/holding/closing vocabulary, partial-close
distinctions, no-flight gate on pauses/restarts/archiving).

**`docs/reference/laws/kill-switch.mdx`**
Rule 1 one way in (door creates every action); rule 2 strongest-wins (scope resolution);
rules 3–5 lifting (registry `lifter`, `kills.ts:20-60`); rule 6 raising always allowed
(`raiseKill` guards only duplicates); rule 7 agents stop but never flatten/lift
(`AGENTS`, `kills.ts:71`); rule 8 survives restart (journal entries); rule 9 protective
stops (`decideClose` never cancels a guarding stop on `reduce`);
registry rows match the code's `REASONS` except the threshold scope wording (drift 6)
and the host-stopping row, which the Note defers to 10.1b and the code's registry
matches (no `host_stopping` reason yet).

**`docs/reference/laws/reconciliation.mdx`**
Counter/parties (`counterAccount` external at `reconcile.ts:27`), statement lines,
per-account matching (first-look external `reconcile.ts:181-185`, `ours` from postings
`:101-105`, foreign vs ours `:135`, "lift when the position is gone" `:141` matches the
state-machine note), suspense, `POST /orbs/:id/accept_balances` (`api/server.ts:286`),
`outside_care` (`api/server.ts:297`), `dismiss` (`api/server.ts:334`),
`noticeSilence` kill + route (except the 15s/3-minutes number, drift 1), daily closes
(`reconcile.day_closed` from `closeDay`, `adjustments.ts:371`). All match except drift 1.

**`docs/reference/laws/policy.mdx`**
Rule 1 layers pass (`decide` order via `OrbView.rules`); rule 2 USD limits at 8 places
(`policy()` in engine says "Policy limits are in USD"); rule 4 closes never refused by
limits (`decideClose` separate from `decideEntry` policy refusals); rule 7 tests price
from history (`backtest-impl.ts` imports `decideStart`/`decideClose` from
`trading/engine` and values from market history); rule 8 expectations aren't limits
(door never refuses for them); rule 9 UTC day (`dayOf`). Rule 3/floor + tradespace
(.5/.6) wait on 8.1b (Note present). Drift 4 (model_calls_per_day row) only.

**`docs/reference/laws/schema.mdx`**
Table list verified against `migrations.ts` CREATE TABLEs (boots/users/sectors/orbs/thread_registry/threads/thread_storage/deployments/missions/journal/actions/templates/template_versions/tests/adjustments/issues/postings/secrets/thread_store/sector/orb/positions), `jobs.db` exists (`composition/host.ts:214`), `releases/<hash>/` + `sandboxes/` + `briefs` (removed in 0033 — `migrations.ts:895-899`) all true. Drifts 7–8 (`scouts`→`managers`, `memory.db`). Note ("until 6.9, a deployment has one orb…") stands (the note is forward-looking).

**`docs/reference/laws/valuation.mdx`** — rules 1–7 wait (see Waits).

**`docs/reference/laws/permutations.mdx`** — test-enforced: `host-old/tests/permutations.test.ts`
reads the mdx and runs every cell against a real host; cannot drift without breaking
`bun run test`. Still true today.

### Composer reference

**`composer/overview.mdx`** — rules 1–21 are the load-bearing spec; verdicts: rule 2
bindings granted from `packages/composer/agx.json` alone (`composer-spawn.ts:17-22`
allowlist incl. `agentix:agent`; any other binding name throws), wasm/workerd spawn
(`composer-worker.ts`); rule 6 many trades per run (door caps, mission ids);
rule 7 entry-needs-stop check (runtime rules' table, 6.6a: entry refused for each coin
no stop covers — `check.rs` + runtime matches); rule 8 close ≤ held (door rules 13–14)
and several stops on one coin never lock more than held (door rule 27); rule 9 unknown
hold including the door refusing a new entry on a coin while an open is unknown
(`engine.ts:191`, `composer rule 9, copied to the door`); rule 10 waits 9.6a (marked
Open); rule 11 can't-say journaled `block.cant_say` with missing/error detail (the
`block.cant_say` journal entry in round-robin runner, `host-old/src/composer/runtime.ts`
agent handler journals `block.*` entries: `alreadyJournaled` + append); rule 12 stop
coverage (incl. `stop_loss` attachment covers all its coins and a sell-stop matching,
the run-time hold, the no_stop report — unbuilt `gone` is drift 2); rule 13 drift;
rule 14 paused state reaches composer each cycle (6.8b — `e2f48a8` "the deployment's
state reaches the composer" landed); rule 15 late scout is a no (agent-channel rule 2);
rule 16 bound; rule 17 ask carries a catch (6.4b/6.4c checks — `check.rs` `ask.missing`/
`ask.unexpected`, `codes.mdx` request); rule 18 errors climb (scout may close/reduce
ranked drift 5, message routing via agent binding, `tick` delivers with timeout); rule
19 close retry 30s ×3 then `close_failed` kill + issue (`runtime.ts:288-310`);
rules 20–21 waits 6.10a/b (marked). All match except 2 and 5.

**`composer/runtime.mdx`** — Note except drifts 14–15; fields table matches
`cycle.rs` semantics (mailbox, held messages, held answers, snapshot, tree per
mission); events table matches shapes (`composer.event.schema.json` — the composer
interface described in the Page is accurate, including `scout_state`/`deployment`
sharing per-event semantics); asks/answers shape (answer `refused|'commit_too_large'` at
`WRITE_LIMIT`=128 MiB, `cycle.rs:299`, `commit_bytes` trace cap via `commit-limit`;
`withEvent` the gather's event id is 6.8b `5c09d2b`); rules 1–17 spot-verified: rule 1
seven steps, rule 3 snapshot, rule 4 set visibility, rule 8 ask id hash of mission/
block/event/try (exact), rule 11 clock deadline ~2.5 s worst case, rule 12 newest-is-
truth, rule 16 `deadline: 2 s` default (connection default), rule 17 128 MiB write
refused-by-name. Cases tables (runtime-cycle/asks, guards, checks, visibility) match the
spec cases' names and outcomes. Everything matches except drifts 14–15.

**`composer/missions.mdx`** — matches except drift 16 (Note): rules 1–4 exploration/run,
rule 5 caps incl. `max_out_per_day` (`build-plan.md:375`, caps row in policy; "A day is
the UTC calendar day"), rule 7 closes only when fills show nothing held and nothing in
flight (positions.count + closeMission `positions.ts:155`), rule 9 paths
(pause/undeploy/kill/restart — D1–D6 verified, gate = stopped + nothing in flight),
rule 10 closing semantics (all verified in D1–D6: partial close from `live` never
enters `closing`, `closing→live` only on failed/refused sell with nothing in flight and
something held, no `mission.live` on return), rule 12 (`explore:"once"` → winding_down
→ stopped, host schedule in `composer/schedule.ts`).

**`composer/blocks/overview.mdx`** — rules 1–17 composer-6.4b/6.4c territory; verified
anchors: `no_return` (block/mod.rs:452-453, applied in pass), `set` writes in
same-pass view (`set_active`, block/mod.rs:403, same-cycle writes), rule 10 if-branch
closes its trade on switch (6.8b `49def57` "the if branch close names its trades"),
rule 16 switched-off-while-waiting keeps its ask (recorded against the door's open
asks, order rule 10). Bounds (≥500 nodes at 16 deep — matches code; the 12 in
`codes.mdx` is the wrong one, drift 9). Matches besides drift 9's neighbor row (this page
is right).

**`composer/blocks/order.mdx`** — rules 1–12 verified via the door/composer anchors:
rule 3 attached vs own stop block, rule 6 attach needs `brackets` (`door.ts:233`
`requireDeclared`), rule 9 plain qty/quote_qty amount shapes (notes "built in 6.7f and
6.8a" — true), rule 10 `ask.deadline` covers the first answer only (order block passes
on the first answer; fills afterwards are door events, matched to the mission's asks
record, `cycle.rs:1430`), rule 11 price sent as given, door refuses off-tick (6.8a —
`requireTick` in spot.ts), rule 12 expectations wait (Note: "expectations (rule 12) are
9.2a"). All match.

**`composer/blocks/logic.mdx`, `composer/blocks/listen.mdx`** — rules 1–4/1–3 text-checked
(answers are `scout.answered`, notify journals `block.notified`, no budget) ✓ matches
the journal list in `scout.ts:18-28`.

**`composer/connections.mdx`** — rules 1–14: verified anchors: rule 3 names typed
from surface schemas (6.3c), rule 12 `{ jobs }` one call per list (connection.rs:216,
1395), rule 14 kinds refused at save (`connection.wrong_kind`); rule 11 surface at
every save (host `check` before deploy — matches 6.8b Note); rule 13 waits 6.8b (Note
marks it future — remains future for updates-removing-a-room? the Note says "a deployment
keeping its shapes (rule 13) is 6.8b" — 6.8b landed; the radar of "6.8b" is inside the
Note, belief may be outdated-future: shapes do hold per-release, fine); rule 8's
body/as_of/age semantics per coin match 6.7e. Drift 10 only (Note).

**`composer/agent-channel.mdx`** — rules 1–9 mostly match (scout exists and answers;
notes no budget; asks end in `timeout`; tool calls become `connection` events on
`scout` (`runtime.ts` sends asks to the "agent" binding which journals — the
`blockTool` on the host calls into the composer per mission, scout.ts:161-164 defines
the four tools, with per-mission scoping); what-the-scout-asks-the-door is drift 5;
rule 10 waits 9.5 (marked).

**`composer/cel.mdx`** — rules 1–9 text-checked against 6.5 gem semantics the Note
describes (cost limit `cel.cost_over_limit` 100,000 — the constant matches `codes.mdx`;
mixed lists refused at save; whole numbers `2.0`-form; `2^53` bound as `cel.int_too_large`).
Drift 11 only (Note).

**`composer/codes.mdx`** — all but `tree.too_deep` (12 → 16, drift 9) confirmed against
`check.rs` refusal strings (`ask.missing`, `save.unreadable`, `stop.switched_off_by_entry`,
`connection.bad_room_max`, `trade.bad_spot_assets`, `store.no_first_value` etc. are all
emitted by name). The `connection.fixed_name` row (scout/journal/mission naming) is
correct.

**`composer/data-plane.mdx`** — rules 1–3,5–6 text-checked (modifiers sit between,
modifiers' type/value fit, error shape). Rule 4 stale (drift 3).

**`composer/modifiers.mdx`** — rules 1–6 verified: loop check (`connection.modifier_loop`),
`out`-fit rules (mismatch code), trace+journal `order.modified` (asked→sent pair,
`block/mod.rs:903-904`).

**`composer/selectors.mdx`** — rules 1–9 (match-on-pass-view, mission scoping, parse/
name refusals at save, value-not-checked) consistent with 6.4a adapter + 6.5 `$()`
semantics; drift 13 only (Note).

**`composer/strategy-file.mdx`** — rules 1–10 (file shape, schema, `last`-required,
unique title) match; rules 11–13 wait 7.2b/7.3 (marked); drift 12 only (Note).

**`composer/types.mdx`** — rules 1–8 (optional guard with `has()`, tagged choice
structure, list typing, refusals at connection) consistent with 6.7g-gated code refs in
`types` module + cases (types not in this audit's diff-levels). Matches docs.

**`composer/expectations.mdx`** — waits (see Waits).
**`composer/deployments.mdx`** — matches (deployment approval flow, `values_hash`, pause/
resume/undeploy, fitting/upgrades marked 7.2/7.2b; rule 5 "moves it back to fitting"
code: `fitDeployment` in `reflex/commands.ts:194`).

## Not checked this pass

- `packages/spec/cases/*` run neither unit-by-unit nor as tests — the composer pages'
  behavioural rules are "matches (spec cases)" verdicts, resting on the Notes' own
  claim that the cases are written and run by their build steps, plus the anchors above.
- `docs/reference/app/*`, `docs/reference/threads/*`, `docs/reference/modes/*` — out of
  scope; angles touched (e.g. policy "modes" field) were verified where laws/composer
  pages referenced them.
- Timing claims in `composer/runtime.mdx` (spike-1 numbers: <1 ms to the door's refusal,
  ~2 s to stop the program, 2.5 s worst-case deadline lateness) — cited as measured by
  the spikes; not re-measured here.
- `docs/reference/laws/schema.mdx` `thread_store`/`thread_storage`/hooks entrenchment:
  table names verified, no row-by-row audit of columns.
- The missions `started_by` journal actor wording ("`user` for a deployment made from a
  request (you, the scout, or a test)") — left as-is; "the scout" as a prompt word for the
  journal writer stands in the code's `By` (messages are written by `By["kind"] =
  "scout"` in `journal.ts` — real word in code, so not stale-word drift).

## The Master's rulings on #1, #2, #5 and #6 (2026-11-21)

1. **#1, silence before an orb goes unverified:** both sides change. It's one host default of **60 seconds**, not set per thread (a host safety law), decoupled from `recheckMs`, with a test override on `deps`. `reconciliation.mdx:87` says "No statement for 60 seconds". The rate-limit extension (`statementGateSince <= gateMaxMs`) stays. Built in `fix/d3-d6b` (M4).
2. **#2, `gone`:** a real gap. The docs said the host sends it in 6.8a, which was false. Owned by 9.4a (built: the host's `venue_gone` trigger).
3. **#5, the scout's door asks:** the docs were wrong. The scout acts only through its four block tools. Docs fixed in `docs/drift`.
4. **#6, threshold-kill scopes:** the docs narrowed to the sector (plus the tradespace, 8.1b). 8.1b widened the code.
