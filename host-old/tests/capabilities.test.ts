// Build plan 1.5: capabilities, against docs/reference/threads/capabilities/overview.mdx. The valid threads, the
// refused threads and the updates are read from the page, so the page and the code can't drift.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asksForNothingNew, Manifest, parseStored } from "../src/threads/manifest";
import { spot } from "../src/modes/spot";
import { Instrument } from "../src/threads/market";

const PAGE = readFileSync(join(import.meta.dir, "spec-as-built/spec.mdx"), "utf8");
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

const SAYS_STATEMENT = { publishes: ["statement.{orb}"], subscribes: ["schedule.recheck"] };

describe("the page's refused threads", () => {
  // Each row on the page, as a manifest. A row with no manifest here, or the reverse, fails.
  const REFUSED: Record<string, object> = {
    '`hosts: ["api.example.com"]`': { hosts: ["api.example.com"] },
    '`hosts: ["https://api.example.com/v3"]`': { hosts: ["https://api.example.com/v3"] },
    '`hosts: ["ftp://api.example.com"]`': { hosts: ["ftp://api.example.com"] },
    '`reads: [{ name: "x", uri_template: "statement://orb", … }]`': { reads: [{ name: "x", uri_template: "statement://orb", description: "d" }] },
    '`reads: [{ name: "x", uri_template: "no scheme", … }]`': { reads: [{ name: "x", uri_template: "no scheme", description: "d" }] },
    "two `reads` with the same name": { reads: [{ name: "x", uri_template: "a://b", description: "d" }, { name: "x", uri_template: "a://c", description: "d" }] },
    "`statement` with no `statement.{orb}` in `publishes` and `schedule.recheck` in `subscribes`": { ...NET, ...ACCOUNT, capabilities: { simulated: true, statement: {} } },
    "`intervals` with no `market.<name>.*` in `publishes`, and `bar.*` and `wanted.<name>` in `subscribes`": { capabilities: { market_data: { intervals: ["1m"], history_days: 1 } } },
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
  test("data publishes under its own name, and a data thread can't sign", () => {
    no({ capabilities: { data: { topics: [{ name: "a", history_days: 0 }] } } });
    yes({ publishes: ["data.x.*"], capabilities: { data: { topics: [{ name: "a", history_days: 0 }] } } });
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
      [dex(), dex({ order_types: ["market", "stop"] }), false],
      [dex(), Manifest.parse({ ...base, ...EXT, capabilities: { instruments: { kinds: ["spot", "pool"] }, trade: TRADE } }), false],
    ],
    "A new mode, or `brackets` turning on": [
      [dex(), { ...dex(), capabilities: { ...dex().capabilities, trade: { ...dex().capabilities.trade, other: { order_types: ["market"] } } } }, false],
      [dex({ order_types: ["market", "stop"] }), dex({ order_types: ["market", "stop"], brackets: true }), false],
    ],
    "`simulated` changing either way": [
      [data({ simulated: true }), data({}), false],
      [data({}), data({ simulated: true }), false],
    ],
    "New market data, data topics, statement parts, `reads`": [
      [data({ market_data: { quotes: true } }), data({ market_data: { quotes: true, depth: true } }), true],
      [data({ market_data: { quotes: true } }), { ...data({ market_data: { quotes: true } }), reads: [{ name: "oi", uri_template: "oi://{+assets}", description: "Open interest." }] }, true],
    ],
    "Anything taken away": [[dex({ order_types: ["market", "stop"] }), dex(), true]],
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
  const lot = Instrument.parse({ assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "a", quote: "b", settle: "b", price_asset: "b", qty_asset: "a", contract_size: "1", contract_asset: "a", lot_step: "0.0001", min_qty: "0.001", tick_size: "0.5"});
  const of = (amount: string, decimals = 18) => ({ amount, asset: "a", decimals });
  // Fitting a trade to lots and ticks is its mode's, here spot's.
  const fitQty = (i: Instrument, qty: { amount: string; asset: string; decimals: number }) => spot.fit({ assets: ["x:ETH", "x:USDC"], side: "buy", qty, order_type: "market" }, i, null, "open").qty;
  const fitTrigger = (i: Instrument, trigger: string, side: "buy" | "sell") => spot.fit({ assets: ["x:ETH", "x:USDC"], side, qty: of("1"), order_type: "stop", trigger_price: trigger }, i, null, "stop").trigger_price;
  test("a size off the lot step rounds down, and never up", () => {
    expect(fitQty(lot, of("123456789000000000"))).toEqual(of("123400000000000000"));
    expect(fitQty(lot, of("1000000000000000"))).toEqual(of("1000000000000000"));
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
  const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
  const procs: ReturnType<typeof Bun.spawn>[] = [];
  afterEach(async () => {
    for (const p of procs.splice(0)) {
      p.kill("SIGTERM");
      await p.exited;
    }
  });

  async function world() {
    const dir = mkdtempSync(join(tmpdir(), "agentix-cap-"));
    const threads = mkdtempSync(join(tmpdir(), "agentix-capt-"));
    cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
    cpSync(join(import.meta.dir, "fixtures/fault-threads"), threads, { recursive: true });
    const write = (name: string, m: object) => {
      mkdirSync(join(threads, name, "logic"), { recursive: true });
      writeFileSync(join(threads, name, "logic/worker.js"), "export default { fetch() { return new Response('x'); } };");
      writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, version: "1.0.0", author: "t", hosts: [], account: "A test thread.", ...m }));
    };
    write("live-net", { network: { id: "paper", custody: "thread" }, ...SAYS_STATEMENT, permissions: ["secrets"], capabilities: { statement: {}, credentials: { kinds: ["api_key"] } } });
    write("live-signer", { requires: { network: "paper@^1" }, permissions: ["wallet"], capabilities: { sign: { chains: ["eip155:1"], standards: ["eip712"] } } });
    const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real" }, stdout: "pipe", stderr: "ignore" });
    procs.push(proc);
    let port = 0;
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      for (const l of tail.split("\n")) if (l.includes('"listening"')) port = JSON.parse(l).port;
      if (port && tail.includes('"state":"open"')) break;
    }
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const sector = (await call("POST", "/sectors", { command_id: "s-1-aaaa", name: "S", mode: "paper" })).body;
    const orb = (await call("POST", "/orbs", { command_id: "o-1-aaaa", sector_id: sector.id, name: "O", network: "fault-net", extensions: ["lots-dex"] })).body;
    for (let i = 0; i < 200 && (await call("GET", `/orbs/${orb.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
    let n = 0;
    // A trade is spot's JSON: what a test names goes into it, over a buy of ETH.
    const start = (spot: object) => call("POST", "/missions", { command_id: `m-${n++}-aaaaaa`, orb_id: orb.id, trade: { spot: { assets: ["x:ETH", "x:USDC"], side: "buy", ...spot } } });
    return { call, start, orb, sector };
  }
  const QTY = (amount: string) => ({ amount, asset: "paper:eth", decimals: 2 });

  test("the install view says what a thread does with your account, and what it can do", async () => {
    const { call } = await world();
    const listed = (await call("GET", "/threads")).body as any[];
    const dex = listed.find((t) => t.name === "lots-dex");
    expect(dex.account).toContain("long market orders");
    expect(Object.keys(dex.capabilities.trade)).toEqual(["spot"]);
  }, 30_000);

  test("a size off the lot step reaches the venue rounded down, and below the minimum it never reaches it", async () => {
    const { start, call } = await world();
    const below = await start({ qty: QTY("99") });
    expect(below.status).toBe(409);
    expect(below.body.error).toContain("below the minimum");
    const ok = await start({ qty: QTY("125") });
    expect(ok.status).toBe(201);
    const actions = (await call("GET", `/missions/${ok.body.id}`)).body.actions;
    expect(actions[0].trade.spot.qty.amount).toBe("100");
  }, 30_000);

  test("what the thread didn't declare is refused: a short, a stop, a kind, a pair it doesn't list", async () => {
    const { start, call, sector } = await world();
    const short = await start({ side: "sell", qty: QTY("100") });
    expect(short.status).toBe(409);
    expect(short.body.error).toContain("spot can't open with a sell");
    const kind = await start({ assets: ["x:FUT", "x:USDC"], qty: { amount: "100", asset: "paper:fut", decimals: 2 } });
    expect(kind.status).toBe(409);
    expect(kind.body.error).toContain("doesn't declare perp");
    const nope = await start({ assets: ["x:NOPE", "x:USDC"], qty: QTY("100") });
    expect(nope.status).toBe(409);
    expect(nope.body.error).toContain("has no x:NOPE / x:USDC");
    const held = await start({ qty: QTY("100") });
    const stop = await call("POST", `/missions/${held.body.id}/stop`, { trigger_price: "90" });
    expect(stop.status).toBe(409);
    expect(stop.body.error).toContain("doesn't declare stop");
  }, 30_000);

  test("a close is never measured against the declaration: it always goes", async () => {
    const { start, call } = await world();
    const held = await start({ qty: QTY("100") });
    const closed = await call("POST", `/missions/${held.body.id}/close`, {});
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
    yes({ rooms: { "data.x.rain.{city}": { ...BODY, max: 500, history: "rain_history" } }, tools: { rain_history: { input: {}, output: {}, pure: true } }, listens: ["clock.5m"], calls: ["indicators.sma"] });
    // Its capabilities imply its rooms, so it names no old subject.
    yes({ listens: ["clock.1m"], capabilities: { data: { topics: [{ name: "a", history_days: 0 }] } } });
  });

  test("the page's four refusals", () => {
    // proves: threads/manifest.2, threads/kit/overview.3, threads/kit/call.2
    no({ rooms: { "market.other.x": BODY } }, /only under its own name/);
    no({ rooms: { "data.x.y": { max: 500 } } }, /body/);
    no({ tools: { trade: { input: {}, output: {} } } }, /a capability owns/);
    no({ calls: ["binance.trade"] }, /only the door/);
    no({ calls: ["binance.cancel", "x.transfer"] }, /only the door/);
    no({ calls: ["sma"] }, /<thread>\.<tool>/);
  });
});
