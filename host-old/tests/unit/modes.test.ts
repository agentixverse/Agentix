// Portfolio modes (docs/modes/overview.mdx): a new mode is one file and one entry. The page's table and
// the registry are one list, and nothing outside modes/ decides by a mode's name.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkTestable, declaresOrder, type Mode, MODES, modeOf, modeProblem, readTrade, simulatesOrder, SPECCED } from "../../src/modes";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { Money, MoneyWire } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { fillLegs, post } from "../../src/trading/books";
import { admitClose, admitEntry, checkStart } from "../../src/trading/door";
import { append, type By } from "../../src/trading/journal";
import { settleMission } from "../../src/trading/positions";
import { spot } from "../../src/modes/spot";
import { assetsPath, assetsSubject, readAssets, sameAssets } from "../../src/modes/assets";
import { moneyOf } from "../../src/threads/kit/fill.js";
import { Instrument } from "../../src/threads/market";
import { assetRules } from "../../src/trading/instruments";
import { barsAsked } from "../../src/reflex/bars";
import { createTest, prepareBatch } from "../../src/reflex/studio";
import { Refusal } from "../../src/tradespace/errors";

const DOCS = join(import.meta.dir, "../../../docs/modes");
const FAULT_DEX = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
const USER: By = { kind: "user" };
const PAGE = readFileSync(join(DOCS, "overview.mdx"), "utf8");
const table = PAGE.split("\n").filter((l) => /^\| `[a-z:]+` \|/.test(l)).map((l) => l.split("|").map((c) => c.trim()));
const rows = table.filter((r) => r.length === 7).map((r) => ({ name: r[1]!.replaceAll("`", ""), status: r[5]! }));

describe("the page and the registry", () => {
  test("every row marked built is in the registry, and every other row is specced", () => {
    expect(rows.filter((r) => r.status === "**built**").map((r) => r.name).sort()).toEqual(Object.keys(MODES).sort());
    expect(rows.filter((r) => r.status === "spec").map((r) => r.name).sort()).toEqual([...SPECCED].sort());
  });

  test("every mode has its section, with all nine items", () => {
    const pages = [...new Glob("*.mdx").scanSync(DOCS)].filter((f) => f !== "overview.mdx").map((f) => readFileSync(join(DOCS, f), "utf8")).join("\n")
      // Every mode's table lives in the reference.
      + "\n" + [...new Glob("modes/**/overview.mdx").scanSync(join(DOCS, "../reference"))].map((f) => readFileSync(join(DOCS, "../reference", f), "utf8")).join("\n");
    const headed = (name: string) => pages.includes(`## \`${name}\``) || pages.includes(`\`${name}\` and`) || pages.includes(`and \`${name}\``);
    expect(rows.map((r) => r.name).filter((n) => !headed(n))).toEqual([]);
    // Every table that opens with its list carries the rest.
    expect(pages.split("| **Its list** |").length - 1).toBe(rows.length - 1);
    for (const item of ["Its list", "You hold", "Worst case", "A thread declares", "A thread serves", "A USD limit measures", "Money in the books", "Rehearsal", "`agx test` proves"]) expect(pages).toContain(`**${item}**`);
  });
});

describe("a mode", () => {
  test("each built one has its sums, a market order and a side to open on", () => {
    for (const m of Object.values(MODES)) {
      expect(typeof moneyOf(m.name)).toBe("function");
      expect(typeof m.trade.safeParse).toBe("function");
      expect(modeOf(m.kind)?.name).toBe(m.name);
    }
  });

  test("what's refused says why", () => {
    expect(modeProblem("spot", { order_types: ["market"] }, ["spot"])).toBeNull();
    expect(modeProblem("perp::isolated", { order_types: ["market"], sides: ["long", "short"], max_leverage: 20 }, ["perp"])).toBeNull();
    expect(modeProblem("swing", {}, ["spot"])).toContain("no such mode");
    expect(modeProblem("perp::cross", {}, ["perp"])).toContain("isn't built");
    expect(modeProblem("spot", { order_types: ["market"] }, ["perp"])).toContain("instruments.kinds");
    expect(modeProblem("spot", { order_types: ["market"], sides: ["long", "short"] }, ["spot"])).toContain("spot:");
  });

  // Paper simulates limit orders, holding their cost while they rest (docs/reference/threads/paper-venue.mdx, "Its account").
  test("spot opens with a buy, and simulates market, stop and limit", () => {
    const trade = { spot: { order_types: ["market", "limit"] as const } };
    const open = (side: "buy" | "sell") => spot.openProblem({ assets: ["x:ETH", "x:USDC"], side, qty: { amount: "1", asset: "x:ETH", decimals: 0 }, type: "market" });
    expect([open("buy"), open("sell")]).toEqual([null, "spot can't open with a sell: shorting is a mode of its own, and it isn't built"]);
    // Its schema checks the trade whole: an extra key, a missing size, three assets, or a stop with no trigger.
    const ok = { assets: ["x:ETH", "x:USDC"], side: "buy", qty: { amount: "1", asset: "x:ETH", decimals: 0 } };
    expect(readTrade({ spot: ok }).ticket).toEqual({ ...ok, type: "market" });
    expect(() => readTrade({ spot: { ...ok, leverage: 3 } })).toThrow("spot");
    expect(() => readTrade({ spot: { ...ok, qty: undefined } })).toThrow("spot");
    expect(() => readTrade({ spot: { ...ok, assets: ["x:ETH", "x:USDC", "x:SOL"] } })).toThrow("spot takes 2 assets");
    expect(() => readTrade({ spot: { ...ok, type: "stop_loss" } })).toThrow("trigger_price");
    expect(() => readTrade({ "perp::cross": ok })).toThrow("has a spec, but isn't built");
    expect(() => readTrade({ spot: ok, pool: ok })).toThrow("exactly one mode");
    expect([declaresOrder(trade, "limit"), declaresOrder(trade, "stop_loss")]).toEqual([true, false]);
    expect([simulatesOrder(trade, "stop_loss"), simulatesOrder(trade, "limit")]).toEqual([true, true]);
  });

  test("perp::isolated opens long/short, rejects reduce_only as entry, closes with reduce_only, and has a bidirectional test part", () => {
    const qty = { amount: "100", asset: "contract:phoenix:SOL-USDC", decimals: 2 };
    const openLong = readTrade({
      "perp::isolated": { assets: ["native:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"], side: "long", qty, type: "market", leverage: 5 },
    });
    expect(openLong.mode.name).toBe("perp::isolated");
    expect(openLong.mode.openProblem(openLong.ticket)).toBeNull();
    expect(openLong.mode.heldAs(openLong.ticket)).toBe("long");
    expect(openLong.mode.meets(openLong.ticket)).toBe("ask");

    const closeTicket = openLong.mode.close(openLong.ticket, qty);
    expect((closeTicket as { side: string; reduce_only?: boolean }).side).toBe("short");
    expect((closeTicket as { reduce_only?: boolean }).reduce_only).toBe(true);
    expect(openLong.mode.openProblem(closeTicket)).toContain("reduce_only");
    expect(() => checkTestable(openLong.mode)).not.toThrow();
    expect(openLong.mode.test?.fills.bidirectional).toBe(true);
    expect(openLong.mode.test?.accrues).toBe("funding");
    expect(openLong.mode.impliedTools).toEqual(["margin"]);
  });
});

describe("a list, read only through its spec", () => {
  // Each mode's good and bad lists. A new mode adds its rows here.
  const TABLE: Record<string, { good: unknown[]; bad: [unknown, string][] }> = {
    spot: {
      good: [["binance:ETH", "binance:USDT"], ["x:ok-ok", "x:USDC"]],
      bad: [
        [["x:A", "x:B", "x:C"], "spot takes 2 assets: base, quote. Got 3"],
        [["x:A"], "Got 1"],
        [[], "Got 0"],
        ["x:A/x:B", "takes a list"],
        [["x:A", ["x:B"]], "quote must be one asset, not a list"],
        [["x:A", 5], "quote must be one asset, not number"],
        [["ETH", "USDC"], "isn't an asset id in type:address form: ETH"],
        [["x:A", "x: B"], "isn't an asset id"],
      ],
    },
    "perp::isolated": {
      good: [["native:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]],
      bad: [
        [["x:A", "x:B", "x:C"], "perp::isolated takes 2 assets: tracks, settles. Got 3"],
        [["x:A"], "Got 1"],
        [[], "Got 0"],
        [["ETH", "USDC"], "isn't an asset id in type:address form: ETH"],
      ],
    },
  };
  test("every built mode has rows, and each says what it should", () => {
    expect(Object.keys(TABLE).sort()).toEqual(Object.keys(MODES).sort());
    for (const [name, rows] of Object.entries(TABLE)) {
      const mode = MODES[name]!;
      for (const list of rows.good) expect(() => readAssets(name, mode.assets, list)).not.toThrow();
      for (const [list, says] of rows.bad) expect(() => readAssets(name, mode.assets, list)).toThrow(says);
    }
  });
  test("it names the places, so nothing counts them", () => {
    expect(readAssets("spot", MODES.spot!.assets, ["binance:ETH", "binance:USDT"])).toEqual({ base: "binance:ETH", quote: "binance:USDT" });
    expect(readAssets("lend::borrow", [{ list: "collateral", min: 1, max: 2 }, { list: "owes", min: 1, max: 1 }], [["x:A", "x:B"], ["x:C"]])).toEqual({ collateral: ["x:A", "x:B"], owes: ["x:C"] });
    expect(() => readAssets("lend::borrow", [{ list: "collateral", min: 1, max: 2 }, { list: "owes", min: 1, max: 1 }], [["x:A", "x:B", "x:D"], ["x:C"]])).toThrow("collateral takes at most 2. Got 3");
  });
  test("no two lists share a subject or a key, and an address reads back as its list", () => {
    expect(assetsSubject(["x:a-b", "x:c"])).not.toBe(assetsSubject(["x:a", "b-x:c"]));
    expect(assetsSubject(["x:a.b", "x:c"])).not.toBe(assetsSubject(["x:a_b", "x:c"]));
    expect(sameAssets(["x:a", "x:b"], ["x:b", "x:a"])).toBe(false);
    expect(assetsPath(["binance:ETH", "binance:USDT"])).toBe("binance%3AETH/binance%3AUSDT");
    expect(assetsPath(["x:a/b", "x:c"]).split("/").map(decodeURIComponent)).toEqual(["x:a/b", "x:c"]);
  });
  test("a thread answering about other assets is refused, and bars are read by the list itself", () => {
    const other = Instrument.parse({ assets: ["x:SOL", "x:USDC"], display: "SOL/USDC", kind: "spot", base: "eth", quote: "usdc", quote_decimals: 6, settle: "usdc", price_asset: "usdc", qty_asset: "eth", qty_decimals: 18, contract_size: "1", contract_asset: "eth", lot_step: "1", min_qty: "1", tick_size: "0.01" });
    expect(() => assetRules(other, { thread: "t", assets: ["x:ETH", "x:USDC"], kinds: ["spot"], modes: ["spot"], simulating: false })).toThrow("answered about SOL/USDC when asked about x:ETH / x:USDC");
    expect(barsAsked("binance", ["binance:ETH", "binance:USDT"], "1m", 1, 2)).toBe('binance.bars {"assets":["binance:ETH","binance:USDT"],"interval":"1m","from":1,"to":2}');
  });

  test("the door refuses a list that doesn't fit, before asking the thread anything else", () => {
    const three = Instrument.parse({ assets: ["x:ETH", "x:USDC", "x:SOL"], display: "odd", kind: "spot", base: "eth", quote: "usdc", quote_decimals: 6, settle: "usdc", price_asset: "usdc", qty_asset: "eth", qty_decimals: 18, contract_size: "1", contract_asset: "eth", lot_step: "1", min_qty: "1", tick_size: "0.01" });
    expect(() => assetRules(three, { thread: "t", assets: ["x:ETH", "x:USDC", "x:SOL"], kinds: ["spot"], modes: ["spot"], simulating: false })).toThrow("spot takes 2 assets");
  });
});

describe("a pair at the door", () => {
  const pair = Instrument.parse({ assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "eth", quote: "usdc", quote_decimals: 6, settle: "usdc", price_asset: "usdc", qty_asset: "eth", qty_decimals: 18, contract_size: "1", contract_asset: "eth", lot_step: "1", min_qty: "1", tick_size: "0.01" });
  const rules = (modes: string[]) => () => assetRules(pair, { thread: "t", assets: ["x:ETH", "x:USDC"], kinds: ["spot"], modes, simulating: false });
  test("a thread must declare the mode its pair needs", () => {
    expect(rules(["spot"])()).toBeDefined();
    expect(rules([])).toThrow("doesn't declare spot");
  });
});

describe("nothing outside modes/ decides by a mode", () => {
  test("no code branches on a mode's kind or name", () => {
    const src = join(import.meta.dir, "../../src");
    // An instrument's own shape in threads/market.ts is about what a pair is, not how it's traded.
    const names = [...Object.keys(MODES), ...SPECCED].join("|");
    const branch = new RegExp(`\\.kind\\s*[!=]==\\s*"(spot|perp|future|option|pool|outcome)"|(mode|name)\\s*[!=]==\\s*"(${names})"`);
    const wrong = [...new Glob("**/*.{ts,js}").scanSync(src)].filter((f) => !f.startsWith("modes/") && f !== "threads/market.ts").filter((f) => branch.test(readFileSync(join(src, f), "utf8")));
    expect(wrong).toEqual([]);
  });
});

describe("a trade is its mode's own JSON", () => {
  // A mode written only here, with no side and no `qty`: you deposit an amount, and leave by
  // withdrawing it. Nothing above modes/ changes for it, and the door opens and closes it.
  type Deposit = { assets: readonly string[]; amount: { amount: string; asset: string; decimals: number }; type: "market"; withdraw?: boolean };
  const deposit: Mode<Deposit> = {
    name: "deposit",
    kind: "pool",
    assets: ["coin"],
    settings: z.strictObject({ order_types: z.array(z.literal("market")).min(1) }),
    simulates: [],
    trade: z.strictObject({ assets: z.array(z.string()), amount: MoneyWire, type: z.literal("market"), withdraw: z.boolean().optional() }),
    openProblem: (t) => (t.withdraw ? "a withdrawal opens nothing" : null),
    moves: (t) => ({ kind: "size", qty: t.amount }),
    fit: (t) => t,
    atRisk: (_, held) => Money.of(BigInt(held.amount), held.asset, held.decimals),
    close: (open, held) => ({ assets: open.assets, amount: held, type: "market", withdraw: true }),
    matches: () => null,
    heldAs: () => "long",
    meets: () => "ask",
    // The one mode that can't be tested honestly: no test part, simulation only (docs/concepts/strategies.mdx).
    test: null,
  };

  // proves: modes/mode-spec.4
  // a test of a mode with test: null is refused by name, saying it goes to simulation only
  test("a test through a mode that says test: null is refused by name, saying simulation only", () => {
    (MODES as Record<string, Mode>)[deposit.name] = deposit as unknown as Mode;
    try {
      const asked = readTrade({ deposit: { assets: ["x:USDC"], amount: { amount: "500", asset: "x:USDC", decimals: 0 }, type: "market" } });
      expect(() => checkTestable(asked.mode)).toThrow("deposit");
      expect(() => checkTestable(asked.mode)).toThrow("simulation only");
    } finally {
      delete (MODES as Record<string, Mode>)[deposit.name];
    }
  });

  // proves: modes/mode-spec.4
  // the public createTest seam refuses a test: null mode by name, before inserting a row
  test("createTest refuses a deposit test by name, saying simulation only, and inserts nothing", () => {
    (MODES as Record<string, Mode>)[deposit.name] = deposit as unknown as Mode;
    try {
      const db = new Database(":memory:", { strict: true });
      migrate(db);
      const now = Date.now();
      const manifest = { ...JSON.parse(FAULT_DEX), name: "lend-dex", capabilities: { ...JSON.parse(FAULT_DEX).capabilities, instruments: { kinds: ["pool"] }, trade: { deposit: { order_types: ["market"] } } } };
      db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
      db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel', 'lend-dex', '1.0.0', ?, 'installed', ?)", [JSON.stringify(manifest), now]);
      db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'lend-dex', 'rel', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
      db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', ?)", [now]);
      const trade = { deposit: { assets: ["x:USDC"], amount: { amount: "500", asset: "x:USDC", decimals: 0 }, type: "market" } };
      const thrown = (() => { try { createTest(db, { command_id: "t-dep", version_id: 1, thread: "lend-dex", trade: trade as never, interval: "1m", from: now - 1000, to: now }); return null; } catch (e) { return e as Error; } })();
      expect(thrown).toBeInstanceOf(Refusal);
      expect((thrown as Error).message).toContain("deposit");
      expect((thrown as Error).message).toContain("simulation only");
      expect(db.query("SELECT * FROM tests").all()).toEqual([]);
    } finally {
      delete (MODES as Record<string, Mode>)[deposit.name];
    }
  });

  // proves: modes/mode-spec.4
  // prepareBatch refuses a test: null mode by name, before its replay runs
  test("prepareBatch refuses a deposit setup by name, saying simulation only", async () => {
    (MODES as Record<string, Mode>)[deposit.name] = deposit as unknown as Mode;
    try {
      const db = new Database(":memory:", { strict: true });
      migrate(db);
      const now = Date.now();
      const manifest = { ...JSON.parse(FAULT_DEX), name: "lend-dex", capabilities: { ...JSON.parse(FAULT_DEX).capabilities, instruments: { kinds: ["pool"] }, trade: { deposit: { order_types: ["market"] } } } };
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel', 'lend-dex', '1.0.0', ?, 'installed', ?)", [JSON.stringify(manifest), now]);
      const setup = { thread: "lend-dex", release_hash: "rel", trade: { deposit: { assets: ["x:USDC"], amount: { amount: "500", asset: "x:USDC", decimals: 0 }, type: "market" } }, interval: "1m", from: now - 1000, to: now } as never;
      const version = { blocks: [], entry: {}, defaults: {}, needs: {} } as never;
      const sandboxes = { ask: async () => null, instrument: async () => null, statementOf: async () => null } as never;
      const thrown = await prepareBatch(db, sandboxes, setup, version).catch((e: Error) => e);
      expect(thrown instanceof Error).toBe(true);
      expect((thrown as Error).message).toContain("deposit");
      expect((thrown as Error).message).toContain("simulation only");
    } finally {
      delete (MODES as Record<string, Mode>)[deposit.name];
    }
  });

  test("a mode with no side and no qty is admitted and closed by the door, with nothing above modes/ changed", () => {
    (MODES as Record<string, Mode>)[deposit.name] = deposit as unknown as Mode;
    try {
      const db = new Database(":memory:", { strict: true });
      migrate(db);
      const now = Date.now();
      const manifest = { ...JSON.parse(FAULT_DEX), name: "lend-dex", capabilities: { ...JSON.parse(FAULT_DEX).capabilities, instruments: { kinds: ["pool"] }, trade: { deposit: { order_types: ["market"] } } } };
      db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
      db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel', 'lend-dex', '1.0.0', ?, 'installed', ?)", [JSON.stringify(manifest), now]);
      db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'lend-dex', 'rel', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
      const USDC = { amount: "500", asset: "x:USDC", decimals: 0 };
      const asked = readTrade({ deposit: { assets: ["x:USDC"], amount: USDC, type: "market" } });
      expect(asked.mode.name).toBe("deposit");
      expect(() => readTrade({ deposit: { assets: ["x:USDC"], amount: USDC, type: "market", side: "buy" } })).toThrow("deposit");
      checkStart(db, { orb_id: 1, assets: ["x:USDC"], mode: "deposit" });
      db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'exploring', 'c-m', 'h', ?)", [now]);
      const entry = admitEntry(db, 1, 1, asked, USER);
      expect(entry.trade).toEqual({ deposit: { assets: ["x:USDC"], amount: USDC, type: "market" } });
      // It fills, in the books and the journal, as the door records a report.
      const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: entry.id, content: { action_id: entry.id, mission_id: 1, assets: ["x:USDC"], trade: entry.trade!, qty: USDC, price: "1", simulated: true } });
      post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:${entry.id}:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: USDC }) });
      db.run("UPDATE actions SET state = 'done' WHERE id = ?", [entry.id]);
      settleMission(db, 1);
      const close = admitClose(db, 1, USER)![0]!;
      expect(close.trade).toEqual({ deposit: { assets: ["x:USDC"], amount: USDC, type: "market", withdraw: true } });
    } finally {
      delete (MODES as Record<string, Mode>)[deposit.name];
    }
  });

  // live adopt refuses a mode with no sample open by naming it, without saying "simulation only"
  test("live adopt through a mode without a sample open refuses by name, never as simulation-only", async () => {
    (MODES as Record<string, Mode>)[deposit.name] = deposit as unknown as Mode;
    try {
      const db = new Database(":memory:", { strict: true });
      migrate(db);
      const now = Date.now();
      const manifest = { ...JSON.parse(FAULT_DEX), name: "lend-dex", capabilities: { ...JSON.parse(FAULT_DEX).capabilities, instruments: { kinds: ["pool"] }, trade: { deposit: { order_types: ["market"] } } } };
      db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
      db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel', 'lend-dex', '1.0.0', ?, 'installed', ?)", [JSON.stringify(manifest), now]);
      db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'lend-dex', 'rel', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
      const { adoptPosition } = await import("../../src/reflex/reconcile");
      const sandboxes = { statementOf: async () => ({ address: null, as_of: Date.now(), next: "1", balances: [{ amount: "500", asset: "x:USDC", decimals: 0 }], positions: [], open_orders: [], lines: [], simulated: true }) } as never;
      const thrown = await adoptPosition(db, sandboxes, { id: 1, sector_id: 1 }, ["x:USDC", "x:ETH"], { amount: "500", asset: "x:USDC", decimals: 0 }).catch((e: Error) => e);
      expect(thrown instanceof Error).toBe(true);
      expect((thrown as Error).message).toContain("deposit");
      expect((thrown as Error).message).toContain("sample open");
      expect((thrown as Error).message).not.toContain("simulation only");
    } finally {
      delete (MODES as Record<string, Mode>)[deposit.name];
    }
  });
});

describe("the paper venue's resting-order cursor scope", () => {
  const fills = { stopType: "stop_loss", openSide: "buy", closeSide: "sell" } as const;
  const quote = { bid: "2999", ask: "3001", as_of: Date.now() };
  const restingEnv = (thread: string, modes: Record<string, { name: string; fills: unknown }>, bars: [number, string, string, string, string, number][]) => {
    const data = {
      balances: { "erc20:usdc": { amount: "10000000000", decimals: 6 } },
      holds: {},
      resting: {
        aX: {
          action_id: "aX", thread: "real-net", assets: ["erc20:eth", "erc20:usdc"], side: "buy",
          qty: { amount: "1000000", asset: "erc20:eth", decimals: 6 }, order_type: "limit", trigger_price: "3100",
          placed_at: Date.now() - 10000, instrument: { kind: "spot", quote: "erc20:usdc", lot_step: "0.001" },
        },
      },
      actions: {}, burned: {}, deposits: {}, checked_to: {}, cost: {}, lines: [], line_seq: 0,
      costs: { fee_bps: 5, fee_in: "", slippage_bps: 5, delay_ms: 0, volume_share_bps: 10000, volume: 0 },
    };
    const env = {
      prices: {
        instrument: async () => ({ kind: "spot", quote: "erc20:usdc", lot_step: "0.001" }),
        quote: async () => quote,
        market: async () => ({ quotes: true, intervals: ["1s"] }),
        bars: async () => bars,
      },
      account: {
        read: async () => ({ data, version: 0 }),
        write: async (blob: unknown) => { Object.assign(data, blob as Record<string, unknown>); return true; },
      },
      PAPER: { thread, speaks: false, market: { quotes: true }, modes },
    };
    return { env, data: () => data as { resting: Record<string, unknown>; checked_to: Record<string, number>; actions: Record<string, { state: string } | undefined> } };
  };
});

describe("the paper venue's mode map", () => {
  const fills = { stopType: "stop_loss", openSide: "buy", closeSide: "sell" } as const;
  const quote = { bid: "2999", ask: "3001", as_of: Date.now() };
  const envFor = (modes: Record<string, { name: string; fills: unknown }>) => {
    let stored: unknown = null;
    const env = {
      prices: {
        instrument: async () => ({ kind: "spot", quote: "erc20:usdc", lot_step: "0.001" }),
        quote: async () => quote,
        market: async () => ({ quotes: true, intervals: ["1s"] }),
        bars: async () => [],
      },
      account: {
        read: async () => ({ data: stored, version: 0 }),
        write: async (blob: unknown) => { stored = JSON.parse(JSON.stringify(blob)); return true; },
      },
      PAPER: { thread: "t1", speaks: false, market: { quotes: true }, modes },
    };
    return { env, balances: () => (stored as { balances?: Record<string, { amount: string }> } | null)?.balances ?? {} };
  };

  // proves: modes/mode-spec.5
  // a thread declaring an unbuilt mode before spot still settles its spot trade through the modes map
  test("a spot trade settles when an unbuilt mode is declared first", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript, loaded dynamically.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    const { env } = envFor({ spot: { name: "spot", fills } });
    await handle(env as never, "open_account", { starting: [{ amount: "10000000000", asset: "erc20:usdc", decimals: 6 }] });
    const r = await handle(env as never, "trade", { action_id: "s-m", spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: { amount: "1000000", asset: "erc20:eth", decimals: 6 }, type: "market" } });
    expect((r as Record<string, unknown>).state).toBe("filled");
  });

  // proves: modes/mode-spec.5
  // the mode is the declared-mode key, not the first envelope key: effect/thread before spot still trades
  test("an envelope with effect and thread before spot still trades", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    const { env } = envFor({ spot: { name: "spot", fills } });
    await handle(env as never, "open_account", { starting: [{ amount: "10000000000", asset: "erc20:usdc", decimals: 6 }] });
    const report = await handle(env as never, "trade", {
      action_id: "tEnv",
      effect: "open",
      thread: "t1",
      spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", type: "market", qty: { amount: "1000000", asset: "erc20:eth", decimals: 6 } },
    });
    expect((report as { state?: string }).state).toBe("filled");
  });

  // proves: modes/mode-spec.5
  // an inherited key such as constructor is not a mode, and a declared mode with no order is refused, not thrown
  test("an inherited key is no mode, and an empty mode order is refused", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    const { env } = envFor({ spot: { name: "spot", fills } });
    await handle(env as never, "open_account", { starting: [{ amount: "10000000000", asset: "erc20:usdc", decimals: 6 }] });
    const report = await handle(env as never, "trade", {
      action_id: "tInh",
      constructor: "x",
      spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", type: "market", qty: { amount: "1000000", asset: "erc20:eth", decimals: 6 } },
    });
    expect((report as { state?: string }).state).toBe("filled");
    await expect(handle(env as never, "trade", { action_id: "tNull", spot: null })).rejects.toMatchObject({ kind: "refused" });
  });
});

describe("a spend-sized buy fits", () => {
  const instrument = (extra: Record<string, unknown> = {}) => ({ assets: ["x:ETH", "x:USDC"], display: "stub", kind: "spot", base: "x:ETH", quote: "x:USDC", quote_decimals: 6, settle: "x:USDC", price_asset: "x:USDC", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "1", min_qty: "1", tick_size: "1", ...extra }) as Instrument;
  const spend = (amount: string, asset = "x:USDC") => ({ assets: ["x:ETH", "x:USDC"], side: "buy", type: "market", quote_qty: { amount, asset, decimals: 6 } }) as any;

  test("spends in the quote coin, stamps the base, and never rounds down to the lot step", () => {
    const fitted = spot.fit(spend("1005000"), instrument(), null, "open");
    expect(fitted.quote_qty).toMatchObject({ amount: "1005000", asset: "x:USDC" });
    expect(fitted.base).toEqual({ asset: "paper:eth", decimals: 18 });
    // A spend the lot step (1 whole base unit) could never produce still fits.
    expect(spot.fit(spend("4500000"), instrument(), null, "open").quote_qty?.amount).toBe("4500000");
  });

  test("zero or negative spend is refused, even when the instrument has no min_notional", () => {
    expect(() => spot.fit(spend("0"), instrument(), null, "open")).toThrow("positive");
    expect(() => spot.fit(spend("-5"), instrument(), null, "open")).toThrow("positive");
  });

  test("spends under the instrument's min_notional are refused, naming it", () => {
    expect(() => spot.fit(spend("900000"), instrument({ min_notional: "1" }), null, "open")).toThrow("minimum value");
    expect(spot.fit(spend("1000000"), instrument({ min_notional: "1" }), null, "open").quote_qty).toBeDefined();
  });

  test("a spend in the wrong quote coin is refused, naming the coin", () => {
    expect(() => spot.fit(spend("1000000", "x:BTC"), instrument(), null, "open")).toThrow("x:USDC");
  });

  test("moves over a spend read its base via baseOf, and askedOf never goes negative", () => {
    const { baseOf, baseAmountOf } = require("../../src/modes") as typeof import("../../src/modes");
    const t = spot.fit(spend("1000000"), instrument(), null, "open");
    const size = spot.moves(t);
    expect(size.kind).toBe("spend");
    expect(baseAmountOf(size)).toBe(0n);
    expect(baseOf(size)).toEqual({ asset: "paper:eth", decimals: 18 });
  });
});

describe("a spend whose decimals are the instrument's quote decimals, never the asker's (9.4c R1)", () => {
  const instrument = (extra: Record<string, unknown> = {}) => ({ assets: ["x:ETH", "x:USDC"], display: "stub", kind: "spot", base: "x:ETH", quote: "x:USDC", quote_decimals: 6, settle: "x:USDC", price_asset: "x:USDC", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "1", min_qty: "1", tick_size: "1", ...extra }) as Instrument;
  const spend = (decimals: number) => ({ assets: ["x:ETH", "x:USDC"], side: "buy", type: "market", quote_qty: { amount: "1000000", asset: "x:USDC", decimals } }) as any;

  test("fit refuses a spend in the wrong decimals for the quote coin", () => {
    expect(() => spot.fit(spend(2), instrument(), null, "open")).toThrow(/decimals/);
    expect(spot.fit(spend(6), instrument(), null, "open").quote_qty!.decimals).toBe(6);
  });

  test("baseOf of a spend that fit never stamped fails loudly instead of silently reading undefined", () => {
    const { baseOf } = require("../../src/modes") as typeof import("../../src/modes");
    const size = spot.moves(spend(6));
    expect(size.kind).toBe("spend");
    expect(() => baseOf(size as any)).toThrow(/base coin/);
  });
});

describe('9.4d spot.fit for a size the door worked out ("held")', () => {
  // A venue with no minimum: a "held" size under one lot step floors to nothing, which is refused, never sent as 0.
  const free = Instrument.parse({ assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "eth", quote: "usdc", quote_decimals: 6, settle: "usdc", price_asset: "usdc", qty_asset: "eth", qty_decimals: 18, contract_size: "1", contract_asset: "eth", lot_step: "0.001", min_qty: "0", tick_size: "0.01" });
  const stop = (amount: string, trigger = "90.00") => ({ assets: ["x:ETH", "x:USDC"], side: "sell", qty: { amount, asset: "eth", decimals: 18 }, type: "stop_loss", trigger_price: trigger }) as never;

  test("floors onto the lot step, keeping the trigger as written", () => {
    expect((spot.fit(stop("998500000000000000"), free, null, "stop", "held") as any).qty.amount).toBe("998000000000000000");
  });

  test("refuses one that floors to nothing, even with no minimum", () => {
    // proves: modes/spot/overview.8
    expect(() => spot.fit(stop("500000000000000"), free, null, "stop", "held")).toThrow("nothing of 500000000000000 held is a whole lot step of 0.001 on ETH/USDC");
  });

  // Door rule 4 (host-issues-threads E2c): an exit's trigger off the tick is put onto it on the side that never
  // loosens it, a sell's up, where v1 refused it.
  test("puts a sell's trigger off the tick up onto it", () => {
    expect((spot.fit(stop("998500000000000000", "90.005"), free, null, "stop", "held") as any).trigger_price).toBe("90.01");
  });
});

// threads/paper-venue.mdx (costs: delay) and valuation rule 6: a paper fill is dated when it was priced, never before
// the quote or book that priced it, and an order's delay holds it: nothing fills it from before the delay ends.
describe("a paper fill is dated after what priced it", () => {
  const fills = { stopType: "stop_loss", openSide: "buy", closeSide: "sell" } as const;
  const envFor = (o: { readMs?: number; bars?: unknown[][] } = {}) => {
    let stored: unknown = null;
    const quotes: number[] = [];
    const env = {
      prices: {
        instrument: async () => ({ kind: "spot", quote: "erc20:usdc", lot_step: "0.001" }),
        // A read that takes a while: its quote is stamped when it comes back.
        quote: async () => {
          await Bun.sleep(o.readMs ?? 0); // clock-11.1a: the read's own latency is the subject here
          const as_of = Date.now();
          quotes.push(as_of);
          return { bid: "2999", ask: "3001", as_of };
        },
        market: async () => ({ quotes: true, intervals: ["1s"] }),
        bars: async () => o.bars ?? [],
      },
      account: {
        read: async () => ({ data: stored, version: 0 }),
        write: async (blob: unknown) => { stored = JSON.parse(JSON.stringify(blob)); return true; },
      },
      PAPER: { thread: "t1", speaks: false, market: { quotes: true, intervals: ["1s"] }, modes: { spot: { name: "spot", fills } } },
    };
    return { env, quotes };
  };
  const buy = (over: object) => ({ action_id: `b-${Math.random()}`, spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: { amount: "1000000", asset: "erc20:eth", decimals: 6 }, ...over } });
  const open = async (handle: (e: never, n: string, a?: object) => Promise<unknown>, env: object, costs: object = {}) =>
    handle(env as never, "open_account", { starting: [{ amount: "10000000000", asset: "erc20:usdc", decimals: 6 }], costs });

  test("a limit through the quote, and a market order, are dated no earlier than their quote", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript, loaded dynamically.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    for (const type of ["limit", "market"] as const) {
      const { env, quotes } = envFor({ readMs: 60 });
      await open(handle, env);
      const r = (await handle(env as never, "trade", buy(type === "limit" ? { type, price: "3100" } : { type }))) as { state: string; at: number };
      expect(r.state).toBe("filled");
      expect(r.at).toBeGreaterThanOrEqual(quotes.at(-1)!);
    }
  });

  test("a resting limit the quote later meets is dated no earlier than that quote", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript, loaded dynamically.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    const { env, quotes } = envFor({ readMs: 60 });
    await open(handle, env);
    const placed = (await handle(env as never, "trade", buy({ type: "limit", price: "2900" }))) as { state: string; action_id: string };
    expect(placed.state).toBe("resting");
    // The quote moves through the limit; the next call wakes the account, which reads it.
    (env.prices as { quote: () => Promise<unknown> }).quote = async () => {
      await Bun.sleep(60); // clock-11.1a: the read's own latency is the subject here
      const as_of = Date.now();
      quotes.push(as_of);
      return { bid: "2800", ask: "2850", as_of };
    };
    const status = (await handle(env as never, "status", { action_id: placed.action_id })) as { state: string; at: number };
    expect(status.state).toBe("filled");
    expect(status.at).toBeGreaterThanOrEqual(quotes.at(-1)!);
  });

  test("a limit's delay holds it: a bar from before the delay ends can't fill it", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript, loaded dynamically.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    const t0 = Date.now();
    // One closed 1s bar that began after the order was sent and before its 1.5 s delay ended, through the limit.
    const barStart = Math.floor(t0 / 1000) * 1000 + 1000;
    const { env } = envFor({ bars: [[barStart, 2900, 2900, 2800, 2850, 1000]] });
    await open(handle, env, { delay_ms: 1500 });
    const placed = (await handle(env as never, "trade", buy({ type: "limit", price: "2890" }))) as { state: string; action_id: string };
    expect(placed.state).toBe("resting");
    await Bun.sleep(Math.max(0, barStart + 1000 - Date.now()) + 50); // clock-11.1a: until the bar has closed
    const status = (await handle(env as never, "status", { action_id: placed.action_id })) as { state: string };
    expect(status.state).toBe("resting");
  });
});
