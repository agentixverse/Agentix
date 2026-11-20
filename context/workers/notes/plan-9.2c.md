# plan-9.2c

Owner: Worker 4. Card: `context/workers/tasks/plan-9.2c.md`. Report: `context/reports/9.2c.md`.

## Now

Milestone P1, done and ready to report as a STOP. The report is written (8 sections, 6.9 shape). No code changed, no tests run. Nothing uncommitted on my side (the checkout had `context/reports/8.2a.md` already modified by someone else when I resumed).

## Facts found

- HEAD `a573343` at write time (log: `a573343 Plan for 9.2b (Worker 2)` on top; `git status` showed `M context/reports/8.2a.md` — not mine, left untouched).
- 9.2c in `context/build-plan.md:1392-1426`: issues pinned above missions, never folded; marks on the sector switcher and the collapsed sidebar; `app/src/routes/issues/$id.tsx` over `GET /issues/:id` + `POST /issues/:id/chat`; Approve/Reject `POST /adjustments/:id/approve|reject`; Dismiss `POST /issues/:id/dismiss`; four settle buttons; agents screen with officer's card, past issues/reviews, daily closes, model budget. Run: `bun test app/tests/issues` with tests naming `app/screens.10`, `app/screens.12`, `laws/reconciliation.6`.
- Model: `context/reports/6.9.md` (240 lines, sections "1. Answer first ... 7. Not checked") — copied its shape, including "Not checked" honesty about what wasn't read.
- Host already serves everything the app needs except three things: `GET /sectors/:id/issues` and `GET /issues` with `?state=open` (`host-old/src/api/server.ts:322-327` → `issuesList`, `host-old/src/reflex/adjustments.ts:342-346`); `GET /issues/:id` → `issueView` (:329-339, carrying messages/held/adjustments); the whole button set (approve/reject :338-343, dismiss :334-337, accept_balances :286-290, accept_position :291-296, outside_care :297-301, write_off :362-364).
- Two docs-ahead holes: `model_calls_per_day` is at `docs/reference/laws/policy.mdx:18` and decision 38 but absent from `SectorPolicy` (`host-old/src/trading/door.ts:32-47`) — grep zero hits repo-wide; write-off has no target — `IssueRow` carries no action id (:28) and the `unresolved_at_boot` kill is raised with no detail (`host-old/src/trading/trading.ts:712`).
- The `app/` tree is still the TanStack starter (`app/src/routes/` = `__root.tsx`, `about.tsx`, `index.tsx`; no `app/src/api/`, no `app/tests/`). So 9.2c depends on [9.1] (frame, client, switcher, sidebar) and [9.2a] (the conversation screen whose message table the issue screen reuses — `docs/concepts/reconciliation.mdx:33`).
- Old app look (rule 10, done for real): `agentix-retarded/app/src/routes/_main/observatory/agents.tsx` (378 lines) is a scouts/managers population roster with placement + cadence levers — nothing about issues, budgets, or reviews; grep for adjustment/suspense/approve in the old app gives incidental hits only; no issue/adjustment screen exists there. Keep: derived-not-stored; cut: levers + roster.
- Budget enforcement design: count today's `issue.said`/`issue.failed`/`review.done` from the journal in `wake()` (durable, survives restart — the journal is the one substrate, `docs/concepts/agents.mdx:11`); default 200; past budget → items wait frozen (`docs/concepts/agents.mdx:20-21`).
- Reminder: no officer hourly wake exists or is asked for — rule 12 (screens.mdx:54) is overdue MARKS only; the 'reminder that grows' is the client-side age display. (Earlier I misread rule 12 as an hourly officer-reminder rule and designed a tick() wake for it; scout verification caught it — 'reminds' has zero docs hits. Cut.)

## Decisions and why

The handbook's *When to stop: the ladder*, copied verbatim as proof of reading (it is short):

> **One try.** You have read the card, the report it cites, the docs it names and the code it touches. You run what it asks. If it doesn't work, change one thing whose cause you can name, and run it again.
>
> **Tries 1–2.** Name the cause in the notes, in one sentence, and the change that follows from it. If the change works, say so in the report.
>
> **Try 3 fails.** You may ask the helper, once, in one question, naming the three things you tried. Write the answer in the notes verbatim.
>
> **Still failing.** STOP and report. Do not start a fourth try.
>
> **Stop at once, whatever the try count,** when the fix would reach past the card's scope: editing something the card doesn't name, running a command that touches a network you don't own, changing what the tree's rule is for everyone, or deleting something that isn't yours.
>
> Each milestone in Suggested order is a STOP point. If you can't finish one of them, you stop and report to the manager. Whatever is left, report exactly what you left and what you tried.

- Decisions Q1–Q8 are in the report §2. Load-bearing ones: Q5 (expose `action_ids` on the issue view — the alternative of parsing messages is fragile); Q6 (journal-counted budget, default 200 — durable across restart, the Done-when needs exactly this); Q7 (the field gates the officer in this step; other roles are the manager's call — don't silently extend); Q8 (rule 12 is marks only — the growing reminder is the client-side age display, no host wake).
- Spikes: none — the build plan says 'Spikes. None.' (build-plan:1413) and I believe it. The sidebar-fold risk is M1's STOP.
- STOPs marked at M1 (9.1 not landed), M2 (Q6), M4 (Q2).

## Tries

- P1: read handbook, card, notes, build-plan 9.2c, the model (6.9), the six named docs pages, then the host surface with grep + targeted reads (adjustments.ts whole, compliance.ts whole, server.ts routes 280-389, door.ts policy, journal.ts rooms, trading.ts writeOff/kills, host.ts tick wiring, harness runner budget). Read the old app's agents page whole + grepped it. Wrote the report. No code, no tests — by the card.

## Helper

Not called.

## Lessons

- The calendar rule 10 names "the old app", and the plan format this round demanded a "From the old code" section anyway (manager's standing order since plan-8.1b). Writing the look into the report both ways worked: it showed the old agents screen is a different screen, which is a finding, not a dead end.
- `model_calls_per_day`: docs-ahead-by-two (policy.mdx + a decision) and zero code. The `// proves:` counting wouldn't catch it either, since only app tests name these rules and the app doesn't exist yet. Flagging it in the plan's Answer first was the right weight.
- The write-off button needing an action id nothing hands it is the kind of thing only a line-by-line pass catches: the route, the view, and the kill-raise are three files apart.
