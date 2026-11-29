// F21 (D2): `in_test` at run time is the composer's job via `unsupplied: string[]` in load/run context.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents, unsuppliedConnections } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";

const parityManifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
);
const surface = surfaceOf([parityManifest]).surface;

const T0 = 1_700_000_000_000;
const H = 3_600_000;
const bar1h = (t: number, c: number) => [t, c, c, c, c, 1_000_000] as any;
const INSTRU = JSON.parse(
  '{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}',
);
const TRADE = {
  spot: {
    assets: ["x:OPEN", "x:USDC"],
    side: "buy",
    qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 },
    type: "market",
  },
} as any;

function makeBatch(file: string, extra: {
  bars?: any[];
  events?: any[];
  unsupplied?: string[];
} = {}) {
  const bars = extra.bars ?? [
    bar1h(T0, 100),
    bar1h(T0 + H, 100),
    bar1h(T0 + 2 * H, 100),
    bar1h(T0 + 3 * H, 100),
  ];
  const events = extra.events ?? batchEvents({
    file,
    interval: "1h",
    from: T0,
    to: T0 + 4 * H,
    ms: H,
    bars,
    others: {},
    data: {},
    thread: "parity-net",
    assets: ["x:OPEN", "x:USDC"],
    missions: [],
  });
  return {
    assets: ["x:OPEN", "x:USDC"],
    thread: "parity-net",
    trade: TRADE,
    bars,
    ms: H,
    first: 0,
    others: {},
    data: {},
    fingerprint: "x",
    blocks: [],
    entry: {},
    rules: { orb: {}, sector: {} },
    allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot"] },
    instrument: INSTRU,
    starting: null,
    thresholds: [],
    usd: null,
    hasUsdLimit: false,
    recorded: [],
    disarmed: [],
    gaps: [],
    costs: [{ fee_bps: 0, slippage_bps: 0, delay_ms: 0, volume_share_bps: 10000 }],
    feeIn: "received",
    values: {},
    sweep: [],
    cost_sources: {},
    file,
    surface,
    events,
    toolAnswered: {},
    scoutAnswered: {},
    ...(extra.unsupplied !== undefined ? { unsupplied: extra.unsupplied } : {}),
  } as any;
}

const baseInputs = {
  pair: {
    schema: { type: "assets", mode: "spot" },
    by: "fixed",
    default: ["x:OPEN", "x:USDC"],
  },
};

function baseUses(extra: Record<string, unknown> = {}) {
  return {
    main: { orb: "parity-net" },
    ...extra,
  };
}

function baseRooms(extra: Record<string, unknown> = {}) {
  return {
    bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 2, wake: "each" },
    ...extra,
  };
}

function buyAndStop(stopTrigger = "80.0") {
  return [
    {
      id: "n_buy",
      kind: "call",
      title: "buy",
      tags: ["entry"],
      tool: "main.trade",
      deadline: "1h",
      input: {
        spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } },
      },
      as: "entry",
    },
    {
      id: "n_stop",
      kind: "call",
      title: "stop",
      tags: ["stop"],
      tool: "main.trade",
      deadline: "1h",
      input: {
        spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: stopTrigger } },
      },
      as: "stop_ord",
    },
    {
      id: "n_stop_wait",
      kind: "wait",
      title: "stop filled",
      if: "stop_ord.state == 'filled'",
    },
  ];
}

describe("F21 (D2): composer in_test via unsupplied: string[]", () => {
  test("1. unsupplied room with in_test: pass disarms wait as pass", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-pass",
      directions: "in-test-pass",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "quote-check", if: "q.body[0].bid > 0.0" },
          ...buyAndStop(),
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["q"] }));
    expect(r!.fills).toHaveLength(1);
    expect((r!.fills[0] as any).basis).toBe("open");
  });

  test("2. unsupplied room with in_test: block disarms wait as block", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-block",
      directions: "in-test-block",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "block" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "quote-check", if: "q.body[0].bid > 0.0" },
          ...buyAndStop(),
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["q"] }));
    expect(r!.fills).toHaveLength(0);
  });

  test("3. mixed pass + block unsupplied rooms in one wait: block wins", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-mixed",
      directions: "in-test-mixed",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q_pass: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "pass" },
        q_block: { from: "main", room: "market.{assets}.bar.5m", assets: ["pair"], last: 1, wake: "each", in_test: "block" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "mixed-check", if: "q_pass.body[0].bid > 0.0 && q_block.body[0].close > 0.0" },
          ...buyAndStop(),
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["q_pass", "q_block"] }));
    expect(r!.fills).toHaveLength(0);
  });

  test("4. unsupplied room with missing in_test is refused at composer load", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-missing",
      directions: "in-test-missing",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "quote-check", if: "q.body[0].bid > 0.0" },
          ...buyAndStop(),
        ],
      },
    });
    const bars = [bar1h(T0, 100), bar1h(T0 + H, 100)];
    const events = [
      { kind: "data", id: "e0", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + H, visible_at: T0 + H, body: [{ time: T0, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
    ];
    await expect(replayBatch(makeBatch(file, { bars, events, unsupplied: ["q"] }))).rejects.toThrow(/in_test/);
  });

  test("5. stop call reading an unsupplied room is refused at composer load", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-order-refused",
      directions: "in-test-order-refused",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "wait-bar", if: "bars.body[0].close > 0.0" },
          ...buyAndStop("q.body[0].bid * 0.9"),
        ],
      },
    });
    await expect(replayBatch(makeBatch(file, { unsupplied: ["q"] }))).rejects.toThrow(/unsupplied|disarm/i);
  });

  test("6. a supplied pass room is NOT disarmed and still waits before its first event", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-supplied-pass",
      directions: "in-test-supplied-pass",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "wait-quote", if: "q.body[0].bid > 95.0" },
          ...buyAndStop(),
        ],
      },
    });
    const bars = [bar1h(T0, 100), bar1h(T0 + H, 100), bar1h(T0 + 2 * H, 100), bar1h(T0 + 3 * H, 100)];
    // Quote arrives only at T0 + 2*H (bar 3), NOT on bar 1 or bar 2:
    const events = [
      { kind: "data", id: "e0", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + H, visible_at: T0 + H, body: [{ time: T0, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
      { kind: "data", id: "e1", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + 2 * H, visible_at: T0 + 2 * H, body: [{ time: T0 + H, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
      { kind: "data", id: "e2", room: "market.parity-net.x:OPEN-x:USDC.quote", time: T0 + 2 * H + 1, visible_at: T0 + 2 * H + 1, body: [{ bid: 99, ask: 101 }] },
      { kind: "data", id: "e3", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + 3 * H, visible_at: T0 + 3 * H, body: [{ time: T0 + 2 * H, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
    ];
    const [r] = await replayBatch(makeBatch(file, { bars, events, unsupplied: [] }));
    expect(r!.fills).toHaveLength(1);
    expect((r!.fills[0] as any).at).toBe(T0 + 3 * H);
  });

  test("7. wait and if-condition disarm without evaluating (pass vs block) and unsuppliedConnections refuses missing in_test / order reads", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-wait-and-if",
      directions: "in-test-wait-and-if",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q_pass: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "pass" },
        q_block: { from: "main", room: "market.{assets}.bar.5m", assets: ["pair"], last: 1, wake: "each", in_test: "block" },
      }),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "wait-pass", if: "q_pass.body[0].bid > 0.0" },
          {
            id: "n_1_2",
            kind: "if",
            title: "regime",
            if: "q_block.body[0].close > 0.0",
            then: [
              { id: "n_1_2_a_1", kind: "wait", title: "never", if: "false" },
            ],
            else: [...buyAndStop()],
          },
        ],
      },
    });
    const batch = makeBatch(file, { unsupplied: ["q_pass", "q_block"] });
    expect(unsuppliedConnections(file, batch.events, ["x:OPEN", "x:USDC"])).toEqual(["q_block", "q_pass"]);
    const [r] = await replayBatch(batch);
    // wait-pass passes, q_block condition blocks so if takes else-branch and fills!
    expect(r!.fills).toHaveLength(1);

    // prepareBatch-level unsuppliedConnections refuses missing in_test and call reading unsupplied:
    const badOrderFile = JSON.stringify({
      agentix: 2,
      name: "bad-order",
      directions: "bad-order",
      explore: "once",
      uses: baseUses(),
      inputs: baseInputs,
      rooms: baseRooms({
        q: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: { id: "n_1", kind: "line", title: "main", children: [...buyAndStop("q.body[0].bid * 0.9")] },
    });
    expect(() => unsuppliedConnections(badOrderFile, batch.events, ["x:OPEN", "x:USDC"])).toThrow(/unsupplied|disarm/i);
  });

  test("8. uses.<cap>.in_test: skip resolves try-call to { ok: false, error: 'skipped_in_test' } and lets fallback fill", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "in-test-cap-skip",
      directions: "in-test-cap-skip",
      explore: "once",
      uses: baseUses({
        scout: { thread: "scout", in_test: "skip" },
      }),
      inputs: baseInputs,
      rooms: baseRooms(),
      tree: {
        id: "n_1",
        kind: "line",
        title: "main",
        children: [
          { id: "n_1_1", kind: "wait", title: "bar", if: "bars.body[0].close > 0.0" },
          {
            id: "n_1_2",
            kind: "call",
            title: "ask scout",
            tool: "scout.ask",
            try: true,
            input: { prompt: "go?" },
            as: "scout_res",
          },
          {
            id: "n_1_3",
            kind: "if",
            if: "scout_res.ok ? scout_res.value.go : (scout_res.error.kind == 'skipped_in_test')",
            then: [...buyAndStop()],
          },
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["scout"] }));
    expect(r!.fills).toHaveLength(1);
    expect((r!.fills[0] as any).basis).toBe("open");
  });
});

test("live v2 tool replies replay by ask identity, including null success and failure", async () => {
  const { Database } = await import("bun:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { migrate } = await import("../../src/infrastructure/database");
  const { append } = await import("../../src/trading/journal");
  const { startProgram } = await import("../../src/composer/runtime");
  const { journalForDeployment } = await import("../../src/reflex/studio");
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF");
  const dir = mkdtempSync(join(tmpdir(), "agentix-recorded-tools-"));
  const time = Date.now();
  db.run("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's', 'h', ?)", [time]);
  db.run("INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, created_at) VALUES (7, 1, 1, 'deployed', 'd', 'h', ?)", [time]);
  db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at, deployment_id) VALUES (42, 1, 'host', 'live', 'm', 'h', ?, 7)", [time]);
  append(db, { sector_id: 1, deployment_id: 7, mission_id: 42, at: time, type: "mission.started", by: { kind: "host" }, content: { deployment_id: 7, version: "1", lane: {} } });

  const file = JSON.stringify({
    agentix: 2, name: "recorded", directions: "record", explore: "once",
    uses: baseUses({ feed: { thread: "test-feed", in_test: "pass" } }), inputs: baseInputs,
    tree: { kind: "line", id: "line", title: "record", children: [
      { kind: "call", id: "first", title: "First", tool: "feed.read", input: { key: "same" }, as: "first", deadline: "1h", try: true },
      { kind: "call", id: "second", title: "Second", tool: "feed.read", input: { key: "same" }, as: "second", deadline: "1h", try: true },
      { kind: "if", id: "gate", title: "Check replies", if: "first.ok && first.value == null && !second.ok && second.error.kind == 'tool'", then: [buyAndStop()[0]] },
    ] },
  });
  const toolSurface = { ...JSON.parse(surface), tools: {
    "test-feed.read": { input: { type: "object", properties: { key: { type: "string" } } }, output: { type: "null" }, pure: false },
  } };
  let calls = 0;
  let liveOrders = 0;
  let prog;
  try {
    prog = await startProgram({
      db, deploymentId: 7, sectorId: 1, orbId: 1, dataDir: dir,
      readProgram: () => ({ file, surface: JSON.stringify(toolSurface), save: null }), writeSave: () => {},
      callTool: async () => {
        if (++calls === 1) return { output: null };
        throw new Error("fixture tool failed");
      },
      sendDoorAsk: async () => {
        liveOrders++;
        expect(journalForDeployment(db, 7, time, Date.now() + 1).recordedTools).toHaveLength(2);
        return { status: "done", value: {} };
      },
    });
    await prog.deliver({ kind: "connection", id: "m42", connection: "mission", body: { mission: 42 } });
    expect(calls).toBe(2);
    expect(liveOrders).toBe(1);
    const { recordedTools } = journalForDeployment(db, 7, time, Date.now() + 1);
    expect(recordedTools.map((row) => JSON.parse(row.content).answer.status)).toEqual(["done", "failed"]);
    const batch = {
      ...makeBatch(file, { bars: [bar1h(time, 100), bar1h(time + H, 100)], events: [
        { kind: "connection", id: "m42", connection: "mission", body: { mission: 42 }, time, visible_at: time },
      ] }),
      surface: JSON.stringify(toolSurface), recordedTools,
    };
    const [report] = await replayBatch(batch);
    expect(report!.fills.map((fill) => fill.side)).toEqual(["buy"]);
    const [first, second] = recordedTools;
    const content = JSON.parse(second!.content);
    content.input.key = "mismatch";
    await expect(replayBatch({ ...batch, recordedTools: [first, { ...second, content: JSON.stringify(content) }] }))
      .rejects.toThrow('no compatible recorded answer for feed.read');
  } finally {
    await prog?.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("recorded scout rows reach the v2 composer in journal sequence at their visibility time", async () => {
  const { makeInProcessInstance } = await import("../../src/reflex/replay");
  const file = JSON.stringify({
    agentix: 2, name: "scout-sequence", directions: "test", explore: "once",
    uses: { scout: { thread: "scout" } },
    tree: { kind: "line", id: "line", children: [{ kind: "wait", id: "gate", if: "true" }] },
  });
  const visible = T0 + 10;
  const link = await makeInProcessInstance();
  const taken: { time?: number; body?: { tool: string } }[] = [];
  const innerTake = link.take;
  link.take = (input) => {
    const event = input as { connection?: string; time?: number; body?: { tool: string } };
    if (event.connection === "scout") taken.push(event);
    return innerTake(input);
  };
  await replayBatch({
    ...makeBatch(file, { events: [] }),
    scoutAnswered: {
      A: [
        { cause: "A", at: T0 + 2, visible_at: visible, seq: 1, tool: "read", input: {}, mission: 99 },
        { cause: "A", at: T0, visible_at: visible, seq: 3, tool: "set", input: {}, mission: 99 },
      ],
      B: [{ cause: "B", at: T0 + 1, visible_at: visible, seq: 2, tool: "fill", input: {}, mission: 99 }],
    },
  }, link);
  expect(taken.map((e) => [e.body?.tool, e.time])).toEqual([
    ["read", visible], ["fill", visible], ["set", visible],
  ]);
});
