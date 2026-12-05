# Wiring inspector and approval diff

## First slice for Neon

Build one path end to end. A user preparing a deployment can open `hedge`, see its live or paper account and the operations the strategy can request, approve that exact wiring, and inspect the same handle on the running deployment. Reuse the held-deployment step in the Strategy Builder. A draft without a sector or account selection can show the handle's requirements. Only a resolved candidate can be approved.

Use a strategy with two orbs on the same thread for the first acceptance case. Point `hedge` at Reserve and `main` at Operating. The preview must distinguish their account IDs, instance IDs, statement subscriptions and Door operations even though their thread and release are identical. A data-only strategy in a sector with zero orbs must also produce a complete preview.

## What the host owns

- Start from the **checked strategy version**. Enumerate every declared handle, including one whose binding row is missing. Resolve it through the same binding rules used at dispatch. Use the candidate file for upgrade requirements and retain the mission's version when describing older work.
- For each handle, return its kind, expected thread, sector, concrete instance, release, paper/live mode and account when applicable. Model active, deliberately stopped and broken as distinct states. Record the reason for a broken handle and the stop time for a stopped one. New deployments require valid bindings. Keep stopped lanes visible on running deployments.
- Describe what this strategy actually uses. Group declared room keys and their requested depths, Bus calls and Door operations by handle. Derive operations from the checked program and the host's dispatch rules, including implicit order, cancel and close paths. Show conditional operations as possible. An installed manifest alone says what a thread implements, which is a wider set. Keep pure local operations and host clocks identifiable.
- Build the review response from that resolver. Include the candidate wiring with the existing deployment review and include a structured before/after diff with a held upgrade. Serve the same projection on deployment detail. A selection change in a draft uses the same resolver and has no execution side effects.

## Approval that survives a race

Keep an immutable record of the accepted projection. Give the UI one server-issued approval hash covering the strategy version, existing fitted settings and their sources, and the canonical wiring facts shown for approval. For upgrades bind both the approved base and the candidate. Sort by stable identifiers. Worker uptime, timestamps of inspection, display labels and other deployments' room demand are observations and stay outside the hash.

At approve, resolve again and compare inside the transaction that changes deployment state or version. If a target, release, authority, lane availability or other approved input changed, return a conflict with a fresh review. Include every handle, even a data-only one. The existing upgrade command checks the supplied token against a saved token and checks lane suitability separately. A second valid orb on the same network is the regression case that distinguishes those checks.

Keep the existing release-following policy after approval. Display the reviewed release and the effective release when they differ. An installed release or an account change while approval is pending invalidates the review. A later release change must stay attributable at execution. Keep the runtime's eligibility checks on every dispatch.

For the first version, an account switch on an already-running strategy means preparing a new deployment and approving its new bindings. A live rebind of a handle used by open missions needs versioned bindings so an old position's exit still goes to its originating account. Defer that command. The diff can already explain changed picks in a draft and wiring changes in a strategy upgrade.

| Change after preview | Expected result |
|---|---|
| Reserve is replaced by Operating on the same release | Require a fresh approval. Show both account IDs and which reads and money operations move. |
| The instance stays the same and a new release becomes effective | Require a fresh approval for the pending candidate. Show both release hashes. |
| A strategy adds a Door operation on an existing handle | Lead the diff with the new authority, even if the account and release are identical. |
| A required lane stops or a data binding disappears | Refuse the pending candidate and identify the handle. A running deployment can still display its deliberately stopped lane. |
| Another deployment requests a longer feed window or its worker wakes | Update the live consumer view. The pending approval remains valid. |
| The user refreshes or the host restarts with identical semantic inputs | Return the same review hash and diff. |

## What happened after approval

Record the strategy approval reference at mission start for deployment missions. A mission can use several accounts or none. Capture a routed interaction's handle, operation, authority, concrete instance and actual answering release at the execution boundary. Keep request/action identity for retries. For a Door operation distinguish a host refusal before dispatch, a paper execution and a venue dispatch. A failure before any worker answers cannot truthfully name an answering worker. Use distinct schema variants for these outcomes and require the fields that each outcome establishes.

Change producers, spec, fixtures, replay readers and UI together. Until the first stable version, fixtures and development data are disposable. Use one current contract for new records. Comparing an approved and an actual route after a restart or release replacement must work from the records alone.

## Shared feed consumers

Add an instance consumer view once the review path works. Read live subscriptions from the room router and worker state from the sandbox manager by instance ID. Opening the inspector is observational and must leave a sleeping worker asleep. Show each deployment, version, room key and requested depth, plus the largest active request for each room. Describe other real demand, such as outstanding calls, separately if available. A binding row alone is not evidence of a live listener.

Two deployments requesting 1 and 100 items should show effective demand of 100. Removing the larger reader should show 1 for the remaining reader. Stopping the last listener should show zero room demand even during the worker's idle grace period.

## Delivery order

1. Land the runtime fixes and their regression proofs. Put the greenfield schemas and the host resolver behind the existing held-deploy and approve commands. Prove the same-network swap and data-only cases through the real API.
2. Render that response in the Builder and deployment detail. Show every handle on initial review. On upgrade, lead with changed accounts, authority and subscriptions, with unchanged handles available. Test a release change between preview and approval and a change that only affects worker activity.
3. Add dispatch provenance and the read-only consumer view. Prove that a past action still identifies Reserve after a release change and that two sectors running the same feed see only their own consumers.
4. Move modules to their intended packages after these behaviors have acceptance coverage. The Reactive and True Markets demos can consume this contract independently.
