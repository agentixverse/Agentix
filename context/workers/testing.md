# Testing rules (internal)

Internal rules for agents writing and maintaining Agentix's host tests. Cite by number (e.g., "testing rule 3"). For fixture names and examples, see `host-old/tests/README.md`.

## Rules

1. **Pick the lowest tier that exercises the real boundary.**
   - **Tier 1 (`tests/unit/*.test.ts`):** pure logic, schema/manifest validation, CEL/WASM in-process, and `:memory:` SQLite. Starts no host, no HTTP server, no `bunqueue`, and no `workerd`.
   - **Tier 2a (`tests/integration/*.test.ts`):** in-process `serve()` / `createTrading` / `createRooms` / `createOfficer` / `createMissionScouts` on `:memory:` SQLite with fixture doubles (`fake-venue.ts`, `model-server.ts`). No subprocess host, no `bunqueue`, no `workerd`.
   - **Tier 2b (`tests/integration/*.workerd.test.ts`):** in-process `createSandboxes` / `tradingWorld` / `startProgram` / `testThread` with **real `workerd`** and no host subprocess. Use whenever the assertion crosses the `workerd` sandbox, kit, or venue boundary without needing OS signals or `bunqueue`.
   - **Tier 3 (`tests/e2e/*.test.ts`):** full subprocess host (`fixtures/host.ts` or `src/main.ts`) with real `workerd`, `bunqueue`, and OS signals. Use only for full-stack E2E, crash/reboot durability, lockfile, signal handling, or host-lifecycle proofs.

2. **Share a host when tests are compatible; isolate a host when global state mutates.**
   - In Tier 3 and Tier 2b, boot one shared host or world per compatible `describe` (or file) in `beforeAll` and stop it in `afterAll`, giving each test a fresh sector/orb and globally unique `command_id`s.
   - Always use a **dedicated host** for: `SIGKILL`/crash/reboot tests, `AGENTIX_MODEL` unset or `AGENT_BUDGET` exhaustion (runner hourly budget is host-wide, `runner.ts:27`), `PUT /tradespace/policy` or live tradespace exposure tests (`trading.ts:656`), release revocation or on-disk release tampering, failpoint tests (`fail.ts:19`), and exact global `/sandboxes` or `/bus` count assertions.
   - Cap shared-host pools at ~8–12 tests or archive/close orbs in `afterEach` so background clock rechecks and sandboxes do not accumulate.
   - **A timeout must never kill the shared host:** Bun's per-test timeout kill reaches child processes in the runner even when booted in `beforeAll`. Give e2e files realistic timeouts (`setDefaultTimeout(30_000)`, or higher for known long tests) so slow passes never time out, isolate tests that can time out (and place them after shared-host tests), and assert shared-host health in `afterEach` (`assertHealthy(shared)`).

3. **Wait on events or a pinned clock; never `Bun.sleep` or `setTimeout`.**
   - In Tier 3, wait for journal entries via `SectorStream` (`GET /sectors/:id/stream`, reading through `: connected` before acting, with `/journal?after=<seq>` catch-up and `AbortController` cleanup in `finally`). Wait for host lifecycle via stdout JSON events (`waitStdout`).
   - In Tier 2, wait for journal/room events via `joinJournal` / `rooms.watch` (never overwrite `onAppended(db, ...)` when `relayJournal` owns `journal.ts:66`).
   - For non-journaled row transitions (orb `connected`, studio test `done`/`failed`/`cancelled`), use the shared bounded `waitUntil` helper — never ad-hoc `while` loops.
   - Where elapsed time *is* the subject under test, use the pinned `Clock` (step 11.1a) once available; until then, use minimal valid env intervals and tag the line `// clock-11.1a:`.

4. **Isolate every file for process-per-file parallelism.**
   - Every HTTP server and host binds an ephemeral loopback port (`AGENTIX_PORT="0"`, `Bun.serve({ hostname: "127.0.0.1", port: 0 })`). Never hard-code a port.
   - Every file runs under `fixtures/tmp.ts` with its own short private `TMPDIR` (`/tmp/agx-<pid>-*`, `< 30` chars so `socketFolderPath` stays inside it) and a unique absolute `AGENTIX_DATA_DIR` per host. Never hard-code `/tmp/<fixed>` or share a data directory across unrelated tests.
   - Never run two `createHost()` instances in the same OS process (`bunqueue` embedded manager is a process-global singleton, `queue.ts:67`).
   - Teardown must verify zero surviving `workerd` processes and zero surviving `agx-*` or `agx-c-*` socket folders after a graceful stop; intentional crash tests clean up their own socket folder after reboot assertions.

5. **Use the shared fixture builders; never put fakes in `src/`.**
   - Use `tests/fixtures/test-host.ts` (Tier 3), `tests/fixtures/in-process.ts` + `fake-venue.ts` (Tier 2a), `tests/fixtures/trading-world.ts` (Tier 2b), `tests/fixtures/model-server.ts`, `tests/fixtures/threads-bundle.ts` (symlinked read-only threads, not repeated `cpSync`), and `tests/fixtures/wait.ts`.
   - Do not copy-paste `boot()`, `until()`, or `afterEach()` cleanup into test files.
   - Test doubles and hooks live strictly under `host-old/tests/fixtures/`, never in `host-old/src/` or `packages/`.

6. **Preserve every `// proves:` tag.**
   - Every docs rule proved by a test carries a `// proves: <page>.<n>` comment matching `packages/spec/tests/rules.ts`.
   - Never drop, rename, or weaken a `// proves:` tag when moving or refactoring a test.

7. **Red first, and run one file at a time.**
   - Write a failing test that fails for the right reason before changing product code. Never rewrite a test's expectation to hide a real product bug.
   - When running host tests during development, run one file at a time (`bun test <file>`) and log the run, or use `bun tests/run.ts` with bounded concurrency.
