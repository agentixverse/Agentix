# Worker 1 notes — step 10.1a (audit & destination map for host-old/)

## Now
Milestone: ROUND 2 STOP queued (F3 re-run). Disk OK (85%). F3 result: canonical bun test 834p/491f/4e / 1327 tests / 59 files / 816.26s — parallel-host FAILS still inflated (templates 8/0, deployments 27/0 pass standalone). Serial one-file sweep: 1111p/145f, 22 files red (paper 29, reflex 23, errors 15, findings 13, agents 11, paper-limit 9, rules 7, door 6, compliance 5, revoke 5, composer-versions 4, parity 4, capabilities 3, limits 3, indicators 2, 6 singles; permutations serial timeout). errors 5/12 fails identically in main checkout at df697e5 = real pre-existing merged redness, NOT this step. rules.test.ts standalone 3p/1t/7f (§5 names all 7, incl. 2 new from 9.4a/R1). §7 has both series labeled; §9 carries numbers. Report+README only; both series recorded before STOP.

## Facts found
- packages/README.md rules 1-6: one owner per fact; one database agentix.db + jobs.db; packages never import each other (kernel under all); door holds only key; imports via index.ts only; one tradespace.
- state-machine.mdx rule 1: "Each state is stored, derived or in memory, and never more than one of these." 21 machines listed. S1-S13, L1-L3.
- schema.mdx rules 1-4; tables incl. boots, users, sectors, orbs, thread_registry, threads, thread_storage, deployments, deployment_lanes, missions, journal, actions, templates, template_versions, tests, managers.
- rules.test.ts: CASTS_AT_MOST=133 (counts `as` casts across host-old/src + packages/*/src + host/src, code-only). MOVER = host-old/src/lifecycle/machine.ts (note: file is machines.ts? regex says `machine` — check) or packages/kernel/src/machine.ts. Checks: one owner per table via Owns lines, only owner writes, packages never import each other, index.ts only, no spelled-out state sets outside machines.ts, NAMES_A_SIDE list of 4 files, casts never rise.
- Stale tree lines per build-plan: harness/src/agents/manager.ts, harness/src/memory.ts (6.7b gone), tradespace/src/strategy/reflex/cel_wasm Go (6.10a) — README tree must lose these.

## Tries
Tries: (1) bunx tsc --noUnusedLocals --noEmit in worktree → TS2688 bun types missing, EXIT 1. (2) bun test tests/money-genes.test.ts → Cannot find module '@agentix/spec'. (3) same in main checkout → PASS (10 pass).
## Helper
Q: worktree node_modules missing — symlink / bun install / run tests in main / ask manager? A (Gemini 4 Neon low, thread link in STOP report): option (d) stop and ask manager; manager should run context/workers/bin/setup-wt.sh <worktree> (links node_modules, copies dist outputs, builds spec). Confidence high.
## Lessons
Worktree bootstrap: setup-wt.sh must run before any bun test/tsc in a fresh worktree (node_modules absent otherwise; bunx tools still work since they self-download).
Baseline is RED at 07acf01: rules.test.ts 5 fail (casts 267>133 etc.) — 'same number of tests as before' ≠ green; document before/after counts.
madge --circular <dir> processes 3 files and finds nothing; madge --circular <entry main.ts> processes 82 and finds 6 cycles.

## Tries (round 2)
Tries: (1) full bun test host-old → 1207 pass / 208 fail / 20 errors / 1417 total / 3876s contended (2 other workers' bun test in same worktree). (2) packages/spec 1816/20/1836; kernel 20/0/20 green. (3) per-file verify touched areas: modes 19/1 (same baseline fail), money-views 10/0, templates 8/0, deployments 27/0, reflex 30/7 (same 7 baseline), replay 37/0, rules 5/1/5 identical. (4) map script /tmp/w1-map.ts → 90 files, 90 entries, 0 unmapped, EXIT 0.
## Lessons (round 2)
Manager's plan-decision at bottom of old 10.1a.md: modes/ → packages/modes (10.1c own package), NOT tradespace/trading/modes. README tree must gain a modes/ package line.
bus.ts deletion suspect CLEARED: infrastructure/bus.ts has 3 importers (composition/host, sandbox/sandboxes, reflex lanes area).
ROUND-2 CORRECTION: the Round-1 §2 hot-file dead-export list (missionsList/fillAction/noticeRefusal/Refused-dead) was WRONG — rg shows missionsList/fillAction/noticeRefusal don't exist, Refused is imported by lanes.ts/step.ts. No dead exports found in hot files (kit.ts/spot.ts all referenced). The later-cleanup queue is now §1 jscpd copies only.
A fast fail in my touched file (modes.test 3.21ms) was triaged by running it in main checkout and finding it identical at baseline — headline rule: always isolate-compare touched-file fails before blaming my edit.
jscpd/knip/madge all ran (logs /tmp/claude-501/w1-{jscpd,knip,madge}.log); their outputs needed heavy manual filtering (generated/spec noise in jscpd; false-positive kit files in knip; directory-arg blindness in madge).

## Round 2 (F1–F4)
F1 residue in MY OWN Round-1 report (self-audit): (a) §2 fabricated hot-file dead exports (missionsList/fillAction/noticeRefusal — rg=0). (b) §5 venue_unresponsive/facts/README.md:2 — fabricated; kills.ts uses `unanswering` and does kill. (c) §8 'fitted with slack' typo. (d) §9 arithmetic −24 (5+17+2+2=26, total 39) + uncommitted/'nothing committed'/tmp-path residue. (e) §8 stub script.
F2 lesson: a script literal containing '## 9.' truncates its own section parse (indexOf finds the literal inside itself) → build markers as '## '+'9.'. Found via 0-map run; 90/90/0 after fix.
Cast algo (rules.test.ts:127-134): codeOnly (blank strings/comments) → strip import/export-from lines → /\bas (?!const\b)[A-Za-z_{([]/g over host-old/src+packages/src+host/src. Casts in df697e5 tree: 275.
F4 verified: Refusal dup is real (kernel/src/refusal.ts write-up: 'Today: host-old/src/tradespace/errors.ts … two types for one idea'). missions writers ARE 3: schedule.ts:57 + trading.ts:1089 + reconcile.ts:583 (adoptPosition, 9.4a). actions INSERT writers ARE 2: door.ts:228 + reconcile.ts:590.
F3 note: stray timeout-300 wrapper from another worker (reflex.test.ts in /tmp/w3-610a-p2-core) shares box load; tracked by bun pid (18402). Load avg ~2.3; suite launched after their-bound expired.
