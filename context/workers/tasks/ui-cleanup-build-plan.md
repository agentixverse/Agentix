# Build Plan: Observatory Navigation, Threads, Treasury & Strategies UX Cleanup

**Status:** Active  
**Goal:** Execute the agreed product/UI/backend cleanup across Agentix navigation (`Guardrails`, `Treasury`), `Threads`, `Treasury`, and `Strategies` using Workers 1–4 in parallel with **zero overlapping file ownership**, strict bounded-data UI rules, and full test/typecheck gates.

## Standing Rules (All Workers)
1. **Stay strictly inside your assigned file ownership list.** Do NOT edit files owned by another worker.
2. **No commits, no pushes.** Master will review the combined diff and run the final integrated gates.
3. **User-first language only:** Zero internal jargon leaks (`Folder`, `Harness Only`, `Harness-managed`, `v1`/`v2`/`v3`, decorative indices).
4. **Bounded data only on cards:** Never put unbounded `1..N` lists (pairs, modes, threads, orbs) on compact cards.
5. **No colored status lights / dots** on Threads rail rows or Strategy cards.
6. **No `avatar.vercel.sh`:** Keep native release-bundled thread icons + local deterministic `ThreadIcon` fallback.

---

## Worker Scope & Capability Map

| Worker | Model / Tier | Lane | Owned Files |
|---|---|---|---|
| **Worker 1** | `pi` / `meta/muse-ember-1.0` | **Threads UI Polish** | `app/src/routes/_main/observatory/threads/route.tsx`, `app/src/routes/_main/observatory/threads/index.tsx`, `app/src/threads/catalog.ts`, `app/src/threads/catalog.test.ts` (new/updated) |
| **Worker 2** | `pi` / `meta/muse-ember-1.0` | **Guardrails Merge + Treasury Route & Copy** | `app/src/routes/_main/observatory/guardrails.tsx` (new), delete `app/src/routes/_main/observatory/kills.tsx` & `policy.tsx`, move `app/src/routes/_main/treasury/*` → `app/src/routes/_main/observatory/treasury/*`, `app/src/components/organisms/app-sidebar.tsx`, `app/src/components/organisms/orb-create-modal.tsx`, `app/src/routeTree.gen.ts` |
| **Worker 3** | `antigravity_agy_ibk` / `gemini-4-neon` | **Host Backend Fixes & Tests** | `host-old/src/wallet/treasury-service.ts`, `host-old/src/threads/releases.ts`, `host-old/src/reflex/reflex.ts`, `host-old/src/tradespace/templates.ts` (or wherever `listTemplateFiles` lives), `host-old/src/api/server.ts`, `host-old/tests/integration/treasury-host.test.ts`, `host-old/tests/unit/release-waiting-dedup.test.ts` (new) |
| **Worker 4** | `antigravity_agy_ibk` / `gemini-4-neon` | **Strategies Unified Grid, Card Redesign, Duplicate & Plain-English Protection** | `app/src/api/hooks/use-deployments.ts`, `app/src/api/hooks/use-templates.ts`, `app/src/strategies/strategy-metrics.ts`, `app/src/strategies/strategy-metrics.test.ts`, `app/src/components/molecules/strategy-card.tsx`, `app/src/components/molecules/strategy-card.test.tsx` (new), `app/src/components/organisms/strategy-list.tsx`, `app/src/routes/_main/observatory/strategies/index.tsx`, `app/src/components/strategy-builder/live-overlays.tsx`, `app/src/components/strategy-builder/live-details.tsx`, `app/src/modes/spot/order-panel.tsx`, `app/src/journal/entries.tsx` |

---

## Detailed Task Specs

### Worker 1 — Threads UI Polish
1. **Remove `"Browse threads"` link** from the left rail header in `app/src/routes/_main/observatory/threads/route.tsx` (keep only the Search input in the rail top bar; breadcrumb handles navigating back to `/observatory/threads`).
2. **Remove status icon dots/lights** from `RailRow` in `app/src/routes/_main/observatory/threads/route.tsx` (remove the green/amber `size-2 rounded-full` dot; sections already distinguish `Needs you` / `Installed` / `Available`).
3. **Deduplicate waiting (`scanned`) rows in UI:**
   - Add a pure helper `latestWaitingReleases<T extends { name: string; version: string; id?: number; hash: string; state: string }>(releases: readonly T[]): T[]` in `app/src/threads/catalog.ts`.
   - Filter to `state === "scanned"`, then keep **at most one** entry per `name`: highest semver first, breaking ties by highest `id` (or later array index if `id` absent).
   - Use `latestWaitingReleases` in both `threads/route.tsx` (`Needs you` rail section) and `threads/index.tsx` (`threads-waiting` banner).
   - Add unit tests in `app/src/threads/catalog.test.ts` covering duplicate `2.0.0 scanned` rows with same/different versions.
4. **Make groups collapsible** (end-user-first):
   - In `threads/route.tsx`: make each rail section (`Needs you`, `Installed`, `Available`) collapsible via an accessible `<button type="button" aria-expanded={...}>` header with a crisp chevron (`ChevronDown` rotating `-rotate-90` when collapsed). All expanded by default; if `Needs you` has items and wasn't explicitly collapsed, keep it open.
   - In `threads/index.tsx`: make each category section (`Exchanges`, `Paper`, `Indicators`, etc.) collapsible with the same clean chevron disclosure (all expanded by default, showing row count).
5. **Match History's `<Tabs>` UI** on `threads/index.tsx`:
   - Replace the custom `rounded-full` `<button role="tab">` filter pills (`all | installed | available`) with `<Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>` + `<TabsList className="w-fit">` + `<TabsTrigger>` imported from `@/components/atoms/tabs` (exact visual style of `app/src/routes/_main/history.tsx:223-228`).
   - Show counts cleanly inside each `TabsTrigger` (`font-mono text-[11px] text-muted-foreground tabular-nums`).
6. **Do NOT touch `ThreadIcon` or add `avatar.vercel.sh`**. Do NOT edit `routeTree.gen.ts`.
7. **Verification:** `cd app && bun test src/threads/ src/api/hooks/use-thread-registry.test.ts`.

---

### Worker 2 — Guardrails Merge + Treasury Route & Copy
1. **Create `app/src/routes/_main/observatory/guardrails.tsx`** merging `kills.tsx` and `policy.tsx`:
   - Route: `createFileRoute("/_main/observatory/guardrails")` with `validateSearch` supporting `?tab=kills | policy` (default `"kills"` when standing kills exist OR default `"policy"` / `"kills"` cleanly — default `"kills"` so emergency brakes are 1 click away, with `?tab=policy` switching straight to Policy!).
   - Use History's `<Tabs value={activeTab} onValueChange={...}><TabsList className="w-fit">` with two tabs:
     - `Kill switch` (show live standing count badge when `(kills.data?.length ?? 0) > 0`)
     - `Policy`
   - Preserve ALL functionality, forms, confirmations, error handling, and `data-testid` attributes (`kills-page` / `policy-page` / `tradespace-policy-section` / `tradespace-max-at-risk` / `tradespace-add-threshold` / `tradespace-policy-save`) from both `kills.tsx` and `policy.tsx`.
   - Page header: title **`Guardrails`**, subtitle `"Emergency stops and risk limits for your tradespace, sectors, and orbs."`
   - Delete `app/src/routes/_main/observatory/kills.tsx` and `app/src/routes/_main/observatory/policy.tsx`.
2. **Move Treasury route to `/observatory/treasury` and remove `"Folder"` naming:**
   - Move `app/src/routes/_main/treasury/index.tsx` → `app/src/routes/_main/observatory/treasury/index.tsx` (update `createFileRoute("/_main/observatory/treasury/")`).
   - Move `app/src/routes/_main/treasury/treasury.test.tsx` → `app/src/routes/_main/observatory/treasury/treasury.test.tsx` (update relative imports).
   - Remove the empty `app/src/routes/_main/treasury/` directory.
   - In `app/src/routes/_main/observatory/treasury/index.tsx`:
     - Keep page title **`Treasury`**.
     - Remove `"Folder"` / `"Orb folders"` from all user-facing copy and icons:
       - Subtitle: `"Orb wallets, addresses, networks, and wallet engines for this sector."`
       - First tab: value `"orbs"`, label `Orbs ({orbs.length})` (was `Folders (...)`).
       - Loading text: `"Loading sector orbs..."`
       - Empty text: `"No wallet-backed orbs in this sector yet. Create an orb with a wallet thread to provision an address."`
       - Replace `<Folder>` icon on each orb card with `<Wallet>` (or clean orb/wallet icon) and rename local `OrbFolderCard` → `OrbWalletCard`. Keep `data-testid={`orb-folder-${orb.orbId}`}` OR update `treasury.test.tsx` consistently (prefer keeping `data-testid` or updating `treasury.test.tsx` cleanly and verifying all tests pass).
     - **Leave the other 3 tabs (`Engines`, `Allowlist`, `Chains`) and backend API URL (`/sectors/:id/treasury/folders`) untouched.**
3. **Update navigation & links:**
   - `app/src/components/organisms/app-sidebar.tsx`:
     - Remove top-level `{ title: "Treasury", url: "/treasury", icon: Wallet }`.
     - Inside `Observatory.items`: add `{ title: "Treasury", url: "/observatory/treasury" }`, and replace `{ title: "Policy", url: "/observatory/policy" }` + `{ title: "Kills", url: "/observatory/kills" }` with `{ title: "Guardrails", url: "/observatory/guardrails" }`.
     - Update the sector context menu navigate calls (around lines 669 & 678): navigate to `to: "/observatory/guardrails", search: { tab: "policy" }` and `to: "/observatory/guardrails", search: { tab: "kills" }`.
   - `app/src/components/organisms/orb-create-modal.tsx`:
     - Update both `href="/treasury"` links (lines 311 & 474) to `href="/observatory/treasury"`.
4. **Regenerate TanStack routes:** run `cd app && bun run generate-routes` to update `app/src/routeTree.gen.ts`.
5. **Verification:**
   - `cd app && bun test src/routes/_main/observatory/treasury/treasury.test.tsx src/controls/policy.test.ts src/components/organisms/orb-create-modal.test.tsx`
   - `rg -n '"/treasury"|/observatory/kills|/observatory/policy' app/src/` → verify zero stale route links remain.

---

### Worker 3 — Host Backend Fixes & Tests (`host-old/` only)
1. **Filter non-treasury orbs out of `listFolders(sectorId)`** in `host-old/src/wallet/treasury-service.ts`:
   - Problem: `listFolders()` runs `SELECT id, name, sector_id, state FROM orbs WHERE sector_id = ? ORDER BY id`, returning paper orbs (`paper-net`) and CEX API-key orbs (`binance-testnet`, `truemarkets-uat`) that do not use Agentix wallet custody.
   - Fix:
     - Determine each orb's thread custody from `instances` + `thread_registry` (LEFT JOIN `instances i ON i.id = o.instance_id` LEFT JOIN `thread_registry tr ON tr.hash = i.release_hash` → `json_extract(tr.manifest, '$.network.custody')`). If `o.instance_id` is NULL, fall back to checking any `installed` release in `thread_registry` matching `json_extract(manifest, '$.network.id') = o.network`.
     - Include an orb in `listFolders(sectorId).orbs` **if and only if**:
       - `addrsByOrb.has(o.id)` (it has at least one active unreleased row in `orb_addresses` — guarantees **P16** archived orbs/sectors with funds stay visible and preserves all tests that seed `orb_addresses` directly!), **OR**
       - `o.state !== "archived"` AND resolved `custody === "wallet"` (matches `threadNeedsTreasuryWallet` in `orb-create-modal.tsx`).
   - Add a clear test in `host-old/tests/integration/treasury-host.test.ts` verifying:
     - A paper orb (`custody: "thread"`) and a CEX orb (`custody: "thread"`) with no addresses are **excluded** from `listFolders(sectorId)`.
     - An active wallet-custody orb (`custody: "wallet"`) with no addresses yet IS **included**.
     - An archived orb WITH addresses IS **included** (P16), whereas an archived orb with NO addresses is **excluded**.
2. **Retire duplicate stale `scanned` rows cleanly** in `host-old/src/threads/releases.ts`:
   - Keep `releaseMachine` (`host-old/src/lifecycle/machines.ts`) untouched and 100% faithful to `state-machine.mdx` (`scanned -> trusted | declined`).
   - Add helper `retireStaleScanned(db, name, keepHash, version)`: finds rows in `thread_registry` where `name = ? AND state = 'scanned' AND hash != ?` and `Bun.semver.order(row.version, version) <= 0`, and transitions each via `move(db, releaseMachine, "thread_registry", row.id, "scanned", "declined")`.
   - Call `retireStaleScanned`:
     - In `admit()` when a new release lands in `scanned` AND is NOT a downgrade (`!older`), AND when `admit()` auto-installs a release.
     - In `trustRelease()` inside the transaction right after installing `r`.
   - Verify downgrades still stay `scanned` without disturbing newer `scanned` releases (`sandbox.workerd.test.ts:537`).
   - Add unit test `host-old/tests/unit/release-waiting-dedup.test.ts` verifying:
     - Repeated edits to a waiting `2.0.0` bundled thread leave only **1** `scanned` row (older `2.0.0` hashes move to `declined`).
     - Trusting a `2.0.0` release also retires any older `scanned` rows of the same thread (`<= 2.0.0`).
     - A `0.9.0` downgrade stays `scanned` and does NOT retire a waiting `2.0.0` row.
3. **Expose honest timestamps for Strategy Cards:**
   - Check `host-old/src/reflex/reflex.ts` (`DeploymentRow`) and `host-old/src/api/server.ts` (`GET /deployments` / `GET /deployments/:id` serializer): include `created_at: number` from `deployments.created_at`.
   - Check `listTemplateFiles` (in `host-old/src/tradespace/` or `host-old/src/reflex/`): include `updated_at: number` (max `template_versions.created_at` or `created_at`) on `GET /templates` entries if not already present.
4. **Verification:**
   - `cd host-old && bunx tsc --noEmit`
   - `cd host-old && bun test tests/integration/treasury-host.test.ts tests/unit/solana-host.test.ts tests/unit/rules.test.ts tests/unit/release-waiting-dedup.test.ts tests/integration/sandbox.workerd.test.ts`

---

### Worker 4 — Strategies Unified Model, Card Redesign, Duplicate & Plain-English Protection (`app/` only)
1. **Types for timestamps:**
   - Add optional `created_at?: number` to `HostDeployment` in `app/src/api/hooks/use-deployments.ts`.
   - Add optional `updated_at?: number` to `TemplateFile` in `app/src/api/hooks/use-templates.ts`.
2. **Unified Strategies page — remove `Active` / `Stopped` tabs & `Running` / `Library` split:**
   - Update `app/src/routes/_main/observatory/strategies/index.tsx`:
     - Remove `viewFilter` tabs (`Active` / `Stopped`) and remove separate `Running` / `Library` sections.
     - Render ONE unified `<StrategyList>` grid of all strategies in the sector, ordered deterministically:
       1. Halted or `awaiting_approval`
       2. Live (`deployed`, `fitting`, `winding_down`) & `paused`
       3. Not deployed (`kind === "template"`)
       4. Stopped (`state === "stopped"`)
     - Update page subtitle from `"Automated trading strategies with venue-resting protection."` to `"Automated strategies for this sector."`
     - Update empty-state copy in `app/src/components/organisms/strategy-list.tsx` to remove `"with venue-resting protection."` → `"Create your first strategy, configure it in Studio, and deploy when ready."`
3. **Unified, Strictly-Bounded, Zero-Dot Two-Tone Strategy Card** (`app/src/components/molecules/strategy-card.tsx` + `app/src/strategies/strategy-metrics.ts`):
   - Keep the two-tone silhouette (`rounded-2xl bg-card` upper body + recessed `border-t border-border/60 bg-muted/35 dark:bg-black/20` bottom chin).
   - **STRICTLY ZERO:**
     - Zero colored status dots (`rounded-full bg-emerald-500` / `bg-amber-500` etc.) anywhere on the card!
     - Zero unbounded lists (no `spot` fallback, no `ETH/USDC Pair`, no `1m Interval`, no `paper-net` / orb / thread names).
     - Zero version strings (`v1`/`v2`/`v3`) and zero decorative index numbers (`01`).
     - Zero protection posture badge on the card.
   - **Upper card header:**
     - Left: Strategy display name (`truncate font-outfit text-xl font-semibold tracking-tight`). No technical subtitle underneath!
     - Right: Quiet `•••` (`MoreHorizontal`) `DropdownMenu` button (stop click propagation so clicking the menu never navigates!) offering:
       - **`Duplicate`**: clones the strategy's `agentix: 2` JSON doc with a unique name (`<name>-copy`, or `<name>-copy-2`, etc., updating both `doc.name` and payload `name`), calls `createTemplateRequest`, invalidates `["templates"]`, and shows a `sonner` toast!
       - When deployed (`state === "deployed"`): **`Pause`** (`pauseDeploymentRequest` + invalidate `["deployments"]`).
       - When paused (`state === "paused"`): **`Resume`** (`resumeDeploymentRequest` + invalidate `["deployments"]`).
       - When active (`deployed | paused | awaiting_approval | fitting`): **`Stop`** (`undeployDeploymentRequest` + invalidate `["deployments"]`, surfacing `asUndeployQuestion` cleanly via toast if open positions exist).
   - **Upper card focal body:**
     - **Halted (by a Guardrail):** Alert icon + guardrail halt reason (`line-clamp-2`).
     - **Deployment with trades (`totalTrades > 0 || totalPnl !== null`):** Big typographic **Realized P&L** (left) + **Win rate** & `{N} trades` (right).
     - **Active deployment with 0 trades:** Clean typographic state (`Watching` for `deployed`, `Paused`, `Needs approval`, `Winding down`, `Fitting`) + subtitle (`{N} open` if open positions exist, else `No trades yet`).
     - **Not deployed:** Plain-English 2-line description (`summary.directions` or `doc.description` if present, `line-clamp-2`), else calm `Not deployed` + `Open to configure and deploy`.
     - **Stopped with 0 trades:** Calm `Stopped` + `No trades taken`.
   - **Tiny recessed bottom chin (`bg-muted/35 dark:bg-black/20`) — Left & Right (strictly bounded, zero dots):**
     - **Left (State + Exposure — plain text only):**
       - Halted → `Halted`
       - Needs approval → `Needs approval`
       - Deployed + `activeTrades > 0` → `Live · ${activeTrades} open`
       - Deployed + flat → `Live · Flat`
       - Paused + `activeTrades > 0` → `Paused · ${activeTrades} open`, else `Paused`
       - Winding down → `Winding down`
       - Fitting → `Fitting`
       - Not deployed → `Not deployed`
       - Stopped → `Stopped`
     - **Right (Recency or Action — strictly bounded, no version numbers):**
       - Halted or Needs approval → `Review →`
       - Deployment has `upgrade` → `Update ready`
       - Deployed + `lastTradeAt` (from matched trades' `closed_at` / `updated_at` / `created_at`!) → `Last trade ${formatRelative(lastTradeAt)}`
       - Deployed + no trades → `deployment.created_at ? Active ${formatDuration(deployment.created_at)} : "Watching"`
       - Paused → `deployment.created_at ? Active ${formatDuration(deployment.created_at)} : "Paused"`
       - Not deployed → `Edited ${formatRelative(updated_at ?? created_at)}` (or `Draft` if timestamp missing)
       - Stopped → `Ended ${formatShortDate(lastTradeAt ?? deployment.created_at)}` (or `Stopped`)
   - Extend `StrategyTradeLike` & `computeStrategyMetrics` in `strategy-metrics.ts` to compute `lastTradeAt: number | null` from trades' `closed_at` / `created_at` / `opened_at` (ISO or epoch ms).
   - Add pure `buildUnifiedStrategyList(...)` (or keep `buildStrategyCatalog` + export unified flat sorted `items` array) so all tests stay crystal clear.
4. **Plain-English Protection Sentences (Detail & Deploy Review ONLY — kill ALL `"Harness"` jargon!):**
   - Add pure helper `describeProtectionPosture(posture: ProtectionPosture): string` in `app/src/strategies/strategy-metrics.ts`:
     - `"venue"` | `"venue_and_harness"` → `"Stop-losses sit on the exchange, so open positions stay protected even if Agentix goes offline."`
     - `"harness_only"` → `"Exits only run while Agentix is online — if your machine goes offline, open positions won't close automatically."`
     - `"none"` → `"This strategy opens positions without a stop-loss or exit rule."`
   - Update:
     - `app/src/components/strategy-builder/live-overlays.tsx` (`pre-deploy-protection-banner`): replace raw `p.posture.replace(/_/g, " ")` badge and `"Harness-managed exit only"` / `"harness exit(s)"` strings with `describeProtectionPosture(p.posture)` and clean plain-English text (zero `"harness"` words!).
     - `app/src/components/strategy-builder/live-details.tsx` (lines 792–815): replace `"exits will be harness-managed"` and `protectionForNode.posture.replace(/_/g, " ")` with plain-English protection copy (`describeProtectionPosture`).
     - `app/src/modes/spot/order-panel.tsx` (line 129): replace `"Harness-managed · Agentix online"` with `"Agentix exit · requires Agentix online"` (zero `"Harness"`!).
     - `app/src/journal/entries.tsx` (line 128): replace `'Harness exit filled'` with `'Strategy exit filled'`.
5. **Tests & Verification:**
   - Update `app/src/strategies/strategy-metrics.test.ts` to test unified ordering, `lastTradeAt`, `describeProtectionPosture`, and bounded fields.
   - Add `app/src/components/molecules/strategy-card.test.tsx` asserting:
     - Zero status dots (`rounded-full` dot elements absent), zero `Harness Only`, zero `spot`, zero `Pair`, zero `Interval`, zero `v1`/`v2`/`v3`, zero thread/orb names on cards.
     - Correct two-tone chin values for Live (open vs flat), Halted, Not deployed, Stopped.
     - `Duplicate` menu item calls `createTemplateRequest` with cloned JSON doc and unique copy name.
   - Run `cd app && bun test src/strategies/ src/components/molecules/strategy-card.test.tsx`.

---

## Master Final Integration Gate (After All 4 Workers Finish)
1. `cd app && bun run generate-routes && bunx tsc --noEmit && bun test`
2. `cd host-old && bunx tsc --noEmit && bun test tests/integration/treasury-host.test.ts tests/unit/solana-host.test.ts tests/unit/rules.test.ts tests/unit/release-waiting-dedup.test.ts tests/integration/sandbox.workerd.test.ts`
3. Verify zero residual jargon/broken links (`rg -n "Harness Only|Harness-managed|Orb folders|Browse threads|/observatory/kills|/observatory/policy" app/src/`).
4. Review `git status` & `git diff --stat` and report to user (no push).
