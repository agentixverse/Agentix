# UI map: every old screen against the new host

The old app is the base (build plan 9.1b): `agentix-retarded/app/src` is ported as it is; only the wiring and new screens change. This map says, for each of the 19 old route files and the organisms they render, what the screen shows and does (each data read and each write, by old hook), which new-host route serves it (or "none"), and which build-plan step connects it. Every claim carries a file:line from either app; read 2026-11-21.

The old app speaks to the old host over `axios` with `baseURL: "/api"` and a `Bearer` token (`agentix-retarded/app/src/api/client.ts:50-64`). The new host serves from one origin by request kind, the app's own shell and files included, and the only public reads are `/health` and `/ready` (`host-old/src/api/server.ts:582-657`); there is no account system. 9.1b replaces the axios client under the old hooks and rewires them "one hook at a time" (`context/build-plan.md:693-739`).

## The rows

### `_auth`

| Old route | Shows and does (old calls) | New host | Step |
|---|---|---|---|
| `routes/_auth/route.tsx:9-18` (layout) | If a token exists, redirects to `/dashboard` (`beforeLoad`); if a session becomes authenticated on the page, `router.replace("/dashboard")` (`:39-41`). Reads `useAuth()` (auth store). | none (no accounts; the token is one file, printed at boot — `host-old/src/composition/host.ts:263`) | 9.1b: "`_auth`'s login/register go; welcome/onboarding stay as 9.1's first-run with the token" (`context/build-plan.md:724`) — **the login/register screens are a gap to delete, not to connect**. |
| `routes/_auth/index.tsx:35-64` (landing) | Welcome vs sign-in: `?auth=login` renders `LoginForm` (`:52`), else `WelcomeScreen` (`:59-62`) with Get Started → `/onboarding`, Login → `/login`. | none | 9.1 (built): `/welcome` says "No token here — open the address the host printed" (`app/src/routes/welcome.tsx:78`); the port's onboarding slides stay. |
| `routes/_auth/login.tsx:16-26` | `LoginForm` organism (email + password). Write: `POST /auth/login` (use-auth.ts:125). | none | 9.1b, deleted (above). |
| `routes/_auth/onboarding.tsx:20-24` | `OnboardingSlides` organism, Back → `/`. No API calls. | none | 9.1b, stays as the first-run with the token. |

### `_main` layout

| Old route | Shows and does | New host | Step |
|---|---|---|---|
| `routes/_main/route.tsx:49-55` (shell) | `AppSidebar` organism + `Header` molecule (breadcrumbs, sector switcher, user chip). Redirect guard `beforeLoad` (`:15-19`). | none (no accounts) | 9.1b: the app's frame is the old app's; 9.1's `app-sidebar.tsx` and `sector-switcher.tsx` go (build-plan.md:727). |
| `routes/_main/route.tsx:58-88` (error pages) | `FailureScreen` molecule for a page error / no page. | none (the pane itself) | 9.1b, stays as it is. |
| `routes/_main/$.tsx:26` | Catch-all page: `FailureScreen` only ("There is no page at this address"). | none | 9.1b, stays. |

### Dashboard

| Old route | Shows and does (old calls) | New host | Step |
|---|---|---|---|
| `routes/_main/dashboard.tsx:22-62` | The sector name/kind; `useSectors()` (GET `/sectors`, use-sectors.ts:44); live SSE `useSectorStream` (GET `/sectors/:id/stream`, use-sectors.ts:131); celebration flag; renders `DashboardCanvas` organism (`:55-59`). | `GET /sectors` (host-old/src/api/server.ts:450), `GET /sectors/:id/stream` (:369) | 9.2b: "The dashboard: six cards over `GET /sectors/:id/figures` (8.1a)" (context/build-plan.md:795) |
| `components/organisms/dashboard-canvas.tsx:31-40` | `useOrbs(sectorId)` (GET `/orbs/:sectorId`, use-orbs.ts:13); the user-curated rails (dashboard-store, local); `WidgetPicker` organism. | `GET /sectors/:id/orbs` (server.ts:466) | 9.1b rewire; the figures behind the widgets are 8.1a. |
| `components/organisms/dashboard-widgets.tsx:153-205` (14 native widgets, `constants/widget-registry.ts:41-146`) | `usePortfolioAnalytics(sectorId)` — GET `/portfolio/analytics/:sectorId` (api/adapters/portfolio-analytics.ts:387). Reads via `usePortfolioHistory` feed to `chart-area-interactive.tsx:61` — GET `/portfolio/:sectorId?days=` (use-portfolio.ts:53). | **none** — `/portfolio/*` is not built (9.1b wiring table: "not built: 8.1a", context/build-plan.md:720) | 8.1a: "Money views and the dashboard's figures" (context/build-plan.md:553). The dashboard needs the six figures with unit/time/coverage from the new routes. |

### Actions and history

| Old route | Shows and does (old calls) | New host | Step |
|---|---|---|---|
| `routes/_main/actions/index.tsx:15-112` | The actions list: `useAggregateTrades()` (GET `/trades/aggregate`, use-trades.ts:40); each card links `/actions/:id`. | **none** on the new host (missions list is 9.2a; the cross-sector history is 9.2b) | 9.2a lists missions in the sidebar (build-plan.md:754); the cross-sector history page is 9.2b (build-plan.md:795). |
| `routes/_main/actions/$actionId.tsx:48-90` | The mission's conversation: `useTradeDetails` (GET `/trades/:id`, use-trades.ts:56) with 5 s polling while live (`:58`); live SSE `useTradeStream` (GET `/trades/:id/stream`, use-trades.ts:173); directive chat `POST /trades/:id/actions` (use-trades.ts:112); `POST /trades/:id/pause`/`:resume` (use-trades.ts:70, 88); `POST /trades/:id/run-cycle` (use-trades.ts:129). | `GET /missions/:id/journal` (:348), `POST /missions/:id/chat` (:345), `GET /missions/:id` (:315), `POST /missions/:id/close` (:320), `POST /missions/:id/stop` (:360), `POST /sectors/:id/kill` (:399) | 9.2a's mission screen (`step/9.2a-missions` — reads `GET /missions/:id/journal`, posts `/missions/:id/chat`, streams `/sectors/:id/stream`); 9.2b's four actions (build-plan.md:785-793). |
| `routes/_main/history.tsx:27-60` | Trading history: `useAggregateTrades()` (GET `/trades/aggregate`); status/date filters (local); each row links `/actions/:id` "View Journal" (`:349`). | **none** (new `GET /missions?state=&from=&to=` — 9.2b, not yet built: build-plan.md:795) | 9.2b: "every mission across sectors, filtered by state and date. It reads a new route, `GET /missions?state=&from=&to=`". |

### Settings

| Old route | Shows and does (old calls) | New host | Step |
|---|---|---|---|
| `routes/_main/settings.tsx:59-114` | Profile: `useProfile()` GET `/profile` (use-profile.ts:80) and `PUT /profile` (use-profile.ts:92) with `profile.settings` (language/timezone/currency/dateFormat/numberFormat/notifications); theme via `next-themes` (`:64`). | **none** — the new host has no profile (`/profile` is in the 9.1b "none" row: context/build-plan.md:722, decision 37) | 9.1b: settings stays as 9.1's settings page (theme; `agentix-93/app/src/routes/settings.tsx`) with the profile section removed. My 9.3 policy and price-source screens belong here too (see "Where 9.3's screens belong"). |

### Observatory

| Old route | Shows and does (old calls) | New host | Step |
|---|---|---|---|
| `routes/_main/observatory/agents.tsx:52-90` | Agents population: `useSectorDeployments` = GET `/strategies?sectorId=` + GET `/strategies/:id/deployment` (api/adapters/strategy-deployments.ts:69-72) — one scout per deployed sector, one manager per live mission (`mission-population.ts`); `useTrades` (GET `/trades/sector/:id`, use-trades.ts:25); levers: `PATCH /strategies/:id { placement }` (api/adapters/strategy-studio.ts:270) and `{ cycle_minutes }` (api/adapters/strategy-studio.ts:230). | **none** on the new host (placements/cadence have no route) | 9.2c: "Was: `observatory/agents.tsx`" (build-plan.md:829) — the compliance officer's card and its model budget as `model_calls_per_day` in the sector policy (`PUT /sectors/:id/policy`, server.ts:407). The placement/cadence levers are **a gap** (below). |
| `routes/_main/observatory/threads.tsx:41-95` | Thread marketplace: `useThreadRegistry()` (GET `/thread-registry`, use-thread-registry.ts:36); honest "installed, browsing for more is not available yet" (`:33-36`). | `GET /threads` (server.ts:419) — but the identity differs (marketplace rows vs releases) | 9.2d: `app/src/routes/threads/$id.tsx`, "Was: `observatory/threads.tsx`" (build-plan.md:865-866) — the install screen with trust/decline. |
| `routes/_main/observatory/orbs/index.tsx:15-77` | Orb list + create/delete: `useOrbs` (GET `/orbs/:sectorId`), `POST /orbs` + `POST /threads` attach (use-orbs.ts:81-92), `DELETE /orbs/:id` behind a browser `confirm()` (`orbs/index.tsx:37-40`). `OrbCreateModal` organism with `useChainAssets` + `useNetworkThreads` (use-thread-registry.ts:92-99). | `GET /sectors/:id/orbs` (:466), `POST /orbs` (:469) | 9.1b rewire (build-plan.md:715); the install screen and tradeability are 9.2d. The DEX attach composition has no new-host twin (9.2d's install screen replaces it). |
| `routes/_main/observatory/orbs/$orbId.tsx:43-62` | Orb detail: `useOrb` (GET `/orbs/detail/:id`, use-orbs.ts:25); tradeability `GET /threads/:orbId` (use-orbs.ts:140); `GET /trades/aggregate` (`:57`); sector strategies `useStrategies` (GET `/strategies?sectorId=`). | `GET /orbs/:id` (:476), `GET /orbs/:id/balances` (:444), `GET /sectors/:id/kills` (:396) | 9.2d: `app/src/routes/orbs/$id.tsx`, "Was: `observatory/orbs/$orbId.tsx`" (build-plan.md:859-864). |
| `routes/_main/observatory/strategies/index.tsx:36-122` | Strategy list: `useStrategies` (GET `/strategies?sectorId=`, api/adapters/strategy-studio.ts:85-86); `DELETE /strategies/:id` (api/adapters/strategy-studio.ts:182); New → `/new`. | **none** (templates/deployments; `GET /templates` is new — 9.2e) | 9.2e: "Was: strategy-studio.tsx, strategy-blocks.tsx" (build-plan.md:891) — `app/src/routes/studio/*`. |
| `routes/_main/observatory/strategies/new.tsx:25-101` | New strategy: name + description only, `POST /strategies` (api/adapters/strategy-studio.ts:160-169) then push to the studio. | `POST /templates` (:223) | 9.2e (build-plan.md:890). |
| `routes/_main/observatory/strategies/$strategyId.tsx:23-56` | The studio: `StrategyStudio` organism + `useStrategyTree` (GET `/strategies/:id`, api/adapters/strategy-studio.ts:100-101). | `POST /templates/check` (new — 9.2e) | 9.2e (build-plan.md:891). |

## The studio organism behind those routes

`strategy-studio.tsx` renders `CompileApproval` (`:59`) and `renderBlock` from `strategy-blocks.tsx` (`:60`); `strategy-compile.ts` carries:

- GET `/strategies/:id/validity` (:127), GET `/strategy-blocks/registry` (:67-68), PATCH `/strategies/:id` (name/cycle/placement/…)
- files/blocks CRUD (strategy-studio.ts:348-398)
- GET `/strategies/:id/compilations` (:196-197), POST `/strategies/:id/compile` (:240-243), POST `/strategies/:id/compilations/:cid/approve` (:295-298), POST `/strategies/:id/undeploy` (:340-395)
- **`strategy-blocks.tsx` reads probes** (`useProbes()`, `api/adapters/probes.ts:155-167`): GET `/probes`, POST `/probes/:id/versions`, DELETE `/probes/:id`, POST `/probes/:id/versions/:version/measure` (probes.ts:223-227).

New host: `POST /templates`, `POST /deployments`, `GET /deployments/:id`, `POST /deployments/:id/approve|decline|pause|resume|undeploy` (:223-258), `POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel` (:260-286). **`/probes` is an old-host concept with no new twin** (below). Steps: 9.2e.

## Where 9.3's screens belong in the old app

| New screen (this branch) | Served by | Belongs inside (old app, by file) |
|---|---|---|
| `agentix-93/app/src/routes/controls/policy.tsx` (`/controls/policy`) | `PUT /sectors/:id/policy`, `PUT /orbs/:id/policy` (server.ts:407-415) | `routes/_main/settings.tsx` — a second settings card beside the theme (9.1b: "9.3's controls are drawn with the old atoms and molecules", build-plan.md:725). The old settings page is all preference fields with `profile.settings` (use-profile.ts:10-35); policy is the new host's only per-layer setting. |
| `agentix-93/app/src/routes/controls/price-source.tsx` (`/controls/price-source`) | `GET/PUT /price_source` (server.ts:372-377) | `routes/_main/settings.tsx` — the same card family (it has no per-host twin). |
| `agentix-93/app/src/routes/controls/kills.tsx` (`/controls/kills`) | `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift` (server.ts:396-406) | `routes/_main/observatory/*` — the kills list is sector-scoped standing state; the 9.2d orb page also draws "every kill over it" (build-plan.md:860). The kill screen itself belongs where the sector's standing state is shown. |
| `agentix-93/app/src/routes/controls/threads.tsx` (`/controls/threads`) | `GET /threads`, `POST /threads/:id/revoke` (server.ts:419-512) | `routes/_main/observatory/threads.tsx` — the old threads page is the marketplace; the release list (with trust state, waiting lines, revoke) is its tradespace half (9.2d's install screen sits on the same page's per-thread detail, build-plan.md:866). |
| `agentix-93/app/src/routes/controls/agx.tsx` (`/controls/agx`) | the file a person opens (no host route) | `routes/_main/observatory/threads.tsx` or `routes/_main/actions/index.tsx`'s neighbourhood — per-thread test reports; the old app has no such surface. |
| 9.2a's `app/src/routes/missions/$id.tsx` (`step/9.2a-missions`) | `GET /missions/:id/journal`, `POST /missions/:id/chat`, `POST /journal/:id/feedback` (server.ts:348, 345, 354) | `routes/_main/actions/$actionId.tsx` — it replaces the old mission conversation pane (`:48-90`, Section). |

## Gaps: what the old app shows that no step plans to connect

1. **The agent placement toggle and cadence lever** (`agents.tsx:46-51` levers; `PATCH /strategies/:id { placement | cycle_minutes }`, api/adapters/strategy-studio.ts:230, 270). The new host has no placement or cadence route. 9.2c takes the officer's card and its budget instead (build-plan.md:829-839). **The manager must place this.**
2. **`/probes`** — the probe registry, versioning and measurement (`api/adapters/probes.ts:155-227`), used in the studio's block editor (`components/organisms/strategy-blocks.tsx:218`). The new host has no probe model; 9.1b's wiring table sends probes to `POST /tests` (build-plan.md:718), but that is for submissions, not this registry. **The manager must place this.**
3. **`/portfolio/analytics/:sectorId`** (api/adapters/portfolio-analytics.ts:387) and `/portfolio/:sectorId` (use-portfolio.ts:20) — the analytics service behind the dashboard widgets. 9.1b defers to 8.1a, but the old app's widget registry (`constants/widget-registry.ts:41-146`) has 14 native figure kinds; 9.2b's dashboard is six cards over the new figures route (build-plan.md:794). Which of the 14 survive is unplanned. **The manager must place this.**
4. **`/orbs` create's DEX attach composition** (use-orbs.ts:81-92: `POST /threads { orb_id, type: "dex", provider, enabled, config_json }`). The new host attaches only the network thread at create (`orbs.ts`), and the install screen (9.2d) replaces the flow. The composition has no owner. **The manager must place this.**
5. **`/backtests/strategies`** — the legacy pre-studio strategy list; the old orb page already removed it (`orbs/$orbId.tsx:22-31`: "the legacy hook now has no importers"). 9.1b's rewire table doesn't mention it. **Delete, or place it.**
6. **`POST /missions` (startMission)** — `POST /missions` (server.ts:311) exists on the new host but no old screen starts a mission (old strategies deploy via files). 9.2e's order ticket ("a trade you ask for", build-plan.md:900) needs it. Fine, but the **manager should confirm the ticket is that screen's home**.
7. **`/trades/:id/run-cycle`** (manual cycle trigger, use-trades.ts:125-131). 9.2b's "Ask the scout to look now" writes a `chat` entry instead (build-plan.md:792). **The manager must place this** (it reads "delete", carried below).

## Old-host-only concepts and their nearest new-host meaning

| Old concept | Where it's used | Nearest new-host meaning |
|---|---|---|
| **Accounts** (`/auth/*`, Bearer JWT per user; use-auth.ts:83-141) | every screen's guard (`_main/route.tsx:15-19`) | none — decision 37 / 9.1b "none: the host has no accounts" (build-plan.md:722). The token is one file printed at boot (`host-old/src/composition/host.ts:263`). |
| **Profile + `profile.settings`** (`/profile`, use-profile.ts:76-102; `UserSettings` :20-41) | `settings.tsx` (all fields) | none — 9.1b "none" (build-plan.md:722). The preferences "are stored but not yet honoured" (settings.tsx:29-46); nearest is a local theme (9.1's settings screen). |
| **Probes** (`/probes`, `probes.ts:155-227`) | `strategy-blocks.tsx:218` (block editor picks a probe version) | none — a probe isn't a model; 9.1b's table sends probes to `POST /tests` (build-plan.md:718), but that is for submissions. A probe block's nearest new meaning is a `test` or an `order` block's mode. |
| **Threads as installable instances** (`POST /threads` per orb, `thread_type/registry_name/config_json`, use-orbs.ts:85-92) | orb create; tradeability (`/threads/:orbId`, use-orbs.ts:140) | the release is the unit (`GET /threads`, server.ts:419); the attach is `POST /orbs/:id/threads` (server.ts:498). "Tradeability" (orb has an enabled dex thread) has **no new twin** — an orb's modes come from its threads' manifests (9.2d; capabilities overview). |
| **Strategies with files and blocks** (`/strategies/*`, strategy-studio.ts) | the whole studio | the template is the unit: `POST /templates` (server.ts:223) → deployments (9.2e). |
| **Complications: "compile" / "compilations"** (`strategy-compile.ts`) | `compile-approval.tsx`, `undeploy-dialog.tsx`, the deployer's q | deployments' approval lifecycle (`POST /deployments/:id/approve`, server.ts:242). |
| **Trades as rows** (`/trades/*`, use-trades.ts) | history, actions, agents | missions (server.ts:311-363). |
| **Portfolio snapshots** (`/portfolio/*`, use-portfolio.ts) | dashboard widgets, chart | "Values and balances" rows in the ledger: `POST /sectors/:id/value`, `GET /orbs/:id/balances` (server.ts:380, 444); the six figures are 8.1a. |
| **The marketplace directory** (`/thread-registry`, use-thread-registry.ts:21-44) | `observatory/threads.tsx`, orb-create modal | releases (`GET /threads`, server.ts:419); the install screen is 9.2d. The registry's type grouping (network_infra/dex) has no twin. |

## Notes for P2/P3 (Worker 4)

- **The rewiring is per-hook** and mostly honest mapping (9.1b's table — build-plan.md:709-722). The seams that bite: `useOrbTradeability` (no twin), `/probes`, portfolio analytics, and `run-cycle` (see gaps 1–7).
- **A browser `confirm()`** (`orbs/index.tsx:37`) is the old app's only `window.confirm` — the kit re-skin should use the old Dialog atom instead.
- **The old sidebar** (`components/organisms/app-sidebar.tsx`) is the navigation the map should stay faithful to; the 9.1 frame's sidebar goes (build-plan.md:727).
- **9.3's screens as drawn here** (controls/*) use plain Tailwind; 9.1b's "New screens use the old kit" (build-plan.md:725) and the manager's kit heads-up mean the re-skin is in that step's scope, not mine.

## Manager's decisions (2026-11-21)

Where each gap goes:
1. **Agent placement toggle and cadence:** the new host's explore schedule (6.8b) is set on the deployment. The old toggle stays on the strategy page, showing "Not connected yet: 9.2e", and 9.2e connects it to the deployment's schedule.
2. **`/probes`:** a probe is now a thread's tool or room. The block editor reads the installed threads' manifests (`GET /threads`) in 9.2e. Until then the probe screens show "Not connected yet: 9.2e".
3. **The dashboard's 14 widgets:** 8.1a connects the ones whose figure it builds. The rest stay ported and show "Not connected yet". 8.1a's step lists them by name as owed, so no widget is left without a step.
4. **The orb-create DEX composition:** 9.2d (the install screen) owns it.
5. **`/backtests/strategies`:** the old host's legacy studio list; a test is `POST /tests` now. The screen stays; its call moves to `/tests` in 9.2e.
6. **`POST /missions`:** 7.1, a one-trade deployment ("a trade you ask for").
7. **`run-cycle`:** 9.2b's "Look now".
