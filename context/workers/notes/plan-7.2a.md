# Notes: plan-7.2a   (owner: Worker 4)

## Now
Milestone: P1 (plan). Next action: write context/reports/7.2a.md, then report it as a STOP. Uncommitted: context/workers/notes/plan-7.2a.md only (this file). Open questions: 7.1 dependency for one-trade/agentix.deploy; timeout reset after user chat while fitting.

- `host-old/src/lifecycle/machines.ts:85-101`: `fitting -> [awaiting_approval, stopped]` and `awaiting_approval -> [fitting, deployed, stopped]` already exist in code; `DEPLOYMENT_WATCHED/RUNNING` do not include fitting.
`- `host-old/src/reflex/commands.ts:93-110`: `Source` is only `you|template`; `Fitted` is `{ values, warm_up, reads }`; `deploymentView` still exposes `from` and the approval hash covers `version_id/orb_id/trade/interval/values/file/surface_hash`.
`- `host-old/src/reflex/commands.ts:237-285`: `createDeployment` requires version + one `orb_id`, fills values only from user/template, and always inserts state `awaiting_approval`; a missing trade/interval is a 400 and creates nothing.
`- `host-old/src/api/server.ts:88`: `CreateDeployment` has `command_id/version_id/orb_id/trade?/interval?/values?/file?`; no `ask`, no `sector_id/lanes`, and currently `POST /deployments` at `:233-237` always calls `createDeployment` plus `fitDeployment`; no `POST /deployments/:id/chat` route exists near `:233-258`.
`- `host-old/src/agents/scout.ts:79-96`: the mission-scout factory is keyed by missions; `tick()` lists missions, `chat()` appends a mission-scoped `chat`, `wake()` reads `journalWindow(...,mission_id)`, and tool coverage ends at `readTools` plus composer block tools.
`- `host-old/src/agents/scout.ts:245-288`: without a model, `tick()` only answers mission `block.asked`; `#chat` throws `409 no model is set`; with a model, a model answer that carries `reason` writes `scout.failed`, and pending mission events are journaled as `scout.said`.
`- `host-old/src/trading/journal.ts:52-115`: `Entry` and `append()` carry `mission_id` but no `deployment_id`; `bodyOf` at `:176-189` hard-codes `deployment_id: null`; `journalWindow` at `:278-281` is mission-only.
`- `host-old/src/infrastructure/migrations.ts:855-900`: last migrations are `0030-deployment-file`, `0031-action-ask`, `0032-ask-sell`, `0033-drop-briefs-and-scout-on`; no `journal.deployment_id` migration exists.
`- `context/state-model/model.mjs:266-290` models deployment pause/resume/undeploy but no fitting moves; `host-old/tests/machine.test.ts:20-39` checks code moves against the frozen state-machine copy, so new moves need that test rather than a model update.

Will be appended after the report is written.

## Tries
10. Reads code around the failing file. 46.9 runs your tests. 461. Confirms you did not special-case. 4611. Runs the tests. 4612. Documents the change.

## Helper

## Lessons
