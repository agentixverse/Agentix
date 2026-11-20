# Notes: plan-9.2a   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/9.2a.md, this notes file, and the "From the old code" section in context/reports/8.2a.md. Open questions: none. Helper not called.

## Facts found
- HEAD `74b61b8`. screens.mdx:24-31 three signs. Rules 1-2 sign, 3 conversation, 4 composer messages, 5 scout answer, 6 who/confidence/rating, 8 closed by, 11 frozen mark. Rules 7, 9, 10, 12, 13 are 9.2b and 9.2c.
- journal.mdx:147 mission.closed realized or null, by enum. :155 scout.said kinds include reflection. :156 scout.answered changed and refused. :164 user.feedback. Rules 4, 7, 10, 13. Routes :195-198 already built.
- agents.mdx:84 the journal is the transcript. :93 the scout wakes on its mission closing. :94 no model refuses chat.
- app-ui.mdx:8-22 is a position ticket (P&L, stops, threads). :29 a frozen thing looks held, reason one click away. The ticket is not in 9.2a's finished shape.
- missions.mdx:42 one mission, one journal. :43 closes only when flat and nothing in flight.
- New app is the starter. app/src/routes/__root.tsx:11 is createRootRoute with Header and Footer. app/package.json scripts have no test. No testing-library.
- GET /missions/:id/journal is server.ts:347-351, paged in journal.ts:314-318, cap 500. POST /journal/:id/feedback is server.ts:353-357 and journal.ts:365-375. POST /missions/:id/chat is server.ts:344-345, which calls MissionScouts.chat (host.ts:104, scout.ts:273-281). Closed journal accepts chat, scout.said, user.feedback, mission.closed (journal.ts:81).
- Stream is GET /sectors/:id/stream (server.ts:368, :176-202). Room name is journal.${sector}.${mission} (journal.ts:164-165).
- GET /sectors/:id/kills is server.ts:395-396. covers and killsOver are kills.ts:140-146. levelOf is :149-150. trading.view does not include freeze or realized (trading.ts:1036-1047). No route lists a sector's missions.
- Reflection is already written in host-old/src/agents/scout.ts:200 when the wake's events include mission.closed. No model returns before wake (scout.ts:250-255) and writes nothing for a close. The harness file is an empty stub (packages/harness/src/agents/scout.ts:1-13) pointing at host-old. agents.test.ts:181 already waits for one reflection but uses `some`, not a count of one.
- rules.ts:35 scans host-old and packages tests only. rules.ts:41 scans packages/spec/cases/*.json, not a nested app/ folder.
- Old app: mission-icon.tsx:8-59 three signs, zero and null stay the chart. nav-bot-action.tsx:43 caps the list at 5. actions/$actionId.tsx:320-334 is the conversation. :442-465 draws old type names (AI_ANALYSIS and so on). :311-314 hardcodes +1.8%.

## Decisions and why
- When to stop: the ladder, copied from the handbook:

- **One try** is one change plus one test run.
- **Tries 1 and 2** on a problem: fix it yourself, and log each try with its exact error in Tries.
- **Try 3 fails:** call your helper (below), apply its advice, and log it.
- **Still failing after the helper's advice:** **stop.** Report to the manager with every try, the helper's answer and the error. Never make a fourth guess.
- **Stop at once, and ask the manager, when:**
  - the card and the docs disagree, or a rule reads two ways (the helper may advise; the manager decides);
  - the work needs a file the card doesn't name, or a package installed;
  - the only way to green you can see is a shortcut (below).
- **A milestone marked STOP:** report, then wait.

- A sum of exactly zero is the chart glyph. The docs name above zero and below zero, and the old icon does the same for zero. Written as Q1.
- The app does not price assets. More than one quote asset is summed by the host. Written as Q1.
- The reflection stays in host-old. A second writer in the empty harness file would double it. Written as Q4.
- No helper call. No rule read two ways that the defaults don't settle.

## Tries
- P1: no code change. No test run.

## Helper
- not called.

## Lessons
- Lesson (plan-7.2b): give the helper only the question template, never the handbook or its Reporting section.
