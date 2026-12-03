# Core Web App Boot, Sensible Defaults & Backend-to-Frontend Wiring Plan

**Audit baseline:** `main` @ `/Users/kelvx/Dev/projects/hackathons/agentix`  
**Scope:** Fresh boot (`dev:host` + `dev:app`), sensible-defaults bootstrap, and every core backend-to-frontend connection.  
**Out of scope:** `/settings` and visual/CSS polish (explicitly deferred).

---

## 1. Fresh Boot & Sensible Defaults Audit

### What happens today on a fresh `AGENTIX_DATA_DIR`
Running `bun run dev:host` + `bun run dev:app`:
1. **Dev proxy mismatch (BLOCKER):** `app/src/api/client.ts:94` strips the `/api` prefix and sends bare paths (`/sectors`, `/orbs`, `/missions`, `/threads`, `/tradespace/policy`, `/ready`, etc.). `app/vite.config.ts:19` only proxies `'/api': 'http://127.0.0.1:4848'`. Every API call from `dev:app` (port 5173) hits Vite's SPA fallback and receives `index.html` instead of JSON (`res.json().catch(() => null)` silently returns `null`).
2. **Token / auth handoff friction:** `host-old/src/composition/host.ts:324` logs `http://127.0.0.1:4848/#token=<64-hex>` to stdout. Opening `http://localhost:5173/` has no `#token=` fragment, so `app/src/client.tsx:7` (`captureToken()`) stores nothing, `getAuthToken()` returns `null`, and `_main/route.tsx:16` bounces the user to `/?auth=login` → `WelcomeScreen` → `/onboarding`, which tries to call `POST /sectors` without a token and 401s.
3. **Empty tradespace on first boot:** Even with a valid token:
   - `discoverReleases()` (`host-old/src/composition/host.ts:219`) discovers the 4 bundled threads in `threads/` (`paper-net`, `paper-dex`, `indicators`, `binance-testnet`), but leaves them in `scanned` state until trusted.
   - Zero sectors, zero orbs, zero deployments, zero missions, no price source set (`GET /price_source` → `{ thread: null }`).
   - Dashboard (`/dashboard`) is blank; sidebar has "No Sectors"; Observatory Orbs/Threads/Agents and History are empty.

### Sensible-Defaults Bootstrap Design
**Where it lives:** `host-old/src/composition/seed.ts` (invoked from `host-old/src/main.ts` or gated inside `host.start()` after the door opens, **only** when `AGENTIX_SEED_DEFAULTS=1` — set in root `package.json` `dev:host` script — and **never** in `host-old/tests/fixtures/host.ts` or `NODE_ENV=test`).

**Idempotency:**
- Deterministic `command_id`s (`seed:sector:paper`, `seed:orb:paper-main`, `seed:template:sample`, `seed:deployment:sample`) + row-existence guard (`SELECT COUNT(*) FROM sectors` > 0 → no-op). Re-running `bun run dev:host` on an existing `.data/` is a strict no-op.
- **What it seeds (in order):**
  1. **Trust bundled threads:** `trustRelease()` for `paper-net`, `paper-dex`, `indicators`, `binance-testnet` (all 4 in `threads/`).
  2. **Set price source:** `setPriceSource(db, "paper-net")` (or whichever bundled thread declares `market_data.quotes`).
  3. **Create Paper Sector:** `POST /sectors` equivalent (`name: "Paper Trading"`, `mode: "paper"`, `command_id: "seed:sector:paper"`).
  4. **Create & Connect Paper Orb:** `createOrb` (`sector_id`, `name: "Paper Desk"`, `network: "paper-net"`, `extensions: ["paper-dex", "indicators"]`, `starting: [{ asset: "fiat:usd", amount: "100000000000", decimals: 8 }]` = $1,000 paper balance) + trigger `onOrbCreated(orb.id)` so it transitions `created → connected`.
  5. **Seed sample Template + Deployment:** Save a minimal valid strategy template (`createTemplateFile`) and create + approve one paper deployment (`createDeployment` + `approveDeployment`) so the app boots with a live deployment and journal entries.
- **Dev token handoff (`dev:app`):**
  - In `app/vite.config.ts`, add a dev-only Vite middleware (or proxy) that:
    1. Proxies all host API prefixes (`/health`, `/ready`, `/sectors`, `/orbs`, `/missions`, `/threads`, `/templates`, `/deployments`, `/tests`, `/issues`, `/adjustments`, `/actions`, `/journal`, `/tradespace`, `/price_source`, `/sandboxes`, `/bus`) to `http://127.0.0.1:${process.env.AGENTIX_PORT ?? 4848}`.
    2. In `vite` dev mode only (`command === 'serve'`), reads `<dataDir>/api.token` and injects it via a dev-only endpoint (`/__dev/token` or HTML meta tag) that `app/src/client.tsx` falls back to *only* when `import.meta.env.DEV && !getToken()`. Production builds (`bun run build:app`) never include it.

---

## 2. Core Backend-to-Frontend Wiring Audit

Every mismatch between `app/src/` and `host-old/src/api/server.ts`:

| Area | `app` file:line | What `app` calls / does | `host-old/src/api/server.ts` reality | Severity / Fix |
|---|---|---|---|---|
| **Dev Proxy** | `app/vite.config.ts:19` | Only proxies `/api` | Host serves routes at root (`/sectors`, `/orbs`, `/missions`, …), no `/api` prefix | **P0 Blocker.** Proxy all host route prefixes in `vite.config.ts`. |
| **Profile / Format** | `app/src/api/hooks/use-profile.ts:80,92`, `app/src/hooks/use-format.ts:37` | `GET /profile`, `PUT /profile` | **Does not exist** in `server.ts` (404 on every screen that uses `useFormat`). | **P1.** Remove `/profile` network calls; return local defaults (`USD`, `en-US`, local timezone) in `use-profile.ts` / `use-format.ts`. |
| **Dashboard Analytics** | `app/src/api/adapters/portfolio-analytics.ts:388`, `analytics-widgets.tsx`, `chart-area-interactive.tsx:86` | `GET /portfolio/analytics/${sectorId}` | **Does not exist** in `server.ts`. Real endpoints are `GET /sectors/:id/figures` (:580) and `GET /sectors/:id/value` (:566). | **P1.** Rewire `portfolio-analytics.ts` / dashboard widgets to `GET /sectors/:id/figures` + `GET /sectors/:id/value` and remove `"Not connected yet: 8.1a"` stubs (`dashboard-widgets.tsx:24`, `chart-area-interactive.tsx:120`). |
| **Orb Creation** | `app/src/api/hooks/use-orbs.ts:80-95` | `POST /orbs` drops `dex_registry_id` and toasts `"DEX attach: Not connected yet: 9.2d"` | `POST /orbs` (:692) accepts `CreateOrb` (`z.strictObject` with `command_id`, `sector_id`, `name`, `network`, `extensions?`, `starting?`, `costs?`); `POST /orbs/:id/threads` (:721) also exists. | **P1.** Pass `extensions: dex_registry_id ? [dex_registry_id] : undefined` and `command_id: crypto.randomUUID()` on `POST /orbs`; remove 9.2d stub toast. |
| **Orb Secrets & Deposit** | `app/src/routes/_main/observatory/orbs/$orbId.tsx`, `app/src/api/hooks/use-orbs.ts` | No UI or hook for secrets or paper deposits | `GET /orbs/:id/secrets` (:657), `PUT /orbs/:id/secrets/:sub` (:643), `POST /orbs/:id/deposit` (:716) all exist. | **P2.** Add `useOrbSecrets`, `putOrbSecretRequest`, `depositOrbRequest` in `use-orbs.ts` and wire simple controls on `$orbId.tsx`. |
| **Controls Navigation** | `app/src/components/organisms/app-sidebar.tsx:28-78` | Sidebar only links Dashboard, Observatory (Orbs/Threads/Agents), History, Documentation, Settings. | `/controls/policy`, `/controls/kills`, `/controls/threads`, `/controls/price-source`, `/controls/agx` exist as routes but have **no sidebar links**. | **P1.** Add a "Controls" group in `app-sidebar.tsx` linking Policy, Kills, Threads, Price Source. |
| **Agents Screen** | `app/src/routes/_main/observatory/agents.tsx:164` | Shows `"Not connected yet: 8.2a"` placeholder | Compliance officer card is live (`GET /sectors/:id`, `PUT /sectors/:id/policy`, `GET /sectors/:id/issues?state=resolved`), and deployments/missions are live. | **P2.** Replace 8.2a placeholder with active deployments + mission scouts summary from `GET /deployments?sector_id=` and `GET /sectors/:id/missions`. |
| **Mission Stream** | `app/src/api/hooks/use-trades.ts:208,238` | Parameter named `tradeId` but calls `/sectors/${tradeId}/stream` (`$actionId.tsx:74` passes `trade?.sector_id`) | `GET /sectors/:id/stream` (:542) is sector-scoped. Works when caller passes `sector_id`, but naming is a footgun. | **P3.** Rename param to `sectorId` in `useTradeStream` so future callers don't pass a mission ID. |
| **Strategy Builder API** | `app/src/api/hooks/use-templates.ts`, `use-deployments.ts`, `use-tests.ts` | Existing hooks cover `GET /templates`, `POST /templates/check`, `POST /templates/:id/chat`, `POST /templates/proposals/:entry/approve\|reject`, `GET/POST /deployments`, `approve/decline/pause/resume/undeploy/upgrade`, `POST/GET/cancel /tests`. | **Missing hooks** for `server.ts` routes: `POST /templates` (:254, save new template), `POST /templates/:id/copy` (:379), `POST /templates/save-group` (:383), `POST /deployments/:id/chat` (:344), `POST /deployments/:id/compare` (:407). | **P1 (for M4).** Add these 5 request functions + hooks so the incoming Strategy Builder mockup can wire directly to live host endpoints. |

### Verified Working (no mismatch)
- **Sectors:** `GET /sectors` (:673), `POST /sectors` (:676), `GET /sectors/:id` (:680), `GET /sectors/:id/stream` (:542) — all match `use-sectors.ts`.
- **Threads:** `GET /threads` (:636), `POST /threads/:id/trust` (:729), `POST /threads/:id/decline` (:732), `POST /threads/:id/revoke` (:735) — all match `use-threads.ts` & `/observatory/threads/$id`.
- **Missions / Actions:** `GET /missions` (:468), `GET /sectors/:id/missions` (:593), `GET /missions/:id` (:476), `POST /missions/:id/close` (:481), `POST /missions/:id/stop` (:533), `POST /missions/:id/chat` (:506), `POST /missions/:id/answer` (:515), `GET /missions/:id/journal` (:521), `POST /journal/:id/feedback` (:527) — all match `use-trades.ts` & `actions/$actionId.tsx`.
- **Issues & Kills & Policy:** `GET /sectors/:id/issues` (:484), `GET /issues` (:487), `GET /issues/:id` (:490), `POST /issues/:id/chat|dismiss` (:493,:496), `POST /adjustments/:id/approve|reject` (:500,:503), `POST /orbs/:id/accept_balances|outside_care|adopt` (:422,:449,:454), `POST /missions/:id/accept_position` (:427), `POST /actions/:id/write_off` (:536), `GET /sectors/:id/kills` (:590), `POST /sectors/:id/kill|lift` (:597,:602), `GET/PUT /tradespace/policy` (:605,:608), `PUT /sectors/:id/policy` (:615), `PUT /orbs/:id/policy` (:627) — all match `use-issues.ts` and `routes/controls/*`.

---

## 3. Ordered Implementation Milestones

### M1 — Boot, Dev Proxy & Sensible Defaults
1. Fix `app/vite.config.ts` proxy to forward all host API routes + add dev-only token handoff (`/__dev/token`) read in `app/src/client.tsx` under `import.meta.env.DEV`.
2. Add `host-old/src/composition/seed.ts` gated by `AGENTIX_SEED_DEFAULTS=1` (enabled in root `package.json` `dev:host`, never in tests): idempotently trusts bundled threads, sets `price_source`, creates Paper Sector, creates + connects Paper Orb with $1,000 paper balance, and seeds 1 sample template + approved deployment.
3. Remove `GET /profile` / `PUT /profile` calls from `use-profile.ts` so no screen fires 404s on boot.
- **Verify:** Fresh `AGENTIX_DATA_DIR=$(mktemp -d) bun run dev:host` + `bun run dev:app` → open `http://localhost:5173/` → lands directly on `/dashboard` with "Paper Trading" active, zero 401/404s in network tab.

### M2 — Orbs, Threads, Sectors & Controls Navigation
1. Fix `useCreateOrb` (`app/src/api/hooks/use-orbs.ts:80-95`) to pass `command_id` and `extensions` on `POST /orbs` and remove the 9.2d stub toast.
2. Add `useOrbSecrets`, `putOrbSecretRequest`, and `depositOrbRequest` to `use-orbs.ts` and wire them into `/observatory/orbs/$orbId`.
3. Add Controls nav group (`/controls/policy`, `/controls/kills`, `/controls/threads`, `/controls/price-source`) to `app/src/components/organisms/app-sidebar.tsx`.
- **Verify:** Create a new paper orb with `paper-dex` attached, deposit paper USD, attach/detach an extension thread, inspect `/observatory/threads` and `/controls/*` — all 200 OK.

### M3 — Dashboard, Missions, Agents, Issues & Kills
1. Rewire `app/src/api/adapters/portfolio-analytics.ts` from dead `GET /portfolio/analytics/:id` to `GET /sectors/:id/figures` + `GET /sectors/:id/value`; remove `"Not connected yet: 8.1a"` stubs.
2. Replace `"Not connected yet: 8.2a"` on `/observatory/agents` with live deployment/mission-scout cards.
3. Rename `useTradeStream(tradeId)` → `useTradeStream(sectorId)` for clarity.
- **Verify:** Visit `/dashboard`, `/actions`, `/actions/:id`, `/history`, `/observatory/agents`, `/issues/:id`, `/controls/kills` against the booted host — zero 404s, zero `"Not connected yet"` placeholders, live SSE stream connected.

### M4 — Strategy Builder API Wiring (Ready for Worker 6 Mockup)
1. Add missing template/deployment/compare request functions & hooks in `app/src/api/hooks/use-templates.ts` and `use-deployments.ts`:
   - `createTemplateRequest` (`POST /templates`)
   - `copyGroupRequest` (`POST /templates/:id/copy`)
   - `saveGroupRequest` (`POST /templates/save-group`)
   - `deploymentChatRequest` (`POST /deployments/:id/chat`)
   - `compareDeploymentRequest` (`POST /deployments/:id/compare`)
2. Run `bun run check` (`@agentix/app`, `@agentix/host-old`, `@agentix/kernel`) and an end-to-end smoke script hitting every route above against a real host.
