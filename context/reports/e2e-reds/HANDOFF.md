# e2e-reds: handoff (Manager, 2026-11-24)

Worker 6 stopped mid-task when the owner moved this lane to another model. Branch fix/e2e-reds, base a524de6. Nothing is committed.
Task card: context/workers/tasks/test-errors.md. Rules: one e2e file at a time, load under 8; logs in this folder; no reviewer subagents. The Manager reviews and merges. Don't commit; send the Manager a STOP report.

## State at handoff (Manager checked)

- findings.test.ts: the temporary PROBE throw is **restored** to HEAD (`git checkout`). The file is clean.
- tsc 0 and unit 570/0 after Worker 6's changes: tsc-handoff.log, unit-handoff.log.
- Uncommitted: server.ts, figures.ts, permutations-mission.test.ts, revoke.test.ts.

## Done (the Manager has accepted the reading; the e2e green runs are Worker 6's)

| File | Was | Now | Class | Change |
|---|---|---|---|---|
| permutations-core 3, permutations-kills 1 | red | 124/0, 39/0 | P (money views) | `GET /orbs/:id/balances` with no threads running answers 200, each asset unpriced with the reason (valuation rule 2), not 503. `figures.ts` `orbBalances` makes its price call inside the try, so a NoValue makes the asset unpriced; other errors still throw |
| permutations-mission 1 | red | 49/0 | T | "archive its orb · exploring" built its exploration from a lost request (an entry in flight, so 409 is right). It now uses x:reject-ok |
| revoke 1 | red | 14/0 | T | a revoking release isn't installed, so a new deploy gets 400 connection.missing_trade. The test asserts the 400 and that no mission starts |

## Open, in order

1. **findings** (2): "another asset counts toward the limit" and "two sectors cant_say" fail every time in the full file and pass alone at load 3. On the shared host the mission starts and never asks for its entry within 12 s. Mission ids reach about 90 by deployment 11. Unconfirmed lead: earlier deployments keep re-exploring and load the shared host. Next check: count explorations per deployment over the file. If earlier tests' deployments keep running, undeploy them in the test (T); if exploring never stops when it should, that's P (missions.mdx).
2. **agents** (1): the 4 old reds pass on the fresh wasm. One teardown red is left: "socket folders outlived their host" (2 composer dirs). It's probably the same as door's G6 fix (remove crash-killed hosts' agx-c- folders in afterAll). Trace it before copying that fix.
3. Re-run the touched e2e files once each, alone: permutations-core, -kills, -mission, revoke, findings, agents. Then tsc and unit.
4. STOP report in this folder, like test-errors' STOP.md, with a money-path note for server.ts and figures.ts.
