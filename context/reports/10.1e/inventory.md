# 10.1e Milestone 0: the inventory of old things

Worker 4, 2026-11-24. Worktree `agentix-10.1e`, branch `feat/10.1e`, off main `aa3dedb` (it contains 690564a). Read-only: no code changed, no tests run.

Line numbers are from `aa3dedb`. `host-old/` is left out of the paths below unless it would be unclear. **Replaces** says what takes over each item, or "just goes".

## 0. What "old" means here, and the questions for the Master

The sweep found one root. A **template version is still stored in the old shape**: `template_versions.blocks` / `entry` / `defaults` / `needs`, with probe, condition and auto_exit blocks written in the old formula language. `file` is only an optional extra column (0034). Every other old thing follows from that one root:

- `POST /templates` takes only blocks. It has no way to take a file (`api/server.ts:100`, `:260-273`).
- Every native deployment still needs a `version_id`. So every test and fixture first saves a placeholder blocks template (`probe "true"`, `auto_exit "false"`) just to get one. For example, `tests/fixtures/start-trade.ts:55,66` does this before deploying `templates/one-trade.json`.
- `POST /deployments` with no `file` is still accepted (the "legacy path"). It stores `file = NULL`, which no code runs until the next boot converts it.
- The studio tests a template version only by converting it (`reflex/studio.ts:333-342`). It never reads `template_versions.file`.

So "the old template shape goes" means the template becomes the file: `POST /templates {command_id, name, file}`, checked by `composerCheck` and stored in `template_versions.file`. Native code already reads a template that way: `listTemplateFiles`, `saveGroupAsTemplate`, proposals and `templateState`'s file branch.

**Questions only the Master can rule on:**

- **Q1.** Does `POST /templates` with `blocks` go, so a template is always a file? I recommend yes, because nothing else removes the placeholder templates. This is the largest single change and touches about 20 test files (§5).
- **Q2.** Does `POST /deployments` with no `file` (the legacy path, `fitDeployment`) go? I recommend yes. A deployment always carries a file, either its own or its version's.
- **Q3.** The app calls `/probes`, `/strategies/:id/files|blocks`, `/strategy-blocks/registry` and `/profile`. host-old serves none of these. They are the old app's probe and strategy-blocks screens (§6). This collides with "old app UI is the base" (9.1b). Do they go in 10.1e, or stay for 9.x to rewire?
- **Q4.** The tick that the host fits (`instrument_tick` / `instrument_tick_places`, 9.4d option B) exists only for the converter's snap modifier, and a test pins that: replay.test:1646, "only the conversion's own names are fitted". Does it go with the converter? I recommend yes: the tutorial teaches the author to read `tick_size` from the `instruments` connection at run time. Or does it become a documented host service for native files?
- **Q5.** Some readers are old *data* rather than the old engine: stored thread releases from before 6.2e, 6.3b and modes; test setups and template defaults from before M2b; the flat composer save; dispute keys and journal rows with no orb from before 6.9 (§3). Are they "old data" under the ruling? If so they go, and the boot check (§8) also has to refuse such rows by name. I list them, and I recommend each goes only together with a forward migration that rewrites the rows into the current shape. A reader that just goes would leave an existing database unreadable.

## 1. The converter

| file:line | What it is | Replaces |
|---|---|---|
| `src/composer/convert.ts` (631 lines, whole file) | `ConversionRefused`, `ConvertInput`, `snapToTick`, `formatAmount`, `readsOfCode` (:103), `convertTemplate` (:280), `unsupportedFeatures`, `convertOldDeployments` (:562) | Just goes. `formatAmount` has no caller outside convert.ts. |
| `src/composition/host.ts:23,315-316` | Import, and boot conversion before `go("open")` | The boot check in §8 |
| `src/reflex/adjustments.ts:56-75` | `openConversionIssue`: kind `convert_refused`, with text about "the old engine's auto_exit" | Reworded as the boot check's issue (§8). The kind is renamed, for example `old_deployment` (the Master's word). |
| `src/reflex/commands.ts:16`, `:295-296` | `readsOfCode` in `fitDeployment` | §4 |
| `src/api/server.ts:11`, `:270-271` | `readsOfCode` plus `requireDeclared` in `POST /templates` | §4 |
| `src/reflex/studio.ts:20`, `:333-342`, `:368-379` | Converts at test time (`allowNoStop`, `inTest`, `targetKind`); `scanned` / `dataReadOf` over the blocks | §4 |
| `src/reflex/studio.ts:220,229` | `batchEvents`: rooms named `{assets}` and data connections named `data_${role}` are converter conventions (`convert.ts:276`) | Read the native file's own connections: any name, its `room`, its `last`. Today a native data connection with any other name gets no history. That is a bug fixed in passing. |
| `src/reflex/replay.ts:1164` | Fits the converted tick in a test | Q4 |
| `src/composer/store.ts:29-…` (`TICK`, `TICK_PLACES`, `MOST_PLACES`, `tickValues`, `readsTick`, `fitTickInFile`, `tickUnfitted`) | Exists for the converter's snap modifier | Q4 (if yes, just goes) |
| `src/composer/manager.ts:18,67-…` (`VenueOf`, `fitTick` before start and hot-upgrade) | Same | Q4. Build-plan item `:524` (hot-upgrade of a "non-converted" version) becomes moot. |
| `src/composer/runtime.ts:220-232` | Refuses an unfitted tick at start | Q4 |
| `bench/parity-fixtures/generate.ts` (whole file, `:8-29,94,142`) | Makes the parity reports through `convertTemplate`, with a synthetic stop | Regenerate them from native strategy files, then this generator goes, or is rewritten over files |
| `tests/fixtures/parity-reports/*.json` (about 25 files, each with `"synthetic_stop": "… convert.ts:230"`) | Recorded parity rows from converted templates | Regenerated from native files (port), not deleted: `parity.test` proves door = test |
| `packages/tradespace/src/strategy/deployments.ts:10` | Comment "Today: … convert.ts (backfilled when it converts)" | The comment is reworded |
| `templates/one-trade.json` | Already a native file | Stays. Only the placeholder template beside it goes (Q1). |

## 2. The old template and deployment shape (the root)

| file:line | What it is | Replaces |
|---|---|---|
| `src/reflex/reflex.ts:18-39` | `BlockKind` (probe, condition, auto_exit), `BlockInput`, `Read`, `StoredBlock`, `Block`, `EntryInput`, `StoredEntry` (with the pre-M2b `side` read past), `DEFAULT_ENTRY` | Just goes (Q1) |
| `src/reflex/reflex.ts:63,66,136` | `Defaults`, `warmUpOf(blocks, entry)`, `versionHash(blocks, entry, …)` | `versionHash` becomes the file hash (`fileHash`, store.ts:126), which is already how file versions are hashed |
| `src/reflex/needs.ts` (`Need`, `Needs`, `requireDeclared` :60, `matchAtDeploy` :70, `matchInTest` :87, `World`) | The old needs model: a template-level `needs` record keyed by role | Mostly just goes. A native file's connections replace needs. What `matchAtDeploy` still proves per orb is in §4. `readData`, `Item`, `DATA_WINDOW_MS` and `LiveInputs` stay (the studio fetches data with them). |
| `src/reflex/commands.ts:27-39` | `StoredDefaults`, which turns a pre-M2b `qty` into a spot trade | Just goes (Q1 and Q5) |
| `src/reflex/commands.ts:40-53` | `VersionRow` and `readVersion` (blocks, entry, defaults, needs) | `readVersion` reads `{ id, template_id, hash, file }` (`FileVersion`, already at `:660`) |
| `src/reflex/commands.ts:56-79` | `createTemplate` from blocks, with the "a template needs an entry: a probe block" and "needs an exit: an auto_exit block" refusals | `createTemplate` from a file: `composerCheck`, then store `file` (the same path `saveGroupAsTemplate` takes). The entry/exit rule becomes `templateState`'s file branch (`:1150-1159`). |
| `src/reflex/commands.ts:115-123,145` | Value source `"template"` and `namedValues(defaults)` | The file's `open` connections (`openValuesOfFile`) and their own defaults. Whether the source word `template` stays is a Master/docs call (deployments.mdx rule 3 names it). |
| `src/reflex/commands.ts:140-143` | `Fitted.warm_up` and `Fitted.reads` | Just go. `fitted` keeps `values` only. Warm-up comes from each room connection's `last`, which the studio already uses (`studio.ts:355-361`). |
| `src/reflex/commands.ts:155` | `valuesHash` with "a deployment with no file hashes as it always has" | Only the file branch remains |
| `src/reflex/commands.ts:162-164` | `orb_id` "kept for readers not yet lane-aware" in `deploymentView` | Goes if no reader is left. Check the app at delete time (`deployment-cards.tsx`). |
| `src/reflex/commands.ts:257` | `dataDependents` reads `version.needs` to find deployments that depend on a data thread's topic (revoke and detach) | Read the file's data connections (`room: data.<thread>.<topic>`). That is a port, not a deletion: revoke tests prove it. |
| `src/reflex/commands.ts:272-299` | `fitDeployment`: the legacy fit | Just goes (Q2) |
| `src/reflex/commands.ts:391-440` | `createDeployment`'s no-file branches: `defaults.trade`/`interval` picks, "the template trades only …", `missingLanes`, "the template doesn't state trade/interval" | Just go. `file` is required, taken from the request or from the version's file. |
| `src/reflex/commands.ts:539-560` | `refitDeployment`'s `fitDeployment` branch and its `version.defaults.assets` check | Only the `openConns` branch remains |
| `src/reflex/commands.ts:613-620` | `missingOf` "legacy lanes" | Only the file branch remains |
| `src/reflex/commands.ts:1161-1163` | `templateState` falls back to block kinds | Only the file branch remains |
| `src/reflex/lanes.ts:118-145` | "No file … the one legacy lane" named `trade` | Just goes. A file names its own trade connections, and none means refused. |
| `src/api/server.ts:95-100` | `CreateTemplate` with `blocks`, `entry`, `values`, `needs` | `{ command_id, name, file }` |
| `src/api/server.ts:260-273` | `POST /templates` from blocks | As above |
| `src/api/server.ts:346-350` | `POST /deployments`: "the legacy path fits them first" | Just goes (Q2) |
| `src/api/server.ts:414-419` | `POST /tests` checks value names against `namedValues(version.defaults)` | Checked against the file's `open` names |
| `src/agents/reads.ts:176-186` | `agentix.deploy` "legacy default-valuation path" (`namedValues(version.defaults)`) | Just goes. Only the file path remains. |
| `src/agents/fitting.ts:119-124` | The fitting scout's "legacy lanes" (`trade`, `interval`) missing list | Only the open values remain |
| `src/composition/host.ts:411,524` | `prepareBatch(…, readVersion(d, id)!)` passes the old version shape | Passes the file version |
| `src/reflex/studio.ts:266` | `prepareBatch(version: { blocks, entry, defaults, needs })` | `prepareBatch(file version)` |
| `src/reflex/studio.ts:326` | Values from `namedValues(version.defaults)` | The file's `open` values |
| `src/reflex/studio.ts:363-379` | `matchInTest` over the blocks, and the live data roles from the blocks' code | §4 |
| `src/reflex/studio.ts:385` | `version.entry.stop && version.entry.target` decides whether to fetch smaller bars for ties | From the file: whether it has a resting stop and a take profit on one trade connection (the replay's `allowed`/order types). Or always fetch the served smaller intervals: they cost one read. |
| `src/reflex/studio.ts:412-413` | Data fetched per `version.needs` role | Per data connection in the file |
| `src/reflex/studio.ts:475-476` | `Batch.blocks` and `Batch.entry` | Just go |
| `src/reflex/replay.ts:157,170,398` | `Batch.blocks`, `disarmed`, `batch.entry?.stop` refusal | `blocks` goes. `disarmed` becomes the file connections' `in_test` (§4). The stop-kind refusal reads the file's stop orders. |

## 3. Readers of old stored rows, and legacy fallbacks

The "old data" items wait on Q5. The rest are dead the moment §1 and §2 go.

| file:line | What it reads | Replaces |
|---|---|---|
| `src/reflex/studio.ts:80-97` | `readSetup`: a test stored before M2b (`assets`, `qty`) is read as spot | Q5. A forward migration rewrites `tests.setup`, or such tests are failed by name. |
| `src/reflex/commands.ts:27-39` | Template defaults from before M2b | Q1 makes it moot |
| `src/threads/manifest.ts:100-123` | `withoutOldBus` (releases from before 6.2e and 6.3b: old bus subjects, `stop` read as `stop_loss`, untyped topics) and `BeforeModes` | Q5. `thread_registry` rows are rewritten by a forward migration, or the release is refused by name at load. |
| `src/threads/releases.ts:228-233` | A stored empty `{}` body counts as "released no shape" (6.3b) | Q5, together with the item above |
| `src/composer/store.ts:130-150` | `readVersionSaves`: a legacy flat save reads as the current version's save | Q5. A forward migration rewrites `deployments.save` to the keyed map. |
| `src/reflex/reconcile.ts:30-32,328-331,461-466` | Dispute evidence and kill keys with no orb count as the home orb | Q5. A forward migration stamps the home orb into the old keys and journal content. Journal rows can't be edited (append-only), so this one probably stays as a reader. Flagged for the Master. |
| `src/trading/positions.ts:144-146` | `homeOrbOf` notes "before 6.9 …" | Stays (it is current law: the first orb acted on). Only the comment is reworded. |
| `src/modes/index.ts:82-84` | `sampleOpen` documents "legacy records" as one of its uses | The "legacy records" use goes with `readSetup` and `StoredDefaults`. `sampleOpen` stays for conformance and live adoption. |
| `src/threads/kit/paper-core.js:258-260` | A "word-less legacy order" skipped by a foreign wake | Thread-side, inside the paper thread's own store. Q5: that store is migrated, or the comment is kept. A modes.test case (`:325`) pins this. |
| `src/reflex/commands.ts:162` | `orb_id` kept for readers that aren't lane-aware | §2 |
| `src/infrastructure/migrations.ts:856` | Comment "Null on old rows, before 6.8c conversion" | Recorded migrations are never edited. It stays. |

Not old things, though the grep matches them: `agents/model.ts:8` and `infrastructure/config.ts:34` ("OpenAI-compatible"), `sandbox/config.ts:40,82` (`compatibilityDate`), `sandbox/bindings.ts:68` ("kept for this thread"), `migrations.ts:1032` (a recorded id).

## 4. Replacing `readsOfCode`: what the composer already gives, and what's missing

`readsOfCode` scans old block code with a regex for bars, quote and data reads. Three callers:

| Caller | What it proves today | Already given natively | Missing |
|---|---|---|---|
| `server.ts:270` `POST /templates` | "Every name a formula reads exists before it is saved" (strategies.mdx; `cel.unknown_name`): each quote or data read is one the needs declare | **All of it.** `composerCheck(file, installedSurface)` (`packages/composer/src/lib.rs:37`): `connection::named` (each connection a block names exists, rule 14), `formula::check` (unknown names), and `connection.missing_room` / `missing_tool` against the installed surface (`connection.rs:511-560`). `POST /templates/check` already answers exactly this (`server.ts:330-333`). | Nothing. Replace it with `composerCheck`, and refuse with its first refusal and its code. |
| `commands.ts:295-297` `fitDeployment` | Every read is met **on each lane's orb** (`matchAtDeploy` against `worldOf(db, orbId)`): the market thread serves the interval, a data thread for the topic is installed, the orb serves quotes | **Trade connections:** `lanes.ts` `tradeConnectionsOf` / `orderRequirementsOf` / `meetsLane` (:30-:115) check each trade connection's mode, assets and order types against the lane's orb. **Rooms and tools:** `composerCheck` against the *installed* surface. | **Per-orb room match.** `composerCheck` checks the tradespace-wide installed surface, not the lane's orb. A `market.<thread>.…bar.<iv>` room whose thread *is* installed but whose interval that orb's market thread doesn't serve, or a quote room on an orb without `market_data.quotes`, passes today. A small `meetsRooms(file, orb)` in `lanes.ts` is needed: for each room connection, the room's thread is installed and serves that interval, topic or quotes, refused by name. Tests that prove it: reflex.test:521 "every need is met at deploy, or refused by name", to be ported. |
| `studio.ts:368-379` | What a test can't give (quotes, and data with no past) is disarmed by its need's `in_test`, or refused; data roles to fetch | **Most of it.** `batchEvents` (`studio.ts:207-262`) already reads each connection's `in_test` and refuses a silent room by name (Q9). The composer parses `in_test` per connection (`connection.rs:62,100`; `strategy.schema.json:77`). | (a) The "disarmed" report line (`studio.ts:545`, `replay.ts:170`) is per *block*. Natively it is per *connection*: "connection X, which a test can't give, passed / blocked". The wording changes, and the docs page owns it. (b) The data connections to fetch come from the file's own data connections, not the `data_${role}` names (§1). (c) Choosing which version to test: `prepareBatch` reads `template_versions.file` when there is no deployment. Today it never does. |

After this, no string or regex scan of formula text is left. Everything is read from the file's parsed `connections` or from the composer's answer.

## 5. Tests: delete, or port to a native strategy

**Scaffolding** means the test saves a placeholder blocks template (`probe "true"`, `auto_exit "false"`) only to get a `version_id`, then deploys a native file. These tests prove current laws. The port is mechanical: one shared `template(h, file)` helper that `POST /templates {file}`. None are deleted.

- `tests/fixtures/start-trade.ts:55,66`: the one-trade template. One change ports every e2e that uses it.
- `e2e/deployments.test.ts:68-69,679-682`
- `e2e/findings.test.ts:82-83`
- `e2e/limits.test.ts:156`
- `e2e/one-trade.test.ts:71` and `:447` (direct `INSERT INTO template_versions … blocks`), `:361`
- `e2e/templates.test.ts:48`
- `integration/indicators.workerd.test.ts:328`
- `unit/composer-deploy.test.ts:33` (direct insert)
- `unit/modes.test.ts:224` (`{ blocks: [], entry: {}, … } as never` given to `prepareBatch`): becomes a file version
- `fixtures/permutations-harness.ts`, `fixtures/trading-world.ts`: check them at port time. Both are in the template-helper grep.
- `unit/rules.test.ts:196`: a `kind: "probe"` string used as a sample for the threshold rule. Just rename it in the sample.

**Per test:**

| Test (file:line) | Verdict | Why |
|---|---|---|
| e2e/composer-host.test.ts:1488 `describe("the template converter")`: :1492 converts a template…, :1516 refuses templates with no composer equivalent, :1540 boot conversion stores … winds down refused ones | **delete** | Tests only the converter. :1540's wind-down-with-issue law is re-proved by the new boot-check test (§8). |
| composer-host :1622 a converted strategy whose tick isn't fitted doesn't start; :1635 a tick finer than 12 places; :1653 older converted version, tick unfitted | **delete** if Q4 is yes. Otherwise port with a native file that reads the open tick. | Q4 |
| composer-host :1674 the converted composer produces the recorded door-call sequence on recorded bars | **port to native strategy** | It proves that a strategy over recorded bars gives the recorded door calls (`fixtures/reflex-door-sequence.json`). Write the same entry, stop and exit as a native file, and re-record the sequence if the ids change. |
| composer-host :1464 the sell owed after a cancel survives a restart | check at port time | Grep it for a converted strategy. Port it if it uses one. |
| integration/replay.test.ts:1119 `describe("cost ranges and sweeps")`: :1148 cost range keeps each set, :1162 parameter sweep ranks…, :1177 host keeps answering through a whole sweep, :1211 cancel mid-sweep, :1239 worker's own cancelAfter | **port to native strategy** | Sweep laws. Their strategies come from `convertTemplate` (`:1128-1311`). Use a native file whose `open` values are swept. |
| replay.test :1266 a venue declaring take_profit converts a standing target, so the tie descends on it | **port to native strategy** | Tie law: a native file with a stop_loss and a take_profit resting. |
| replay.test :1305 deployments keep the close-triggered exit line even on a take_profit venue; reads `convert.ts` source (`:1318-1320`) | **delete** | A converter-only choice (`targetKind`). A native file says which exit it uses. |
| replay.test :1332 a tie won by an OCO target cancels its own sibling…; :1385 an orb pinned to an older release decides the target by that release's manifest | **port to native strategy** | Current laws. They only built their file with `convertTemplate`. |
| replay.test :1614 `describe("9.4d a converted template's stop…")`: :1635 tick places from `tick_size` text, :1641 finer than 12 places refused, :1646 only the conversion's own names are fitted, :1651 a deployment's file fitted again from the test's instrument, :1657 the conversion writes the tick as open values, :1664 stop rests on the tick…, :1672 3 × 0.07 lands on the tick | **delete** if Q4 is yes. :1664 and :1672 are **port** in either case. | The snap tutorial's modifier written in a native file still proves "rests on the tick, rounded up" and the double-rounding law (snap-to-the-tick.mdx). |
| replay.test, every test above :1101 (R3 rounds, held exits :1425-1602) | stays | They build batches directly, not through the converter. I checked the imports: `convertTemplate` is used only from :1113 on. |
| unit/tie.test.ts:73-89 (`convertTemplate` helper) for every test in `describe("the engine, through replayBatch")` (:113-273) | **port to native strategy** | Tie laws. Replace the helper with a native file that has a stop and a target. :154 "an off-tick stop formula is snapped … by the converted strategy's own modifier" ports as "by the strategy's own modifier". |
| unit/fitting.test.ts:264 `describe("an old deployment without a file converts only once it stops fitting")` :265 | **delete** | The converter only. The boot check's test covers `fitting` (§8). |
| unit/fitting.test.ts:77-105 entering fitting: :78 "a missing trade and interval enter fitting", :91 "missing values are refused by name", :97, :105 | **port to native strategy** | The fitting laws are current. Their "missing trade and interval" is the legacy lane, so it becomes missing open values (already proven at :421-460). :78 and :91 may simply be duplicates of :421 and :430. Then delete them. Decide at port time, and explain the count change. |
| fitting.test :113-152 agentix.deploy, :183-262, :274-404 | **port to native strategy** where they deploy without a file | Check each at port time. Most use the legacy `trade`/`interval`. |
| fitting.test :460 "F3-R2 … no legacy trade/interval", :477 "ask deploys the one-trade file …, not the legacy blocks" | stays, title reworded | |
| e2e/reflex.test.ts:73 helper (deploys **without a file**) and every test using it | **port to native strategy** | The helper is the legacy path (Q2). |
| reflex.test :78 `describe("templates")`: :79 "a template needs an entry and an exit", :87 "a block that fails its checks is refused at save…; the same command twice is one template" | **port to native strategy** | The laws stay: a template with no entry or no exit is a draft and can't deploy, a check failure is refused at save, and a command is idempotent. Restate them over files. |
| reflex.test :136 "a template states its values…", :156 "your value wins over the template's; a value nobody gave is refused", :178 "a deployment that would open with a sell is refused…" | **port to native strategy** | Value sources and refusal by name over `open` values; spot can't short, through the file's sell order. |
| reflex.test :322 `describe("the studio")`: :334 a test runs, is repeatable to the hash…, :359 cost defaults, :369 a range gives one result per combination, :384 delay and volume share, :398 a stop above a long's price refused, :413 a target closes on the close past it, :422 can't spend what it doesn't have, :435 refuses what live refuses, :458 **a gate that reads what a test can't give is disarmed the way its need says**, :473 **a block can't read what its strategy didn't declare**, :483 **a sweep … ranked**, :507 a deployment fills a named value and pins approval, :521 **every need is met at deploy, or refused by name**, :541 a year of one-minute bars…, :571 a test leaves no row but its own, :595 a crash-cut test is failed at boot, :615 and :626 tie settles from smaller bars | **port to native strategy**, all of them | Every one is a current studio law (replay, sweeps, ties, `in_test`, needs). Native shapes: :458 is a connection's `in_test`, :473 is `composerCheck`'s unknown name, :521 is the `meetsRooms` gap in §4. |
| e2e/parity.test.ts:379 (deploys without a file) and the `parity-reports` fixtures | **port to native strategy** | The door = test law. Regenerate the fixtures from native files (§1). |
| parity.test :372-399 "what a strategy needs": :375 another interval known only once closed, :383 data with a past replayed as known, data only live disarmed by name | **port to native strategy** | The `in_test` and data laws. |
| parity.test :423 (comment: `bars_held` has no composer equivalent) | stays, comment reworded | |
| e2e/compare.test.ts | stays | Deploys with files already (2 of 2) |
| unit/batch-events.test.ts:48 (comment "a converted strategy names its room with `{assets}`") | stays, comment reworded | `{assets}` in a room is native syntax too. Check that. |
| unit/migrate.test.ts | stays, plus one case for the new forward migration (§7) | |
| unit/books.test.ts:581,664,759,1223; unit/kills.test.ts:293 (legacy dispute keys) | Q5. Stays unless Q5 removes the reader. | |
| unit/modes.test.ts:325 (word-less legacy paper order) | Q5 | |
| unit/coverage-map.test.ts, `tests/coverage-map.json`, `tests/README.md`, `tests/spec-as-built/spec.mdx` | updated with the moves | Bookkeeping. Every delete or rename is recorded there. |
| packages/composer Rust tests | none affected | The composer never knew templates. |

## 6. The app

| file | What | Replaces |
|---|---|---|
| `app/src/api/adapters/strategy-studio.ts` (`/strategy-blocks/registry`, `/strategies/:id/files…/blocks`, probe pins, `AssistTarget "probe_code" \| "threshold_js"`) | The old app's strategies, files, blocks and probes model. host-old serves none of these routes. | Q3 |
| `app/src/api/adapters/probes.ts`, `components/organisms/probe-picker.tsx`, `strategy-blocks.tsx`, `constants/block-palette.ts`, `types/strategy-studio.ts`, `routes/_main/observatory/strategies/{index,new,$strategyId}.tsx`, `api/adapters/strategy-compile.ts`, `types/strategy-compile.ts`, `components/organisms/compile-approval.tsx` | The same old model (probes, compile approval) | Q3 |
| `app/src/api/hooks/use-profile.ts`, `use-auth.ts` (`/profile`) | No host route | Q3 (maybe outside 10.1e: auth isn't the old engine) |
| `app/src/api/hooks/use-templates.ts`, `components/studio/*` | Native: `GET /templates` (files), `/templates/check`, proposals | Stays |

## 7. Migrations

The recorded migrations that hold the old schema are never edited. They are:

- `0006-reflex` (`templates`, `template_versions.blocks NOT NULL`, the `deployments` old columns, `tests.version_id`)
- `0008-recipes` (`template_versions.defaults`, `deployments.sources`)
- `0016-reflex` (`template_versions.entry`, `deployments.last_bar`), `0017-needs` (`template_versions.needs`, `deployments.fitted`), `0022-trade` (`deployments.trade`)
- `0030-deployment-file` ("Null on old rows, before 6.8c conversion")
- `0034-template-file`
- `0038-deployment-lanes`: its backfill writes the legacy `trade` lane

**Recommendation: a clean forward migration, not a fresh-schema squash.**

- The plan's rule is that recorded files are never edited, and the boot check reads old rows (`file IS NULL`). Existing databases must therefore keep their rows. A squash only helps a fresh database, and every existing one would still need the forward step. Two paths, twice the proof (`migrate.test` pins the id list at `:21`).
- **`0043-old-template-shape`** (my draft name):
  - `ALTER TABLE template_versions DROP COLUMN blocks, entry, defaults, needs`. SQLite allows dropping a NOT NULL column when no index, view or trigger names it. `versions_are_fixed` names none: check it in the migration's verify.
  - `ALTER TABLE deployments DROP COLUMN trade, interval` only if the delete step shows no reader is left. Missions and the studio may still read `deployments.trade`: there are 39 hits for `.trade`/`.interval` to sort through at delete time.
  - `fitted` stays and holds only `values`.
  - `deployments.file` stays nullable. Old rows keep `NULL`, which is what the boot check finds. "Rows are never wiped" holds: the rows stay, and only dead columns go.
  - A template version with no file, old ones included, stays as a row that nothing can deploy or test. It is refused by name ("this template version is from the old engine: save it again as a strategy file").
- Q5's data rewrites (`tests.setup` from before M2b, `deployments.save` flat, `thread_registry` releases from before 6.2e) go in the same migration if the Master says yes, each with its verify.

## 8. The boot check for `file IS NULL` deployments

**Where:** `src/composition/host.ts`. It is one recoverer at the end of the `recoverers` list (`:287-306`), before the `checkStop()` and `go("open")` at `:313-317`, and it replaces the `convertOldDeployments` call at `:315-316`. Unlike today's call, it runs whether or not threads are attached (`threads !== null`). It needs only the database, so a host without threads can't keep a `file IS NULL` row in `deployed`.

**Body:** a new `stopOldDeployments(db, log)` in `src/reflex/winding.ts`. That file already holds `windDown` and `openMissionsOf`, the two calls it makes. Its issue opener takes the place of `openConversionIssue` in `src/reflex/adjustments.ts:56-75`.

- `SELECT … FROM deployments WHERE file IS NULL AND state != 'stopped'`.
- `awaiting_approval` or `fitting`: moved to `stopped` (with `declineDeployment`, or the same move for `fitting`), and the reason is journaled on the deployment. Today `fitting` is skipped entirely (`convert.ts:577`).
- `deployed`, `paused` or `winding_down`: `windDown(db, id, "reduce", why, { kind: "host" })`, plus one named issue per deployment (key `old_deployment:<id>`, deduplicated as today). It says to close the deployment or redeploy it as a native file, and how many missions are open. It settles to `stopped` once no mission is open, which `windDown` already does.
- Rows are never wiped. It is idempotent: an already wound-down row is skipped by its state, and the issue by its key.
- **Test:** one unit test per state (four states), plus a restart that changes nothing the second time. It replaces composer-host:1540 and fitting.test:265.

## 9. Docs (Worker 5), and the context bookkeeping

- `docs/concepts/composer.mdx:6`: "Every deployment runs on it, converted to one `line` in build plan 6.8c" becomes "Every deployment is a strategy file". Drop the conversion history.
- `docs/project/replaced-tables.mdx:20` and the `tests` row: say what `template_versions` holds now (a file).
- `docs/tutorials/snap-to-the-tick.mdx:35`: "A strategy the host converts from a template carries this modifier for you, and the host fits its tick…". Delete it, or restate it per Q4.
- `docs/concepts/strategies.mdx:8-18,184-193,221` (templates wording, "the template's own value"): a template is its file, and a value comes from the file's `open` default.
- `docs/reference/laws/state-machine.mdx:437`: "Probe tests run in either" (draft and ready) becomes "tests". `:454` "pinned to a template version" stays.
- `docs/project/roadmap.mdx`, `docs/concepts/how-it-fits.mdx:24,53,59`: check the wording only.
- `docs/snippets/schema/*` are generated: regenerate them if a schema changes (`deployment.request`, if `file` becomes required).
- `context/build-plan.md:52` ("old deployments are converted"), `:524` (moot), `:534` (D3 notes the converter is going). `context/workers/lessons.md:15` (`convert.ts:230`) is history. Leave it.

## 10. Order for the delete step (Worker 4), with tests green at each commit

1. **Port first.** Add the file-based `POST /templates`, with `blocks` still accepted for now. Add the `template(h, file)` test helper, `meetsRooms`, and the studio test reading `template_versions.file`. Move every scaffolding test and every "port" test above onto native files. Green, and the count unchanged except for named duplicates.
2. Replace `convertOldDeployments` with the boot check and its test. Delete composer-host:1488-1540 and fitting:264. The count drops, and the drop is explained.
3. Delete the converter callers: the studio conversion, `fitDeployment` (the legacy path), `readsOfCode` in `POST /templates`. Then `convert.ts` itself, the parity generator, and Q4's tick, if ruled.
4. Delete the old shape: `reflex.ts` types, `needs.ts` matchers, the `StoredDefaults` and `readVersion` blocks, the legacy lane, the legacy branches in `createDeployment`, `refitDeployment`, `missingOf`, `templateState`, `agents/reads.ts` and `fitting.ts`.
5. Forward migration `0043` with its `migrate.test` case.
6. Q5's readers, if ruled, each with its row rewrite in 0043.
7. Q3's app files, if ruled.
