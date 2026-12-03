# UI Audit & Stack Fix Report — Slice 1: Navigation, Retire `/controls`, Dashboard, History, Issues, Settings

**Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-ui-nav` (branch `feat/ui-audit-nav`, based on `main` @ `def24022`)  
**Browser:** Arc Debug CDP (`--port 9227`), verified live against `http://localhost:3004` (worktree Vite) + `http://localhost:4848` (live host).

---

## 1. Pages Audited, Bugs Found & Verified Fixes

| Page / Area | Before → After Screenshot | Bugs Found & Root Cause | Fix Applied & Verified on `http://localhost:3004` |
|---|---|---|---|
| **Sidebar (`app-sidebar.tsx`)** | `before-settings.png` → `after-observatory-policy.png` | Redundant top-level `Controls` group duplicating `Observatory` (including a duplicate `Threads` link) and pointing to orphan `/controls/*` routes outside `_main`. | Removed `Controls` group; added `Policy` (`/observatory/policy`) and `Kills` (`/observatory/kills`) under `Observatory`. Verified `hasControlsGroup: false` on all 6 pages. |
| **Policy (`/observatory/policy`)** | `before-controls-kills.png` → `after-observatory-policy.png` | Lived at orphan `/controls/policy` outside `_main`, used raw `bg-white dark:bg-neutral-900` styling and separate `useActiveSector()`. | Deleted `app/src/routes/controls/*`. Moved to `app/src/routes/_main/observatory/policy.tsx`, wired to `useSectorStore`, styled with `_main` theme tokens (`bg-card`, `border-border`, `bg-primary`). Verified inside `_main` with `Observatory > Policy` breadcrumb. |
| **Kills (`/observatory/kills`)** | `before-controls-kills.png` → `after-observatory-kills.png` | Lived at orphan `/controls/kills` outside `_main`, unstyled raw neutral boxes. | Moved to `app/src/routes/_main/observatory/kills.tsx`, wired to `useSectorStore`, styled with `_main` theme tokens. Verified inside `_main` with `Observatory > Kills` breadcrumb. |
| **Settings (`/settings`)** | `before-settings.png` → `after-settings.png` | Rendered dead **"Account Settings"** card (`Email Address: your@email.com`, dead `Language`/`Timezone`/`Date Format`/`Number Format` dropdowns) despite decision 37 (no accounts), and lacked **Price Source**. | Stripped all dead Account/login/unused fields. Kept only real working settings: **Price Source** (`GET/PUT /price_source`, `GET /threads`), **Display Currency** (`localStorage`), and **Appearance** (`useTheme`). Verified live (`Prices come from binance-testnet.`). |
| **Dashboard (`/dashboard`)** | `before-dashboard.png` → `after-dashboard.png` | `Deployed strategies` card printed stale pre-composer copy (`"The agent is instructed by this strategy, not constrained by it — thresholds and auto-exits are advisory."`). | Updated `app/src/components/organisms/deployment-cards.tsx:142` to reflect real Composer deployments (`"Runs the approved Composer strategy tree on each bar; policy limits, stops, and kill switches are enforced by the host."`). Verified live with `paper-spot-starter` and all 6 figures. |
| **History (`/history`)** | `after-history.png` | Verified live on `http://localhost:3004/history`. | Renders cleanly inside `_main` with `3 missions` (`#1`, `#2`, `#3`), live State & Date Range filters, and `View Journal` links. |
| **Documentation (`/documentation`)** | `before-documentation.png` → `after-documentation.png` | Verified live on `http://localhost:3004/documentation`. | Renders cleanly inside `_main` (`h1: "Welcome to Agentix"`, zero errors). |

---

## 2. Verification Evidence
- **All 6 `after-*.png` screenshots visually inspected via `read_file`** on `http://localhost:3004`:
  - `after-dashboard.png`, `after-observatory-policy.png`, `after-observatory-kills.png`, `after-history.png`, `after-settings.png`, `after-documentation.png`.
  - Every page: `origin: "http://localhost:3004"`, `hasSidebar: true`, `hasControlsGroup: false`, `broken: false`.
- `bun run build:app`: **passed**.
- `bun test app/src/controls/policy.test.ts`: **3 pass, 0 fail** (7 assertions).
- Temporary Vite server on port `3004` stopped cleanly; all changes left **uncommitted** on `feat/ui-audit-nav`.
