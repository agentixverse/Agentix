# Sector Spaces Sidebar — Design & Engineering Spec

**Status:** Approved by owner  
**Goal:** Transform Agentix's sidebar from a generic SaaS nav + dropdown into an **Arc Spaces–inspired Sector Space sidebar** where each Sector feels like its own unmistakable trading environment (Paper vs Live), global platform navigation stays anchored at the top, active missions stay laser-focused, settled missions tuck cleanly into a collapsible footer, and the dead `"Signed in"` account bar is replaced by a tactile bottom Space switcher rail.

---

## 1. Visual Architecture (Top to Bottom)

```text
┌──────────────────────────────────────────────┐
│           [Agentix Mark]  Agentix            │  ← Brand header (theme-adaptive mark)
├──────────────────────────────────────────────┤
│  ⊞  Dashboard                                │  ← Global Platform nav
│  🔭 Observatory                           ›  │    (no redundant "Platform" label)
│  ↺  History                                  │    (Settings moved to bottom-left gear)
│  📖 Documentation                            │
├──────────────────────────────────────────────┤
│  ⌄  Paper Trading  [PAPER]              •••  │  ← Active Space header + Space menu
├──────────────────────────────────────────────┤
│  [ Pinned Issue / Pinned Active Card ]       │  ← Pinned Sector slots (max 3;
│  (hidden cleanly when nothing is pinned)     │    open issues always pinned here)
├──────────────────────────────────────────────┤
│  MISSIONS                                    │  ← Active (non-closed) missions only
│  🗺  #3                            [SOL][1h] │    Original MissionIcon on left
│  🗺  #2                            [SOL][1h] │    Quiet micro-badges on right
│                                              │
│  (scrollable middle region)                  │
├──────────────────────────────────────────────┤
│  Settled                                2 ›  │  ← Collapsible closed-missions drawer
│  (expands upward or links to /history)       │    showing closed runs w/ up/down arrows
├──────────────────────────────────────────────┤
│  ⚙      •  ●  •                          +  │  ← Bottom Space Switcher Rail
└──────────────────────────────────────────────┘
   Settings  Space dots/icons (per sector)  New Sector
```

---

## 2. Component-by-Component Specification

### A. Brand Header (Top)
- Centered lockup: **Agentix Mark** (`20×20px` crisp silhouette from `/agentix-mark.png` rendered via CSS `mask-image: url('/agentix-mark.png')` + `mask-size: contain; mask-repeat: no-repeat; mask-position: center` with `bg-foreground`) + `Agentix` wordmark (`font-semibold tracking-tight text-sm text-foreground`).
- **Theme-adaptive:** Pure crisp white in dark mode, pure crisp black in light mode — zero `filter: invert()` artifacts.
- Clicking navigates to `/dashboard`.
- When sidebar is collapsed (`icon` mode), renders only the centered `20×20px` Agentix mark.

### B. Global Platform Navigation
- Four top-level items (no redundant `"Platform"` section label):
  1. `Dashboard` (`/dashboard`)
  2. `Observatory` (collapsible group: `Orbs`, `Strategies`, `Threads`, `Agents`, `Policy`, `Kills`)
  3. `History` (`/history`)
  4. `Documentation` (`/documentation`)
- **`Settings` is removed from the top list** and lives permanently as the bottom-left `⚙` button on the Space Switcher Rail (navigates to `/settings`, with active highlight when on `/settings`).

### C. Sector Space Header (`⌄ <Sector Name>  [PAPER|LIVE]  •••`)
- Full-width subtle elevated pill/band separating global navigation from the active sector's workspace.
- **Left:** Subtle chevron (`ChevronDown`, rotates when switching/clicking) + Sector icon (customizable per sector, defaults to calm icon by mode) + Sector name (`truncate font-medium text-sm`).
- **Mode cue:** Quiet micro-badge (`PAPER` in cool slate/blue or `LIVE` in warm emerald/amber) so real-money vs simulated environments are unmistakable at a glance.
- **Per-Sector Space Theme Tint:** Each sector stores a subtle accent/tint token in local preferences (`sector-space-prefs` Zustand store, persisted in `localStorage`):
  - Preset palette (restrained, high-craft dark & light tints): `Slate` (default for Paper), `Emerald` (default for Live), `Indigo`, `Amber`, `Rose`, `Teal`.
  - Applies a **subtle gradient wash** to the Space header and a gentle ambient tint to the lower sector section of the sidebar (never loud or reducing contrast; respects WCAG AA).
- **Right `•••` Space Menu (real Agentix actions only — zero fake browser items):**
  - `Rename Sector…` (inline dialog or popover calling `PATCH /sectors/:id` if available, or honest disabled state if read-only)
  - `Change Icon & Theme Color…` (opens compact popover with 8 clean Lucide icons + 6 Space tint swatches, persisted per sector ID)
  - Separator
  - `Sector Policy` → navigates to `/observatory/policy`
  - `Kill Switch` → navigates to `/observatory/kills`
  - Separator
  - `New Sector…` → opens `SectorCreateModal`
  - `Archive Sector` → archives sector (with confirmation)

### D. Pinned Sector Slots (Below Space Header)
- **Open Issues** (`PinnedIssues`) ALWAYS render here first when any open issue exists in the active sector (fulfilling `docs/reference/app/screens.mdx` rule 10 — never folded away).
- **Pinned Strategies / Active Deployments:** Up to 3 compact pinned pill/cards for the active sector's live deployments (clicking opens `/observatory/strategies/$id?mode=live`), showing deployment name + live pulse dot.
- **Clean collapse:** When a sector has 0 open issues and 0 active deployments, this region renders **nothing** (never empty white placeholder rectangles).

### E. Active `MISSIONS` List
- Section header: `MISSIONS` (`text-[10px] font-semibold tracking-wider uppercase text-muted-foreground`).
- Shows **active** (`exploring`, `live`, `closing`) missions for the active sector.
- **Left:** Preserves the exact spec `MissionIcon` (`map` / `chart` glyph, plus frozen mark when frozen — `screens.mdx` rules 1, 2, 11).
- **Label:** `#id` (or compact mission label) cleanly aligned.
- **Right:** Quiet, low-contrast micro-badges (`16px` subtle chips with `opacity-70 group-hover:opacity-100`) showing the mission's pair/interval or venue cue (e.g. `SOL` · `1h`) — zero noisy pills!

### F. Collapsible `Settled <N> ›` Drawer (Above Bottom Rail)
- Sits cleanly pinned above the bottom Space Switcher Rail whenever the active sector has ≥ 1 closed mission (or shows `Settled  0` quietly / navigates to `/history`).
- Displays `Settled` on the left and tabular-nums count + chevron (`2 ›`) on the right.
- Clicking expands a compact scrollable list (max-height `180px`, smooth transition) of closed missions for the active sector — each keeping its spec `MissionIcon` (up arrow for profit, down arrow for loss, chart glyph when unpriced) and clicking through to `/actions/$id`, plus a subtle `View all in History →` link at the bottom.

### G. Bottom Space Switcher Rail (`⚙   • ● •   +`)
- Replaces the dead `"Signed in"` footer completely.
- **Left:** `⚙` (`Settings` icon button, `32×32px`, `rounded-lg`, tooltip `"Settings"`, navigates to `/settings`, active tint when on `/settings`).
- **Center:** Horizontal row of Sector Space buttons (scrollable if > 6 sectors):
  - Inactive sectors render as subtle `8px` dots (or `14px` muted icons on hover) with tooltip showing `<Sector Name> (PAPER|LIVE)`.
  - Active sector renders as its crisp `16px` Space icon inside a subtle `28×28px` tinted pill (`scale` + opacity transition, `cubic-bezier(0.23, 1, 0.32, 1)`).
  - **Cross-sector open issue badge:** If an inactive sector has an open issue (or overdue > 24h issue), a tiny `6px` amber/red dot appears on its Space dot (`screens.mdx` rules 10 & 12).
  - Clicking any dot switches `activeSectorId` immediately (with subtle Space header crossfade).
- **Right:** `+` (`Plus` icon button, `32×32px`, `rounded-lg`, tooltip `"New Sector"`, opens `SectorCreateModal`).

---

## 3. Interaction & Motion Craft (Per Design Engineering Skills)
- All transitions use explicit properties (`transform`, `opacity`, `background-color`) with `cubic-bezier(0.23, 1, 0.32, 1)` (`150ms–200ms`) and respect `prefers-reduced-motion`.
- Tactile press feedback (`active:scale-[0.96]`) on Space dots, `⚙`, `+`, and `•••`.
- Tabular numerals (`tabular-nums`) on the `Settled` counter and mission numbers.
- Zero layout shift when switching sectors; collapsed sidebar (`icon` mode) degrades gracefully.
- Clean dark mode AND light mode support (verified in both themes!).
