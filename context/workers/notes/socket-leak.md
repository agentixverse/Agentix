# Socket leak — Worker 3 notes

Now: STOPPED. Product fix complete; Sol rounds 1-4; round 4 was the budget-lifted final review (OBJECT, 3 findings — all valid, all small, all fixed).

## Root cause
`composer-spawn.ts` spawned workerd with `stderr: "pipe"` and never drained it: wedged workerd never exits, `proc.exited` never settles, `stop()`'s unbounded wait hangs, manager's sequential stop awaited it → folder removal never ran and the walk aborted remaining composers. Fixed: stderr drain, `spawned` registry with per-owner tokens (+ sockets on entries), bounded stops, `sockets` on handle, readiness cleanup guarded per step, `/health` 1s deadline via unixFetch signal, whole post-mkdirSync spawn body in a guarded try. Manager is the one owner: `ownedFolders` for finished handles, concurrent batch stops + single 8s budget (sweep→ settle-in-flight → sweep→ rmSync), so removal lands inside the drain+5s grace. Runtime: owner forwarded (was silent no-op), `runCycle`/`deliver`/`syncDeploymentState`/`drain` stopped-guarded (fixes flaky exit-1-on-SIGTERM). Host exit fallback `killComposerProcs`.

## Repro → fix
Guard reproduction on a439f52: full deployments.test.ts leaked 4 agx-c folders (deps 1,5,8,10, spawn/stop-paired, no stop records); crash-skipped pre-fix leaked 3 (SIGKILL fixture path). Post-fix full file: 0 product-owned leaks (only crash-test SIGKILL folders remain — Worker 7's cleanup scope).

## Red test (exact/host-scoped)
End of e2e/deployments.test.ts, appended only. 8 deploys, all started-event sockets exist, undeploy 2 (200 + composer.stopped + sync folder removal while running), 6 alive, `await h.stop()` (fixture graceful stop: throws on non-zero exit/surviving workerds), all 8 gone. Green: isolated 10/10 (5+3+2), full file in 4/4 runs (including 9.9s under load). RED proof: pre-fix guard leak 4→0 (on HEAD the test fails at the new `sockets` log field by design — no HEAD-red is possible without tmp scanning, which the Manager forbade).

## Battery (all solo, one at a time, final round-4 state)
deployments (full): roster green; fails = crash-test SIGKILL folders (Worker 7), GET /deployments + load-flaky `never: live` mission waits (isolated: pass). composer-host 68/1 (sell-of-everything = pristine-a439f52 fail, stash-verified). composer-deploy 16/0. composer-versions 2pass/2fail (baseline-identical). sandbox 49/0. tsc: main@83f2349 exit 0; 6 errors at a439f52 byte-identical with/without diff (rewrite-moved files: errors.test.ts(18,17), paper-limit.test.ts(5,20),(103,10), reflex.test.ts(196,19),(197,18), sandbox.workerd.test.ts(142,37)).

## Sol
4/4 calls used per mandate (codex/gpt-6.2-sol, medium): R1 OBJECT 5, R2 OBJECT 6, R3 OBJECT 5, R4 OBJECT 3 — all findings valid, all fixed. No 5th call by instruction; post-fix state is unreviewed beyond this worker's verification.
