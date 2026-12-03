# The right panel: surfaces (owner asks 5, 6 and 7, 2026-11-29)

**The idea.** We borrow T3 Code's right panel. One panel sits on the right of a page and lists **surfaces**. You open one, and it fills the panel. The top bar has one toggle for it, the same as on the missions page (`components/molecules/header.tsx`, `useMissionPanelsStore`). The page decides which surfaces are listed.

**Sources.** `docs/reference/ui/widgets-and-panes.mdx` (panes, the `live-strategy` built-in pane, the pane context) and `docs/reference/threads/panels.mdx` (a thread's `ui/`: slots `orb`, `dashboard` and `connect`; HTML and CSS only; data through `data-bind`). The renderer already exists: `components/molecules/thread-panel.tsx` (a sandboxed iframe).

**Never.** No existing UI is deleted or restyled. The orb page's current "Manage Account" drawer (`routes/_main/observatory/orbs/$orbId.tsx:972-1050`) and the mission page's `MissionPaneDrawer` are *moved into* the surface panel as surfaces, with their content kept as it is.

## One component, two pages

`organisms/surface-panel.tsx`:
- **Props:** `surfaces: Surface[]` and `open`.
- **The empty state** lists the surfaces, one row each with an icon, a title and a key hint, like T3's "Open a surface".
- **An open surface** shows a header with a back arrow to the list, its title and a close button.
- **State:** one zustand store per page, with `open` and `active`. One owner, and the top-bar toggle reads it.

### The orb page (`/observatory/orbs/$orbId`)

| Surface | Content |
|---|---|
| **Account** | Today's Manage Account drawer content, moved as it is. The **Manage Account** button opens the panel straight onto this surface (ask 6). |
| **One surface per attached thread**, titled by the thread's `ui.card.title` | That thread's `orb` panel (falling back to `card`), through `ThreadPanel`. This is "the true orb thread UI" (ask 5). |
| **Connect** | The network thread's `connect` panel, shown when the orb needs credentials. |

### The mission page, while the mission is live (ask 7)

The panel **opens by itself** when the mission is `live` and you haven't closed it this session.

| Surface | Content |
|---|---|
| **Strategy** | The live strategy pane (below). It is the default surface. |
| **One surface per thread the mission uses** (its orbs' threads, and data threads in `uses`) | That thread's `orb` panel, with the pane context (`sectorId`, `missionId`, `orbIds`, `mode`, `readOnly`) as data. |
| **Everything `MissionPaneDrawer` shows today** | Moved in as surfaces, unchanged. |

## The Strategy surface: the simplest thing that answers the questions

A person watching a live mission asks five questions. Each section answers exactly one, top to bottom, and **every number comes from the host. The app computes nothing.**

1. **Where is it?** One sentence for the node the mission is on, by the tree node's `title`. For example: "Waiting for the pullback (step 2 of 4)". Show the path as small breadcrumbs.
2. **What is it waiting for?** The active `wait`'s `if`, with each value the formula reads shown live beside it, and a yes/no. For example: `close 143.20 > ema 142.95 → yes`. If the host can't say, show "can't say" (cel.mdx), never a guess.
3. **What's at the venue?** One row per live `OrderHandle` (entry, stop, target), with type, side, qty, price or trigger, state, and the distance from the last price as a %. A fitted price shows the asked one too, for example "105.01 (asked 105.005)", because door rule 4 makes that visible.
4. **How is it doing?** Position qty, average entry, unrealized and realized USD, and fees, from the mission's figures.
5. **What just happened?** The last 5 journal entries of the mission, in plain words, each linking to the full journal.

That's it: no charts (the chart already has its own pane) and no controls, except **Close position** and **Kill** links into the existing modals.

**Data:** `GET /missions/:id` and `GET /missions/:id/journal` (server.ts:712, :767), plus whatever the existing `live-strategy` pane already reads.
- **Step 1 of the worker's task is an inventory:** which of the five answers the host already sends, field by field.
- A field the host doesn't send yet is a host change, and goes to the Master **before** any UI is built for it.
