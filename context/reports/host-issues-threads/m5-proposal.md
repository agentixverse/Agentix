# M5 Proposal: Moving Orb Thread Attachments off Superseded Releases

## Problem
Currently, `threads` rows (orb thread attachments) are pinned to a `release_hash` at creation time and never updated (`UPDATE threads` does not exist anywhere in `host-old/src`). When a newer release of the same thread is installed in the tradespace (including bundled rebuilds that ship the same `version` under a new content hash), existing orbs stay pinned to the `superseded` release indefinitely:
- Live orbs never receive bug fixes or new tools (such as batch `quotes` in `binance-testnet`).
- `superseded` releases accumulate on disk because attachments still pin them (`state-machine.mdx:393`).

## Rules Touched
1. **`docs/reference/laws/state-machine.mdx` — Release (`:393`) & Attachment (`:395-405`)**:
   - Currently: *"The pin only moves to a newer release, and never to one that changes the network."* / *"A `superseded` release stays on disk until no attachment pins it and it has no action left to answer about."*
   - Gap: No rule defines *when* or *how* an attachment's `release_hash` moves from a `superseded` release to the newly `installed` release.
2. **`docs/reference/threads/trust.mdx` — Rules 2 & 4 (`:23, :25`)**:
   - An update that asks for more stays in `scanned` until the user trusts it; only once a release reaches `installed` (and supersedes the old hash) is it eligible to replace an orb's pin.
   - An orb pinned to a release only ever moves to a newer (or newly installed) release, never backwards.
3. **`docs/reference/laws/reconciliation.mdx` — Step 1 (`:69`)**:
   - Statements are skipped while any action is in flight (`UNSETTLED`); moving a live orb's sandbox must never interrupt an in-flight order or leave an action `unknown`.
4. **`docs/reference/laws/kill-switch.mdx` — Revoking trust**:
   - If the old release is `revoking`, the orb already has a kill preventing new risk; moving to a newly trusted `installed` release (or waiting until open missions close) must preserve that safety boundary.

## Proposed Rule ("Reload at Next Safe Point")

### 1. Eligibility
An attachment `(orb_id, name, release_hash)` is **upgrade-eligible** when:
- Its pinned `release_hash` is in state `superseded`, AND
- The tradespace has a current `installed` release for `name` with `newHash !== oldHash`, AND
- For a network attachment (`role = 'network'`), `newRelease.manifest.network?.id === oldRelease.manifest.network?.id` (never changes the network).

### 2. Safe Point Definition (Money-Path Guard)
An orb is at a **safe point** for reloading attachment `name` if and only if:
1. The orb has **zero actions in any `UNSETTLED` state** (`actions WHERE orb_id = ? AND state IN UNSETTLED`), so no order placement, cancel, or fill reply is in flight or `unknown`.
2. For a **live** sector orb, the user either:
   - Triggers an explicit reload (`POST /orbs/:id/reload-threads`, VS Code's *"Reload to update"*), OR
   - The host boots / restarts (at boot, no sandbox is running yet, so moving pins with zero `UNSETTLED` actions is safe and atomic).
3. For a **paper** sector orb (or when the orb has zero open missions), the host may also auto-reload at the next safe point once `UNSETTLED` is empty.

### 3. Atomic Transition
Inside a single SQLite transaction + sandbox recycle:
1. Re-check `UNSETTLED` actions for `orb_id` inside the transaction. If any exist, abort and retry at the next safe point.
2. `UPDATE threads SET release_hash = ? WHERE id = ? AND release_hash = ?`
3. Stop the old sandbox for `(oldHash, name, orb_id)` so the next room/tool call starts the new `release_hash` cleanly.
4. Append a journal entry `thread.reloaded` (`{ orb_id, thread: name, from_hash, to_hash, version }`) so the audit trail records the exact sequence number where code changed.

### 4. Superseded Garbage Collection
Once no `threads` row pins a `superseded` release AND no `UNSETTLED` action references it, the release is eligible for cleanup from disk (closing the loop on `state-machine.mdx:393`).

### Open Question for Owner / Master
- Should **live** orbs reload automatically at the next safe point (when `UNSETTLED` is empty) on every trusted upgrade, or require an explicit *"Reload to update"* click (with automatic reload only at host boot)?
