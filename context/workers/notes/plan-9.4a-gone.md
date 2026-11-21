# Notes: plan-9.4a-gone

## Now

P1 done 2026-11-21: `context/reports/9.4a.md` gains Q9 (the `gone` notice), a Finished-shape row, a Tests row, and Suggested-order milestone 4; reported, **STOP**. Also deleted a stale leftover row "| Gone | The `STOP_LOSS`-or-`MARKET` choice at …" (was line 42) — an incorporates-everything-else leftover from an earlier draft that would have left two "Gone" rows.

## Facts found

- Composer's half is built: `VenueGone { ask, by_us }` (`packages/composer/src/block/mod.rs:258-264`), carried on `Step.gone` (`block/mod.rs:328-330`), settled by `settle_gone` (`block/mod.rs:1197-1225`): re-asks the door as a new placement (`State::Listening` + `replaced`) and forgets the old ask (`cycle.rs` `forget`, `instance.rs:187`). Handled at `:1010-1012` with `gone: vec![]` ("none until it sends them, so the default holds"). Spec cases exist: `packages/spec/cases/synthetic-events.json:195` (`the venue says a stop is gone`) and `:266-285` (by_us true → "not placed again").
- Wire: `composer.event.schema.json` has no `gone` field today (grep) — the composer's `Step` is built internally from the cycle (`packages/composer/src/cycle.rs:992-1013`); the host's only input path is `handle.take(event)` (`host-old/src/composer/runtime.ts:223` for deployment state) and `handle.next()`/`handle.answer()`. Following the deployment pattern, the wire is a `take({kind: "venue_gone", gone: [...]})` event (a new `composer.event.schema.json` variant), which sets `cycle.gone` and flows into `Step.gone` — no change to `next()`/`answer()` shapes.
- Trigger: `host-old/src/trading/trading.ts:226` maps the venue's report state (`filled|cancelled`→`done`, `resting`→`resting`, else `failed`); `reported()`/`apply()` then applies it. A resting stop that ends `cancelled`/`failed` with nothing filled appears there. `by_us` = whether Agentix asked for that cancel: the door knows — door rule 27's move (`sellAfterCancel`, trading.ts:251-293) cancels the old stop as part of a move and owes the new one; the cancel action is one the door itself created. So `by_us=true` when the terminal report's action was cancelled by an action/target the door already holds (the cancel was minted by the door for the move), `false` when the venue ended it itself (no cancel for it from Agentix — e.g. an expired stop, a venue-side cancellation, a paper venue drop).
- Order tie: Q1's owed stop (plan) fires "when the cancel is `done`, every stop the cancel targets is no longer `resting`/in flight" — the same resting→terminal transition that produces `gone`. So the trigger must be detected on the same state change the owe path sees, and a moved stop's cancel must report `by_us: true` (else the moved stop is re-armed as a third stop — door rule 27 breached).

## Tries

none — read-only plan edit; no tests run (P1 is the plan edit itself; test row is a recipe for the builder).

## Helper

Not called — no verdict in doubt; every claim has a code anchor (file:line) from today's reads. The "wire" is a design recommendation following the only input path the composer exposes (`take`), not a code fact: marked as such in the plan.

## Lessons

- The composer could already settle `gone` (synthetic cases since 6.6b); only the host send was missing. The plan's job is the host send + the by_us decision, not new composer semantics.
- by_us is knowable without new DB state: the door mints every cancel it wants (rule: "Only the door creates an action" — door rule 1); a terminal resting stop with no door-minted cancel targeting it is by the venue.
