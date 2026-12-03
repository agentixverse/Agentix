# UI Audit & Stack Fix Report — Slice 2: Orbs, Threads & Agents

- **Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-ui-orbs` (`feat/ui-audit-orbs`)
- **Audit Method:** Real browser audit via Arc Debug CDP (`--port 9227`) against live host (`:4848`) + live app (`:3000`), re-verified against worktree Vite (`:3005`).

## Pages Audited

1. `/observatory/orbs`
2. `/observatory/orbs/$orbId` (`/observatory/orbs/1`)
3. `/observatory/threads`
4. `/observatory/threads/$id` (`/observatory/threads/cac5900c6f0940e35f5d714062e0dab33ec159a5e2efb79e3f8e3ee77ceb8a65`)
5. `/observatory/agents`

## Bugs Found & Fixed

### 1. CRITICAL — Orbs Cannot Open (`/observatory/orbs/$orbId` crashes)
- **Symptom:** Clicking any orb card (e.g., Paper Desk → `/observatory/orbs/1`) immediately crashed into the error boundary: `Something broke on this screen. Cannot read properties of undefined (reading 'length')`.
- **Root Cause (Full Stack Trace):**
  - `host-old/src/api/server.ts:662-673` (`GET /orbs/:id/balances`) delegates to `views.orbBalances(orb.id)` in `host-old/src/trading/figures.ts:184-208`.
  - The host returns a **JSON array** (`[]` when empty, or `{ asset: string, amount: MoneyWire, usd?: MoneyWire, as_of?: number, unpriced?: string }[]` when populated).
  - `app/src/api/hooks/use-orbs.ts:189-198` typed the response as an object `{ as_of: number; balances: ... }`.
  - `app/src/routes/_main/observatory/orbs/$orbId.tsx:631` evaluated `balances.data.balances.length === 0`. Because `balances.data` was `[]`, `balances.data.balances` was `undefined`, throwing `TypeError: Cannot read properties of undefined (reading 'length')`.
  - Additionally, when populated, each item's `amount` is a `MoneyWire` object (`{ amount, asset, decimals }`), not a string, and `as_of` is per-item (optional), so `new Date(balances.data.as_of)` would have produced `Invalid Date`.
- **Fix:**
  - Added `HostOrbBalanceItem` and `normalizeOrbBalances()` in `app/src/api/hooks/use-orbs.ts` to normalize the host's array wire shape into `OrbStatement` (preserving `usd` and `unpriced` metadata, computing `as_of` safely as `number | null`, while remaining backwards-compatible with object-shaped mocks).
  - Updated `app/src/routes/_main/observatory/orbs/$orbId.tsx` to guard `balances.data.as_of != null` and render optional USD / `unpriced` annotations cleanly.

### 2. Hardcoded Fake Data in Orb Card (`app/src/components/molecules/orb-card.tsx`)
- **Symptom:** Every orb card displayed fabricated `"0 pairs"` and `"10,000.00 USDC"` (or `"100.00 SOL"`).
- **Fix:** Removed both hardcoded rows. The card now displays only honest live data from the `Orb` row: `State` (`orb.state`), `Threads` (`(orb.threads ?? []).length attached`), and `Wallet` (`orb.address` when present).

### 3. Broken Orb Creation Modal (`app/src/components/organisms/orb-create-modal.tsx` & `app/src/routes/_main/observatory/orbs/index.tsx`)
- **Symptoms:**
  1. The Network dropdown listed all threads from `useThreadRegistry()` (including `extension` and `data` threads like `paper-dex` and `indicators`, and superseded releases). Selecting an extension fails with HTTP 400 (`<name> is not a network thread` in `host-old/src/tradespace/orbs.ts:108`).
  2. Paper orb creation never sent `starting`, failing with HTTP 400 (`a paper orb needs \`starting\`: what its account holds at first` in `host-old/src/tradespace/orbs.ts:112`).
- **Fix:** Filtered the network selector to `t.kind === "network" && t.state === "installed"`. Passed `sectorMode` from `OrbsPage` and added a `Starting Balance (Paper USD)` input (default `10000`) when creating a paper orb, sending `starting: [{ asset: "fiat:usd", amount: String(Math.round(n * 1e8)), decimals: 8 }]`.

### 4. Dark-Mode Header Glitch on Orb Detail (`app/src/routes/_main/observatory/orbs/$orbId.tsx:171`)
- **Symptom:** Hardcoded `bg-white` on the header container.
- **Fix:** Changed `bg-white` to `bg-background`.

### 5. Threads List Polish (`app/src/routes/_main/observatory/threads/index.tsx`)
- **Symptoms:**
  1. Releases with no `hosts` rendered a dangling separator (`data ·`, `extension ·`, `network ·`).
  2. Multiple releases of the same thread (`installed` vs `superseded`) appeared identical because `thread.state` was not shown.
- **Fix:** Added a `thread.state` badge to each row and omitted the `·` separator when `thread.hosts.length === 0`.

### 6. Agents Page Container Padding (`app/src/routes/_main/observatory/agents.tsx`)
- **Symptom:** Page content rendered flush against the viewport/sidebar edges with no container padding.
- **Fix:** Wrapped content in `<div className="mx-auto w-full max-w-5xl px-4 py-8">` matching the rest of Observatory.

## Screenshots (Before / After)

- **Orbs List:**
  - Before: `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/01-orbs-list-before.png`
  - After: `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/01-orbs-list-after.png`
- **Orb Detail (`/observatory/orbs/1`):**
  - Before (crash): `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/02-orb-detail-before.png`
  - After (fixed): `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/02-orb-detail-after.png`
- **Threads List:**
  - After: `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/03-threads-list-after.png`
- **Thread Detail:**
  - After: `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/04-thread-detail-after.png`
- **Agents:**
  - After: `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/orbs/05-agents-after.png`

## Verification

- `bun run check` — **PASS** (`@agentix/kernel`, `@agentix/host-old`, `@agentix/app` all exit 0)
- `bun run build:app` — **PASS** (`vite build` succeeded in 1.11s)
- All 5 routes visually verified via Arc Debug CDP (`--port 9227`) on `http://localhost:3005`, and temporary Vite server stopped.
