# Notes: plan-7.2a   (owner: Worker 4)

## Now
Milestone: P1 (plan) — done and ready to report as a STOP. Next action: send the manager report with `t3_thread_send`; no code was changed. Uncommitted: `context/reports/7.2a.md` (new) and this notes file. Open questions: 7.1 (one-trade template + `agentix.deploy`) not yet in the tree; Q5 one-turn vs two waits on the spike.

## Facts found
- `host-old/src/lifecycle/machines.ts:85-101`: `fitting -> [awaiting_approval, stopped]` and `awaiting_approval -> [fitting, deployed, stopped]` already exist in code; `DEPLOYMENT_WATCHED/RUNNING` do not include fitting.
- `host-old/src/reflex/commands.ts:93-110`: `Source` is only `you|template`; `Fitted` is `{ values, warm_up, reads }`; `deploymentView` still exposes `from` and the approval hash covers `version_id/orb_id/trade/interval/values/file/surface_hash`.
- `host-old/src/reflex/commands.ts:237-285`: `createDeployment` requires version + one `orb_id`, fills values only from user/template, and always inserts state `awaiting_approval`; a missing trade/interval is a 400 and creates nothing.
- `host-old/src/api/server.ts:88`: `CreateDeployment` has `command_id/version_id/orb_id/trade?/interval?/values?/file?`; no `ask`, no `sector_id/lanes`, and currently `POST /deployments` at `:233-237` always calls `createDeployment` plus `fitDeployment`; no `POST /deployments/:id/chat` route exists near `:233-258`.
- `host-old/src/agents/scout.ts:79-96`: the mission-scout factory is keyed by missions; `tick()` lists missions, `chat()` appends a mission-scoped `chat`, `wake()` reads `journalWindow(...,mission_id)`, and tool coverage ends at `readTools` plus composer block tools.
- `host-old/src/agents/scout.ts:245-288`: without a model, `tick()` only answers mission `block.asked`; `chat` throws `409 no model is set`; with a model, a model answer that carries `reason` writes `scout.failed`, and pending mission events are journaled as `scout.said`.
- `host-old/src/trading/journal.ts:52-115`: `Entry` and `append()` carry `mission_id` but no `deployment_id`; `bodyOf` at `:176-189` hard-codes `deployment_id: null`; `journalWindow` at `:278-281` is mission-only.
- `host-old/src/infrastructure/migrations.ts:855-900`: last migrations are `0030-deployment-file`, `0031-action-ask`, `0032-ask-sell`, `0033-drop-briefs-and-scout-on`; no `journal.deployment_id` migration exists.
- `context/state-model/model.mjs:266-290` models deployment pause/resume/undeploy but no fitting moves; `host-old/tests/machine.test.ts:20-39` checks code moves against the frozen state-machine copy, so new moves need that test rather than a model update.
- Docs ahead of code: `state-machine.mdx:474-499` draws fitting moves and the 120 s stop; `journal.mdx:15` requires `deployment_id` while fitting; `deployments.mdx:16-27` requires `sources`/`scout`+reason/`values_hash`; `agents.mdx:12` gives the scout a per-deployment fitting scope; `overview.mdx:81` gives `agentix.deploy`. Code can't enter fitting, has no `deployment_id`, has only "you|template" sources, has no deployment chat route, and has no deployment-scoped scout.

## Decisions and why
From `context/workers/handbook.md`, “When to stop: the ladder”, copied verbatim:

- **One try** is one change plus one test run.
- **Tries 1 and 2** on a problem: fix it yourself, and log each try with its exact error in Tries.
- **Try 3 fails:** call your helper (below), apply its advice, and log it.
- **Still failing after the helper's advice:** **stop.** Report to the manager with every try, the helper's answer and the error. Never make a fourth guess.
- **Stop at once, and ask the manager, when:**
  - the card and the docs disagree, or a rule reads two ways (the helper may advise; the manager decides);
  - the work needs a file the card doesn't name, or a package installed;
  - the only way to green you can see is a shortcut (below).
- **A milestone marked STOP:** report, then wait.

Plan decisions (see `context/reports/7.2a.md` §2 for the quoted table): column-only journal, no new room; `deployment.fitted` carries the id; assume 6.9's `deployment_lanes`; stop on the ask/one-trade half if 7.1 isn't in; strict whole-call validation, no clamping; reasons live in `fitted` and hash; two complete proposals max when the spike <4/5; no-model chat on awaiting_approval is refused, not parked; 120 s measured from `fitting_started_at`, reset by a user chat.

## Tries
- Re-read handbook/card/notes after the manager's resume; notes were empty, so research was re-done from the zero end-state, and the report was written in full.

## Helper
Not called. No rule read two ways that a helper could settle; the ambiguities (no-model chat, one-vs-two turns, 7.1 presence) are recorded as decisions for the manager.

## Lessons
- The state machine and journal rules were already written; the code just never entered `fitting`. The plan is mostly plumbing to reach a drawn state, not inventing one.
- Schemas for the three fitting entries already exist but carry no content fields — tighten the source JSON and regenerate, never hand-edit generated outputs.
