# Host Tests (`host-old/tests/`)

How-to guide for writing and running tests in `host-old`. The binding rules live in [`context/workers/testing.md`](../../context/workers/testing.md) — read them first; this file does not repeat them.

## Running tests

```bash
cd host-old
bun test tests/unit/                      # Tier 1: pure & :memory: SQLite (~2–4 s)
bun test tests/integration/               # Tier 2: in-process (2a no-workerd, 2b real workerd)
bun test tests/e2e/                       # Tier 3: full subprocess host + real workerd
bun test tests/unit/books.test.ts         # One file at a time
bun tests/run.ts --jobs=3                 # Tiered parallel run (LPT-scheduled)
bun tests/run.ts --shard=1/4              # CI sharded run
```

## Which tier?

1. **Pure logic, schema/manifest, WASM in-process, or `:memory:` SQLite?** → `tests/unit/<topic>.test.ts` (**Tier 1**).
2. **HTTP routes, multi-module host logic, or scripted venue/model — no `workerd`, no `bunqueue`?** → `tests/integration/<topic>.test.ts` (**Tier 2a**).
3. **Needs real `workerd` (sandbox, kit, `paper-core`, `composer.wasm`, `tradingWorld`) — no host subprocess?** → `tests/integration/<topic>.workerd.test.ts` (**Tier 2b**).
4. **Needs full subprocess host, `bunqueue`, OS signals (`SIGINT`/`SIGTERM`/`SIGKILL`), or crash/reboot recovery?** → `tests/e2e/<topic>.test.ts` (**Tier 3**).

## Fixture builders (`tests/fixtures/`)

| Fixture | Tier | Purpose |
|---|---|---|
| `fixtures/tmp.ts` | Preload | Per-process short `TMPDIR` (`/tmp/agx-<pid>-*`) + `afterAll` leak check for `workerd`, `agx-*`, and `agx-c-*` sockets. |
| `fixtures/in-process.ts` | 2a | Wires `:memory:` SQLite, `createRooms`, `createBus`, `relayJournal`, `createTrading`, and optional `serve({ port: 0 })` without `bunqueue` or `workerd`. |
| `fixtures/fake-venue.ts` | 2a | Programmable in-process `Sandboxes` double (quotes, fills, stops, statements, errors). |
| `fixtures/model-server.ts` | 2a / 3 | Shared scripted OpenAI-compatible `Bun.serve({ port: 0 })` for scouts and compliance officer. |
| `fixtures/trading-world.ts` | 2b | In-process `createTrading` + real `createSandboxes` (`workerd`), with `freshSector()` / `freshOrb()` and clean `trading.stop()` teardown. |
| `fixtures/test-host.ts` | 3 | Shared subprocess host harness (`AGENTIX_PORT=0`, `AGENTIX_DRAIN_MS=1500`, drained stdout, `freshSector()`, `freshOrb()`, `stream()`, `killHard()`, `stop()`). |
| `fixtures/threads-bundle.ts` | 2b / 3 | Cached read-only symlinked threads directory (avoids repeated `cpSync`). |
| `fixtures/wait.ts` | 2 / 3 | `SectorStream` (SSE), `waitForRoom`, `waitStdout`, and bounded `waitUntil` (for non-journaled row transitions only). |
| `fixtures/start-trade.ts` | 3 | One-trade deployment helper backed by `SectorStream` and cached `/threads`. |

## Examples (one per tier)

### Tier 1 (`tests/unit/`)
```ts
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { decideStart, NO_KILLS } from "../../src/trading/engine";

describe("engine caps", () => {
  test("max_trades_per_run refuses at step policy", () => {
    const db = new Database(":memory:");
    migrate(db);
    // pure assertions, zero sleeps, zero I/O
    expect(decideStart(/* ... */)?.step).toBe("policy");
  });
});
```

### Tier 2a (`tests/integration/*.test.ts`)
```ts
import { afterAll, describe, expect, test } from "bun:test";
import { createInProcessHost } from "../fixtures/in-process";

describe("templates routes", () => {
  const world = createInProcessHost({ http: true });
  afterAll(() => world.close());

  test("POST /templates/check returns composer refusals", async () => {
    const res = await world.call("POST", "/templates/check", { file: "{}" });
    expect(res.status).toBe(400);
  });
});
```

### Tier 2b (`tests/integration/*.workerd.test.ts`)
```ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tradingWorld, type TradingWorld } from "../fixtures/trading-world";

describe("door with real workerd", () => {
  let w: TradingWorld;
  beforeAll(async () => { w = await tradingWorld({ extensions: ["fault-dex"] }); });
  afterAll(() => w.close());

  test("round trip fills on fault-dex", async () => {
    const orb = await w.freshOrb();
    const res = await w.start(["x:ok-ok1", "x:USDC"], "10", undefined, orb.id);
    expect(res.status).toBe(201);
  });
});
```

### Tier 3 (`tests/e2e/*.test.ts`)
```ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTestHost, type TestHost } from "../fixtures/test-host";

describe("sector stream E2E", () => {
  let h: TestHost;
  beforeAll(async () => { h = await startTestHost({ bundles: ["fault-threads"] }); });
  afterAll(() => h.stop());

  test("SSE delivers journal entries as they happen", async () => {
    const { sector, orb } = await h.freshSector({ network: "fault-net", extensions: ["fault-dex"] });
    const stream = await h.stream(sector.id);
    try {
      // trigger action after `: connected`, then await event
      const entry = await stream.waitFor((e) => e.type === "reconcile.baseline", 10_000);
      expect(entry.sector_id).toBe(sector.id);
    } finally {
      stream.close();
    }
  });
});
```
