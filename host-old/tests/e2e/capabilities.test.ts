// Build plan 1.5: capabilities, against docs/reference/threads/capabilities/overview.mdx. The valid threads, the
// refused threads and the updates are read from the page, so the page and the code can't drift.
import { afterAll, afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { startTestHost, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { writableThreadsDir } from "../fixtures/threads-bundle";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asksForNothingNew, Manifest, parseStored } from "../../src/threads/manifest";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { discoverReleases, listReleases } from "../../src/threads/releases";
import { spot } from "../../src/modes/spot";
import { Instrument } from "../../src/threads/market";
import { z } from "zod";
import { startTrade } from "../fixtures/start-trade";
import { SHAPES } from "@agentix/spec";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const PAGE = readFileSync(join(import.meta.dir, "../spec-as-built/spec.mdx"), "utf8");
const section = (title: string) => {
  const start = PAGE.indexOf(`### ${title}\n`);
  if (start < 0) throw new Error(`no section ${title}`);
  const end = PAGE.indexOf("\n##", start + 4);
  return PAGE.slice(start, end);
};
const firstCells = (title: string) =>
  section(title)
    .split("\n")
    .filter((l) => l.startsWith("|") && !l.startsWith("|---"))
    .slice(1)
    .map((l) => l.split("|")[1]!.trim());

const base = { name: "x", version: "1.0.0", author: "t", hosts: [], permissions: [] };
const made = (m: object) => Manifest.safeParse({ ...base, ...m });
const NET = { network: { id: "n", custody: "thread" } };
const ACCOUNT = { account: "Says what it does." };
const INSTR = { instruments: { kinds: ["spot"] } };
const TRADE = { spot: { order_types: ["market"] } };
const EXT = { requires: { network: "n@^1" }, ...ACCOUNT };

describe("the page's valid threads", () => {
  const block = section("Valid threads").split("```js\n")[1]!.split("```")[0]!;
  // The block is object literals one after another. Wrapped, they read as a list.
  const list = block.replace(/\/\/.*$/gm, "").trim().replace(/\}\s*\n\s*\{ name/g, "},\n{ name");
  const threads: { name: string }[] = new Function(`return [${list}]`)();

  test("there are five, and each one is accepted", () => {
    expect(threads.map((t) => t.name)).toEqual(["binance", "ethereum", "paper-net", "oracle", "cryptonews"]);
    for (const t of threads) {
      const r = made(t);
      expect([t.name, r.success ? "ok" : r.error.issues.map((i) => i.message)]).toEqual([t.name, "ok"]);
    }
  });
});

const SAYS_STATEMENT = { listens: [{ room: "clock.1s", last: 1 }] };

describe("the page's refused threads", () => {
  // Each row on the page, as a manifest. A row with no manifest here, or the reverse, fails.
  const REFUSED: Record<string, object> = {
    '`hosts: ["api.example.com"]`': { hosts: ["api.example.com"] },
    '`hosts: ["https://api.example.com/v3"]`': { hosts: ["https://api.example.com/v3"] },
    '`hosts: ["ftp://api.example.com"]`': { hosts: ["ftp://api.example.com"] },
    "`capabilities: { margin: { … } }`": { capabilities: { margin: {} } },
    '`trade: { spot: { order_types: ["market", "iceberg"] } }`': { ...EXT, capabilities: { ...INSTR, trade: { spot: { order_types: ["market", "iceberg"] } } } },
    '`trade: { spot: { order_types: ["limit"] } }`': { ...EXT, capabilities: { ...INSTR, trade: { spot: { order_types: ["limit"] } } } },
    "`trade: { swing: { … } }`": { ...EXT, capabilities: { ...INSTR, trade: { swing: { order_types: ["market"] } } } },
    '`trade: { "perp::isolated": { … } }`': { ...EXT, capabilities: { instruments: { kinds: ["perp"] }, trade: { "perp::isolated": { order_types: ["market"] } } } },
    '`trade: { spot: { sides: ["long", "short"], … } }`': { ...EXT, capabilities: { ...INSTR, trade: { spot: { order_types: ["market"], sides: ["long", "short"] } } } },
    "`trade` with no `instruments`": { ...EXT, capabilities: { trade: TRADE } },
    "`trade` on a thread with neither `network` nor `requires`": { ...ACCOUNT, capabilities: { ...INSTR, trade: TRADE } },
    "`network` with no `statement`, and not `simulated`": { ...NET, ...ACCOUNT, capabilities: {} },
    '`custody: "thread"` with `sign`': { ...NET, ...ACCOUNT, permissions: ["wallet"], capabilities: { simulated: false, statement: {}, sign: { chains: ["eip155:1"], standards: ["eip712"] } } },
    '`custody: "wallet"` with no `sign`': { network: { id: "n", custody: "wallet" }, ...ACCOUNT, capabilities: { statement: {} } },
    "`simulated: true` with `transfer`": { ...EXT, capabilities: { simulated: true, transfer: { assets: ["erc20:0xa"] } } },
    '`transfer: { assets: ["*"] }`': { ...EXT, capabilities: { transfer: { assets: ["*"] } } },
    "`credentials` with no `secrets` permission": { capabilities: { credentials: { kinds: ["api_key"] } } },
    "`trade` with no `account`": { requires: { network: "n@^1" }, capabilities: { ...INSTR, trade: TRADE } },
    '`intervals: ["1M"]`': { capabilities: { market_data: { intervals: ["1M"], history_days: 1 } } },
  };

  test("every row on the page is here, and each is refused", () => {
    expect(Object.keys(REFUSED).sort()).toEqual(firstCells("Refused threads").sort());
    for (const [row, m] of Object.entries(REFUSED)) expect([row, made(m).success]).toEqual([row, false]);
  });
});

describe("what must go together", () => {
  const no = (m: object) => expect(made(m).success).toBe(false);
  const yes = (m: object) => {
    const r = made(m);
    expect(r.success ? "ok" : r.error.issues.map((i) => i.message)).toBe("ok");
  };
  test("a data thread with nothing declared is fine: it can just add blocks", () => yes({}));
  test("a mode needs its kind declared", () => no({ ...EXT, capabilities: { instruments: { kinds: ["perp"] }, trade: TRADE } }));
  test("trade needs a mode", () => no({ ...EXT, capabilities: { ...INSTR, trade: {} } }));
  test("brackets need stop", () => no({ ...EXT, capabilities: { ...INSTR, trade: { spot: { order_types: ["market"], brackets: true } } } }));
  test("a release stored before modes still reads, as spot", () => {
    const m = parseStored({ ...base, ...EXT, capabilities: { ...INSTR, trade: { order_types: ["market"], sides: ["long"], brackets: false } } });
    expect(m.capabilities.trade).toEqual({ spot: { order_types: ["market"], brackets: false } });
  });
  test("a sized quote is a quote; a pool needs sizes; a pool alone has no book", () => {
    no({ capabilities: { market_data: { intervals: ["1m"], history_days: 1, sized_quotes: true } } });
    no({ capabilities: { market_data: { quotes: true }, instruments: { kinds: ["pool"] } } });
    no({ capabilities: { market_data: { quotes: true, sized_quotes: true, depth: true }, instruments: { kinds: ["pool"] } } });
    yes({ capabilities: { market_data: { quotes: true, sized_quotes: true, depth: true }, instruments: { kinds: ["pool", "spot"] } } });
  });
  test("marks and funding need something that has them", () => {
    no({ capabilities: { market_data: { quotes: true, marks: true }, ...INSTR } });
    no({ capabilities: { market_data: { quotes: true, funding: true }, instruments: { kinds: ["future"] } } });
    yes({ capabilities: { market_data: { quotes: true, marks: true, funding: true }, instruments: { kinds: ["perp"] } } });
  });
  test("market data must serve something, and bars say how far back", () => {
    no({ capabilities: { market_data: { depth: true } } });
    no({ capabilities: { market_data: { intervals: ["1m"] } } });
  });
  test("a testnet can sign; a simulated network may have no account; a live custodian needs a login; a statement belongs to a network", () => {
    yes({ network: { id: "n", custody: "wallet" }, ...ACCOUNT, ...SAYS_STATEMENT, permissions: ["wallet"], capabilities: { simulated: true, statement: {}, sign: { chains: ["eip155:1"], standards: ["eip712"] } } });
    yes({ ...NET, capabilities: { simulated: true } });
    no({ ...NET, capabilities: {} });
    no({ ...NET, ...ACCOUNT, capabilities: { statement: {} } });
    no({ ...EXT, capabilities: { simulated: true, statement: {} } });
  });
  test("a data thread can't sign", () => {
    yes({ capabilities: { data: { topics: [{ name: "a", history_days: 0, body: { type: "object", properties: { score: { type: "number" } } } }] } } });
    no({ ...ACCOUNT, permissions: ["wallet"], capabilities: { sign: { chains: ["eip155:1"], standards: ["eip712"] } } });
  });
  test("the words that left the manifest are refused, and so is an unknown permission", () => {
    for (const m of [{ implements: [] }, { tape: { simulated: true } }, { contributes: { actions: ["trade"] } }, { permissions: ["actions:trade"] }]) no(m);
  });
});

describe("what counts as asking for more", () => {
  const dex = (trade: object = {}, more: object = {}) => {
    const m = Manifest.parse({ ...base, ...EXT, capabilities: { ...INSTR, trade: { spot: { ...TRADE.spot, ...trade } }, ...more } });
    return m;
  };
  const data = (more: object) => Manifest.parse({ ...base, capabilities: more });
  const CASES: Record<string, [Manifest, Manifest, boolean][]> = {
    "A new `trade`, `transfer`, `sign` or `credentials`": [
      [Manifest.parse({ ...base, ...EXT }), dex(), false],
      [dex(), dex({}, { transfer: { assets: ["erc20:0xa"] } }), false],
      [dex(), Manifest.parse({ ...base, ...EXT, permissions: ["secrets"], capabilities: { ...INSTR, trade: TRADE, credentials: { kinds: ["api_key"] } } }), false],
    ],
    "A new order type, kind, transfer asset, chain, signing standard or credential kind": [
      [dex(), dex({ order_types: ["market", "stop_loss"] }), false],
      [dex(), Manifest.parse({ ...base, ...EXT, capabilities: { instruments: { kinds: ["spot", "pool"] }, trade: TRADE } }), false],
    ],
    "A new mode, or `brackets` turning on": [
      [dex(), { ...dex(), capabilities: { ...dex().capabilities, trade: { ...dex().capabilities.trade, other: { order_types: ["market"] } } } }, false],
      [dex({ order_types: ["market", "stop_loss"] }), dex({ order_types: ["market", "stop_loss"], brackets: true }), false],
    ],
    "`simulated` changing either way": [
      [data({ simulated: true }), data({}), false],
      [data({}), data({ simulated: true }), false],
    ],
    "New market data, data topics, statement parts, tools of its own": [
      [data({ market_data: { quotes: true } }), data({ market_data: { quotes: true, depth: true } }), true],
      [data({ market_data: { quotes: true } }), { ...data({ market_data: { quotes: true } }), tools: { oi: { input: { type: "object" }, output: { type: "object" }, pure: false } } }, true],
    ],
    "Anything taken away": [[dex({ order_types: ["market", "stop_loss"] }), dex(), true]],
  };
  test("every row on the page is here, and answers as the page says", () => {
    expect(Object.keys(CASES).sort()).toEqual(firstCells("What counts as asking for more").sort());
    for (const [row, cases] of Object.entries(CASES)) {
      for (const [before, after, free] of cases) expect([row, asksForNothingNew(after, before)]).toEqual([row, free]);
    }
  });
});

describe("releases stored before this step", () => {
});

describe("sizes and prices", () => {
  const lot = Instrument.parse({ assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "a", quote: "b", quote_decimals: 6, settle: "b", price_asset: "b", qty_asset: "a", qty_decimals: 18, contract_size: "1", contract_asset: "a", lot_step: "0.0001", min_qty: "0.001", tick_size: "0.5"});
  const of = (amount: string, decimals = 18) => ({ amount, asset: "a", decimals });
  // Fitting a trade to lots and ticks is its mode's, here spot's.
  const fitQty = (i: Instrument, qty: { amount: string; asset: string; decimals: number }) => spot.fit({ assets: ["x:ETH", "x:USDC"], side: "buy", qty, type: "market" }, i, null, "open").qty;
  const fitTrigger = (i: Instrument, trigger: string, side: "buy" | "sell") => spot.fit({ assets: ["x:ETH", "x:USDC"], side, qty: of("1"), type: "stop_loss", trigger_price: trigger }, i, null, "stop").trigger_price;
  test("a size the asker wrote off the lot step is refused, naming the lot step; a size the door worked out still floors", () => {
    expect(() => fitQty(lot, of("123456789000000000"))).toThrow("isn't a whole number of lot steps of 0.0001");
    expect(fitQty(lot, of("1000000000000000"))).toEqual(of("1000000000000000"));
    expect(spot.fit({ assets: ["x:ETH", "x:USDC"], side: "buy", qty: of("123456789000000000"), type: "market" }, lot, null, "close").qty).toEqual(of("123400000000000000"));
  });
  test("below the minimum is refused, even if rounding is what took it there", () => {
    expect(() => fitQty(lot, of("999999999999999"))).toThrow("below the minimum");
  });
  test("a size in the wrong asset is refused", () => {
    expect(() => fitQty(lot, { amount: "1", asset: "z", decimals: 0 })).toThrow("counts in a");
  });
  test("few decimals: a step finer than the smallest unit leaves it alone", () => {
    const fine = Instrument.parse({ ...lot, lot_step: "0.000001", min_qty: "0.000001" });
    expect(fitQty(fine, of("7", 0))).toEqual(of("7", 0));
  });
  test("a stop goes on the tick, on the side that triggers sooner", () => {
    expect(fitTrigger(lot, "100.2", "sell")).toBe("100.5");
    expect(fitTrigger(lot, "100.2", "buy")).toBe("100");
    expect(fitTrigger(lot, "100.5", "sell")).toBe("100.5");
  });
  test("a trigger that isn't a price is refused", () => {
    expect(() => fitTrigger(lot, "1e3", "sell")).toThrow("isn't a price");
  });
});

describe("through the door, with real workerd", () => {
  let shared: TestHost | null = null;
  afterAll(async () => { await shared?.stop(); }, 30_000);

  async function world() {
    if (!shared) {
      const threads = writableThreadsDir(["shipped", "fault-threads"]);
      const write = (name: string, m: object) => {
        mkdirSync(join(threads, name, "logic"), { recursive: true });
        writeFileSync(join(threads, name, "logic/worker.js"), "export default { fetch() { return new Response(\"x\"); } };");
        writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, version: "1.0.0", author: "t", hosts: [], account: "A test thread.", ...m }));
      };
      write("live-net", { network: { id: "paper", custody: "thread" }, ...SAYS_STATEMENT, permissions: ["secrets"], capabilities: { statement: {}, credentials: { kinds: ["api_key"] } } });
      // lots-dex as it ships here trades market orders only (deployments.test refuses a lane on it for that). An
      // entry can only deploy with a stop that rests (composer/overview.12), so this copy also rests a stop_loss.
      cpSync(join(threads, "lots-dex"), join(threads, "lots-stops-dex"), { recursive: true });
      const stops = JSON.parse(readFileSync(join(threads, "lots-stops-dex/agx.json"), "utf8"));
      writeFileSync(join(threads, "lots-stops-dex/agx.json"), JSON.stringify({ ...stops, name: "lots-stops-dex", capabilities: { ...stops.capabilities, trade: { spot: { order_types: ["market", "stop_loss"] } } } }));
      const worker = join(threads, "lots-stops-dex/logic/worker.js");
      writeFileSync(worker, readFileSync(worker, "utf8")
        .replace("seen.push(a);", 'seen.push(a);\n      if (a.spot.type === "stop_loss") { resting.add(a.action_id); return { action_id: a.action_id, state: "resting", filled: { ...a.spot.qty, amount: "0" }, at: Date.now(), simulated: true }; }')
        .replace("const seen = [];", "const seen = [];\nconst resting = new Set();\nconst cancelled = new Set();")
        // Only a stop it rests can be cancelled; any other target stays not_found (tools/cancel rule 2).
        .replace('cancel: (a) => ({', "cancel: (a) => (resting.has(a.target) && cancelled.add(a.target), {")
        .replace('status: ({ action_id }) => ({ action_id, state: "not_found" }),', 'status: ({ action_id }) => (cancelled.has(action_id) ? { action_id, state: "cancelled", at: Date.now(), simulated: true } : resting.has(action_id) ? { action_id, state: "resting", at: Date.now(), simulated: true } : { action_id, state: "not_found" }),'));
      write("live-signer", { requires: { network: "paper@^1" }, permissions: ["wallet"], capabilities: { sign: { chains: ["eip155:1"], standards: ["eip712"] } } });
      shared = await startTestHost({ threadsDir: threads });
    }
    const { sector, orb } = await shared.freshSector({ name: "S", mode: "paper", network: "fault-net", extensions: ["lots-stops-dex"] });
    const call = shared.call;
    const start = (spot: { assets?: readonly string[]; side?: string; qty?: { amount: string; asset: string; decimals: number } }) =>
      startTrade({ call }, orb, { spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 2 }, ...spot } });
    // A trade opens through its one-trade deployment: what the lane can't do is refused at deploy (400, concepts/
    // strategies.mdx, every connection is met), and what the door refuses at the ask is in the mission's journal,
    // the mission still exploring (composer/missions.1 and .9; door rule 4 for a size off the lot or below the minimum).
    const refusedOf = async (id: number) => ((await call("GET", `/sectors/${sector.id}/journal`)).body as any[]).filter((e) => e.type === "refused" && e.mission_id === id).map((e) => String(e.content?.reason ?? ""));
    const refusedAtAsk = async (r: { status: number; body: any }, says: string) => {
      expect(r.status).toBe(201);
      expect(r.body.state).toBe("exploring");
      expect((await refusedOf(r.body.id)).some((reason) => reason.includes(says))).toBe(true);
    };
    return { call, start, orb, sector, refusedAtAsk };
  }
  const QTY = (amount: string) => ({ amount, asset: "paper:eth", decimals: 2 });

  test("the install view says what a thread does with your account, and what it can do", async () => {
    const { call } = await world();
    const listed = (await call("GET", "/threads")).body as any[];
    const dex = listed.find((t) => t.name === "lots-dex");
    expect(dex.account).toContain("long market orders");
    expect(Object.keys(dex.capabilities.trade)).toEqual(["spot"]);
  }, 30_000);

  test("a size the asker wrote off the lot step is refused before it reaches the venue; below the minimum it never reaches it", async () => {
    const { start, refusedAtAsk } = await world();
    await refusedAtAsk(await start({ qty: QTY("99") }), "below the minimum");
    await refusedAtAsk(await start({ qty: QTY("125") }), "isn't a whole number of lot steps of 0.5");
  }, 30_000);

  test("what the thread didn't declare is refused: a short, a stop, a kind, a pair it doesn't list", async () => {
    const { start, call, sector, refusedAtAsk } = await world();
    const short = await start({ side: "sell", qty: QTY("100") });
    expect(short.status).toBe(400); // spot rule 4: a sell can't open, refused at deploy
    expect(short.body.error).toContain("spot can't open with a sell");
    await refusedAtAsk(await start({ assets: ["x:FUT", "x:USDC"], qty: { amount: "100", asset: "paper:fut", decimals: 2 } }), "doesn't declare perp");
    await refusedAtAsk(await start({ assets: ["x:NOPE", "x:USDC"], qty: QTY("100") }), "has no x:NOPE / x:USDC");
    // A stop on the plain lots-dex, which declares market orders only: its lane is refused at deploy (order rule 1).
    const market = await shared!.freshSector({ name: "M", mode: "paper", network: "fault-net", extensions: ["lots-dex"] });
    const stop = await startTrade({ call }, market.orb, { spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty: QTY("100") } });
    expect(stop.status).toBe(400);
    expect(stop.body.error).toContain("lots-dex doesn't declare stop_loss");
  }, 30_000);

  test("a close is never measured against the declaration: it always goes", async () => {
    const { start, call } = await world();
    const held = await start({ qty: QTY("100") });
    const closed = await call("POST", `/missions/${held.body.id}/close`, { part: 1 });
    expect(closed.status).toBe(200);
  }, 30_000);

  test("at attach: a paper extension can't go on a live network, and a signer needs a wallet", async () => {
    const { call } = await world();
    const live = (await call("POST", "/sectors", { command_id: "s-2-aaaa", name: "L", mode: "live" })).body;
    const orb = (body: object) => call("POST", "/orbs", { command_id: `o-${Math.random()}-a`, sector_id: live.id, name: "L", network: "live-net", ...body });
    const paper = await orb({ extensions: ["lots-dex"] });
    expect(paper.status).toBe(400);
    expect(paper.body.error).toContain("simulated");
    const signer = await orb({ extensions: ["live-signer"] });
    expect(signer.status).toBe(400);
    expect(signer.body.error).toContain("no wallet");
  }, 30_000);
});

describe("rooms, tools, listens and calls (build plan 6.2b)", () => {
  const no = (m: object, why: RegExp) => {
    const r = made(m);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")).toMatch(why);
  };
  const yes = (m: object) => {
    const r = made(m);
    expect(r.success ? "ok" : r.error.issues.map((i) => i.message)).toBe("ok");
  };
  const BODY = { body: { type: "object" } };

  test("a thread written against the kit declares its rooms, tools, listens and calls", () => {
    yes({ rooms: { "data.x.rain.{city}": { ...BODY, history: "rain_history" } }, tools: { rain_history: { input: { type: "object" }, output: { type: "array" }, pure: true } }, listens: [{ room: "clock.5m", last: 1 }], calls: ["indicators.sma"] });
    // Its capabilities imply its rooms, so it names no old subject.
    yes({ listens: [{ room: "clock.1m", last: 1 }], capabilities: { data: { topics: [{ name: "a", history_days: 0, body: { type: "object", properties: { score: { type: "number" } } } }] } } });
  });

  test("the page's four refusals", () => {
    // proves: threads/manifest.2, threads/kit/overview.3, threads/kit/call.2
    no({ rooms: { "market.other.x": BODY } }, /only under its own name/);
    no({ rooms: { "data.x.y": { history: "y_history" } } }, /body/);
    no({ rooms: { "data.x.y": { ...BODY, max: 500 } } }, /max/);
    no({ tools: { trade: { input: {}, output: {} } } }, /a capability owns/);
    no({ calls: ["binance.trade"] }, /only the door/);
    no({ calls: ["binance.cancel", "x.transfer"] }, /only the door/);
    no({ calls: ["sma"] }, /<thread>\.<tool>/);
  });
});

describe("a room's shape is fixed once released (build plan 6.3b)", () => {
  const BAR = { type: "object", properties: { close: { type: "number" } }, required: ["close"] };
  const ROOM = "market.feed.{assets}.bar.{interval}";
  const world = () => {
    const root = mkdtempSync(join(tmpdir(), "agx-shape-"));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const log: { event: string; detail?: Record<string, unknown> }[] = [];
    // Each release is the threads folder holding it, as an update ships it.
    const ship = (version: string, rooms: Record<string, object>, topics?: object[], caps?: object) => {
      const dir = join(root, `threads-${version}`, "feed");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "agx.json"), JSON.stringify({ name: "feed", version, author: "t", hosts: [], permissions: [], rooms, ...(topics || caps ? { capabilities: { ...(topics ? { data: { topics } } : {}), ...caps } } : {}) }));
      discoverReleases(db, join(root, `threads-${version}`), join(root, "data"), (event, detail) => void log.push({ event, detail }));
      return log.at(-1)!;
    };
    return { db, ship, done: () => rmSync(root, { recursive: true, force: true }) };
  };

  test("an update changing the bar room's body is refused at install, naming it; under a new name it is accepted; the same again is accepted", () => {
    // proves: threads/rooms/overview.12
    const w = world();
    expect(w.ship("1.0.0", { [ROOM]: { body: BAR } }).event).toBe("thread-installed");
    const changed = w.ship("1.1.0", { [ROOM]: { body: { ...BAR, properties: { close: { type: "string" } } } } });
    expect(changed.event).toBe("thread-refused");
    expect(String(changed.detail?.reason)).toContain(`changes ${ROOM}`);
    expect(String(changed.detail?.reason)).toContain(`${ROOM}.v2`);
    // The new shape under a new name, beside the old room kept as it was.
    expect(w.ship("1.2.0", { [ROOM]: { body: BAR }, [`${ROOM}.v2`]: { body: { ...BAR, properties: { close: { type: "string" } } } } }).event).toBe("thread-installed");
    // The same room, the same body, again.
    expect(w.ship("1.3.0", { [ROOM]: { body: BAR } }).event).toBe("thread-installed");
    expect(listReleases(w.db).filter((r) => r.state === "installed").map((r) => r.version)).toEqual(["1.3.0"]);
    w.done();
  });

  test("a topic's body is a room's body: changing it is refused", () => {
    // proves: threads/rooms/overview.12
    const w = world();
    const topic = (body: object) => [{ name: "news-eth", history_days: 0, body }];
    expect(w.ship("1.0.0", {}, topic({ type: "object", properties: { score: { type: "number" } } })).event).toBe("thread-installed");
    const changed = w.ship("1.1.0", {}, topic({ type: "object", properties: { score: { type: "string" } } }));
    expect(String(changed.detail?.reason)).toContain("changes data.feed.news-eth");
    w.done();
  });

  test("a thread with an untyped data topic isn't installed", () => {
    // proves: threads/rooms/overview.13, threads/capabilities/data.3
    const r = made({ capabilities: { data: { topics: [{ name: "news-eth", history_days: 0 }] } } });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.path.join(".")).join(" ")).toContain("capabilities.data.topics.0.body");
    const w = world();
    expect(w.ship("1.0.0", {}, [{ name: "news-eth", history_days: 0 }]).event).toBe("thread-refused");
    w.done();
  });

  test("an empty schema takes anything, so a new release can't declare one for a topic or a room", () => {
    // proves: threads/rooms/overview.13
    const r = made({ capabilities: { data: { topics: [{ name: "news-eth", history_days: 0, body: {} }] } } });
    expect(r.success ? "ok" : r.error.issues.map((i) => i.message).join("; ")).toContain("data.x.news-eth: an empty schema takes anything: declare the item's shape (rooms rule 13)");
    const room = made({ rooms: { "data.x.rain": { body: {} } } });
    expect(room.success ? "ok" : room.error.issues.map((i) => i.message).join("; ")).toContain("an empty schema takes anything");
    const w = world();
    const refused = w.ship("1.0.0", {}, [{ name: "news-eth", history_days: 0, body: {} }]);
    expect(refused.event).toBe("thread-refused");
    expect(String(refused.detail?.reason)).toContain("an empty schema takes anything");
    w.done();
  });

  test("a renamed hole is the same room: changing its body is refused (the master's review 1, finding 9)", () => {
    // proves: threads/rooms/overview.12
    const w = world();
    expect(w.ship("1.0.0", { [ROOM]: { body: BAR } }).event).toBe("thread-installed");
    const renamed = w.ship("1.1.0", { "market.feed.{asset}.bar.{interval}": { body: { ...BAR, properties: { close: { type: "string" } } } } });
    expect(renamed.event).toBe("thread-refused");
    expect(String(renamed.detail?.reason)).toContain(`market.feed.{asset}.bar.{interval} and ${ROOM}`);
    // The same shape under a renamed hole is the same room, kept as it was.
    expect(w.ship("1.2.0", { "market.feed.{asset}.bar.{interval}": { body: BAR } }).event).toBe("thread-installed");
    w.done();
  });

  test("a pattern overlapping another with a different body is refused, in one release or against a stored one (finding 10)", () => {
    // proves: threads/rooms/overview.12
    const w = world();
    const TEXT = { ...BAR, properties: { close: { type: "string" } } };
    const both = w.ship("1.0.0", { [ROOM]: { body: BAR }, "market.feed.sol.bar.1h": { body: TEXT } });
    expect(both.event).toBe("thread-refused");
    expect(String(both.detail?.reason)).toContain(`${ROOM} and market.feed.sol.bar.1h`);
    expect(w.ship("1.1.0", { [ROOM]: { body: BAR } }).event).toBe("thread-installed");
    const later = w.ship("1.2.0", { "market.feed.sol.bar.1h": { body: TEXT } });
    expect(later.event).toBe("thread-refused");
    expect(String(later.detail?.reason)).toContain(`market.feed.sol.bar.1h and ${ROOM}`);
    // Overlapping with the same body is one room declared twice, and passes.
    expect(w.ship("1.3.0", { [ROOM]: { body: BAR }, "market.feed.sol.bar.1h": { body: BAR } }).event).toBe("thread-installed");
    w.done();
  });

  test("a room its capabilities imply keeps the spec's body: an own pattern overlapping it with another body is refused (the master's review 2)", () => {
    // proves: threads/rooms/overview.12
    const md = { market_data: { intervals: ["1h"], history_days: 1 } };
    const TEXT = { ...BAR, properties: { close: { type: "string" } } };
    for (const pattern of ["market.feed.{a}.bar.{i}", "market.feed.sol.bar.1h"]) {
      const w = world();
      const r = w.ship("1.0.0", { [pattern]: { body: TEXT } }, undefined, md);
      expect(r.event).toBe("thread-refused");
      expect(String(r.detail?.reason)).toContain("market.feed.{assets}.bar.{interval}");
      w.done();
    }
    // The spec's own bar body under an own pattern is the same room, and passes.
    const w = world();
    const bar = z.toJSONSchema(SHAPES["room.bar"]!, { target: "draft-2020-12" });
    expect(w.ship("1.0.0", { "market.feed.sol.bar.1h": { body: bar } }, undefined, md).event).not.toBe("thread-refused");
    w.done();
  });

  test("a tool's empty input or output schema takes anything, so it isn't installed (finding 11)", () => {
    // proves: threads/rooms/overview.13
    const r = made({ tools: { score: { input: {}, output: {} } } });
    const said = r.success ? "ok" : r.error.issues.map((i) => i.message).join("; ");
    expect(said).toContain("score: an empty input schema takes anything");
    expect(said).toContain("score: an empty output schema takes anything");
  });

  test("a release stored before this step with an untyped topic still reads, and its first schema is free", () => {
    const stored = parseStored({ ...base, capabilities: { data: { topics: [{ name: "news-eth", history_days: 0 }] } } });
    expect(stored.capabilities.data?.topics[0]?.body).toEqual({});
  });
});

