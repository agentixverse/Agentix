# Notes: plan-7.2b-7.3   (owner: Worker 5)

## Now
Milestone: P1 STOP reported. Next action: when the helper answers, if it disagrees with Q6 in 7.2b.md, edit that decision and tell the manager. If it agrees, one line to the manager. Uncommitted: context/reports/7.2b.md, context/reports/7.3.md, this notes file. Open questions: helper task `676a17b9-cf81-4224-b3d0-f7088a4bddde`.

## Facts found
- HEAD `764a3dd`. No host test run. Read-only except this notes file and the two reports.
- strategy-file.mdx:48-60 rules 1, 2, 5, 8, 11, 12, 13. Example guard group is `tree.children[3]` (`strategy-file.mdx:97`).
- overview.mdx:18 rule 5. deployments.mdx:19 upgrade field, :29 rule 6. state-machine.mdx:435-450 template (`draft`/`ready`; versions have no states); :505 upgrade does not change deployment state.
- strategies.mdx:14 version is the file hash, deployment offered the upgrade. :18 templates belong to the tradespace. :186 pins the version. :193 7.2b and 7.3 not built.
- journal.mdx:127 template entry types. :144 mission.started names the strategy's version. :159 `template.proposed` content. journal rule 3 (`journal.mdx:177`): no mission_id means the sector's journal.
- schema.mdx:20 deployments; :24 templates still "blocks and its own values".
- agents.mdx:12 scout scopes are mission and fitting only. No template scope.
- tools/overview.mdx:63 and :81 name `agentix.deploy` only. No `agentix.propose`.
- decisions.mdx has rows A–O. No decision 31 anywhere under docs/.
- group.schema.json:32-48 `copied_from` already on line/if/all. Snippet group.mdx:14. Runtime does not read it.
- journal.template-proposed content is strict (`base_version`, `patch`, `hash`, `check`, optional `evidence`). Approved and rejected content are open objects (`journal.template-approved.schema.json:97-104`, rejected the same).
- spec runtime journal.ts:27-30 those three types are `LATER_TYPES`, not in `WRITTEN_TYPES`, so host `SCHEMAS` (`journal.ts:23-44`) will not append them (`journal.ts:104`).
- templates / template_versions created migrations.ts:241-256. Trigger `versions_are_fixed` at :255. No `file` column, no `state` column. Hash is the reflex `versionHash` (`reflex.ts:102`, written `commands.ts:61-63`).
- deployments.file is the live strategy file (migration 0030, migrations.ts:854-866), checked in `createDeployment` (`commands.ts:269-276`) via `composerCheck` (`wasm.ts:46`).
- `valuesHash` still hashes `version_id, orb_id, trade, interval, values` plus the file (`commands.ts:105-109`). `deploymentView` (`:110`) has no `upgrade`.
- One workerd program per deployment id (`manager.ts:16`, `:26`, `:37-39`). `runtime.ts:147` loads that deployment's `file`.
- A new mission copies `deployments.version_id` (`schedule.ts:48`, `trading.ts:806`). `mission.started` writes that integer as `version` (`schedule.ts:55`, `trading.ts:808`), not a file hash.
- `composer_check` is the only file export (`lib.rs:226`). `cycle::references` (`cycle.rs:69-110`) is not exported. It returns formula names plus `on` (`:79-80`). It does not walk `via`, `asks_scout`, `when`, or a function's `input`.
- `with_channels` (`connection.rs:1010-1019`) inserts `scout`, `journal`, `mission` (`:49`) into the file `check` returns (`lib.rs:71-72`).
- Duplicate titles `tree.rs:153-162` (`tree.duplicate_title`). Duplicate ids `tree.rs:112-132` (`tree.duplicate_id`). A buy with no stop is `stop.none` (`check.rs:244`).
- `canonicalHash` is sha256 of canonical JSON (`packages/kernel/src/hash.ts:12-30`).
- Journal `seq` is unique per sector (`migrations.ts:169`). `id` is the primary key (`:159`). Insert (`journal.ts:87-90`) writes no `deployment_id`. 7.2a owns that column.
- `POST /templates` still saves reflex blocks (`server.ts:222-231`, `CreateTemplate` at `:87`). No proposal, chat, copy, or upgrade route.
- Scout tools are per mission (`scout.ts:157-173`). `agentix_journal` is the underscore form (`reads.ts:121`).
- `host-old/package.json:12-19` has no JSON Patch library.
- No template machine in `machines.ts` (deployment machine starts `:85`).
- `installedSurface` (`surface.ts:33-34`) is what `check` runs against.

## Decisions and why
- When to stop: the ladder, copied from the handbook as proof it was read:

- **One try** is one change plus one test run.
- **Tries 1 and 2** on a problem: fix it yourself, and log each try with its exact error in Tries.
- **Try 3 fails:** call your helper (below), apply its advice, and log it.
- **Still failing after the helper's advice:** **stop.** Report to the manager with every try, the helper's answer and the error. Never make a fourth guess.
- **Stop at once, and ask the manager, when:**
  - the card and the docs disagree, or a rule reads two ways (the helper may advise; the manager decides);
  - the work needs a file the card doesn't name, or a package installed;
  - the only way to green you can see is a shortcut (below).
- **A milestone marked STOP:** report, then wait.

- Card says edit nothing but the report and the notes, so the P1 box on the task card stays unticked.
- Helper answered after P1 was accepted. One line added to 7.2b Q6. Option A stands until the Master rules.

## Tries
- P1: no code change. No test run.

## Helper
- Q: Can a mission keep its file by a second composer program, or must one deployment keep one tree? → A: a second program breaks overview rule 2; one program, one tree per approved version, which needs a docs change. Option A stands until the Master rules. One line added to 7.2b Q6.

## Lessons
- A strategy file lives on `deployments.file`. `template_versions` is still the reflex blocks. 7.2b has to store the file on the version before a patch has a base.
