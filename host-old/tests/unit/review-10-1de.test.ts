// Master review 1 of 3 fixes on 10.1e + 10.1d bundle:
// 1. checkFileOrderShapes guards invalid JSON (400, not 500) and walks `if` branches; competingExits walks `if` branches.
// 2. paper-core.js retires a word-less malformed resting order on any wake (no silent skip advancing checked_to).
// 3. prepareBatch includes history_days > 0 data topics in suppliedRooms even when 0 items fall in a quiet window.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { createTemplateFile, saveStrategyVersionNow } from "../../src/reflex/commands";
import { competingExits, prepareBatch } from "../../src/reflex/studio";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";

const THREADS = join(import.meta.dir, "../../../threads");
const PAPER_NET = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-net/agx.json"), "utf8")));
const PAPER_DEX = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-dex/agx.json"), "utf8")));

function makeDb() {
  const db = new Database(":memory:");
  migrate(db);
  admit(db, PAPER_NET, {}, sha256("paper-net"), () => {});
  admit(db, PAPER_DEX, {}, sha256("paper-dex"), () => {});
  return db;
}

describe("Master review 1 fixes (10.1e + 10.1d)", () => {
  test("1a: saveStrategyVersionNow refuses invalid JSON with 400 (never unhandled SyntaxError)", () => {
    const db = makeDb();
    db.query("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c1', 'h1', 'T', 1)").run();
    let caught: any = null;
    try {
      saveStrategyVersionNow(db, 1, "{not-valid-json");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(caught.status).toBe(400);
    expect(caught).not.toBeInstanceOf(SyntaxError);
  });

  test("1b: checkFileOrderShapes walks if-branches and refuses a buying oco inside a branch (D5)", () => {
    const db = makeDb();
    const file = JSON.stringify({
      agentix: 2,
      name: "IfOco",
      explore: { every: "1m" },
      uses: { main: { orb: "paper-dex" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:eth", "paper:usdc"] },
      },
      tree: {
        id: "root",
        kind: "if",
        if: "true",
        then: [
          {
            id: "bad_oco",
            kind: "call",
            tool: "main.trade",
            input: {
              spot: {
                assets: { cel: "pair" },
                side: "buy",
                type: "oco",
                qty: { cel: "1" },
                stop_loss: { trigger_price: { cel: "90" } },
                take_profit: { trigger_price: { cel: "110" } },
              },
            },
          },
        ],
      },
    });
    let caught: any = null;
    try {
      createTemplateFile(db, { command_id: "c-if-oco", name: "IfOco", file });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(caught.status).toBe(400);
    expect(String(caught.message)).toContain("an oco that buys can't open");
  });

  test("1c: competingExits walks if-branches", () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "competing",
      uses: { main: { orb: "paper-dex" } },
      tree: {
        id: "root",
        kind: "if",
        if: "true",
        then: [
          { id: "s1", kind: "call", tool: "main.trade", input: { spot: { type: "stop_loss", side: "sell" } } },
          { id: "t1", kind: "call", tool: "main.trade", input: { spot: { type: "take_profit", side: "sell" } } },
        ],
      },
    });
    expect(competingExits(file)).toBe(true);
  });

  test("2: paper-core.js retires a word-less malformed resting order on any wake (never silently skips)", async () => {
    // @ts-expect-error - paper-core.js is untyped kit JavaScript.
    const { handle } = await import("../../src/threads/kit/paper-core.js");
    const data: any = {
      balances: { "erc20:eth": { amount: "1000", asset: "erc20:eth", decimals: 3 } },
      resting: {
        aBad: {
          action_id: "aBad",
          thread: "other-net",
          assets: ["paper:eth", "paper:usdc"],
          order_type: "stop_loss",
          side: "sell",
          qty: { amount: "1000", asset: "erc20:eth", decimals: 3 },
          trigger_price: "3000",
          placed_at: 1000,
        },
      },
      checked_to: {},
      actions: {},
      costs: { fee_bps: 0, slippage_bps: 0, volume_share_bps: 10000 },
    };
    const bar: [number, string, string, string, string, number] = [Date.now() - 2000, "3100", "3100", "3100", "3100", 10];
    const env = {
      prices: {
        instrument: async () => ({ kind: "spot", quote: "erc20:usdc", lot_step: "0.001" }),
        quote: async () => ({ bid: "3099", ask: "3101", as_of: Date.now() }),
        market: async () => ({ quotes: true, intervals: ["1s"] }),
        bars: async () => [bar],
      },
      account: {
        read: async () => ({ data, version: 0 }),
        write: async (blob: unknown) => { Object.assign(data, blob as Record<string, unknown>); return true; },
      },
      PAPER: { thread: "foreign-thread", speaks: false, market: { quotes: true }, modes: {} },
    };
    await handle(env as never, "statement", {});
    expect(Object.keys(data.resting)).toEqual([]);
    expect(data.actions.aBad?.state).toBe("cancelled");
    expect(data.actions.aBad?.reason).toContain("no mode");
  });

  test("3: prepareBatch marks a history_days > 0 data topic as supplied even when 0 items fall in a quiet window", async () => {
    const db = makeDb();
    const newsManifest = Manifest.parse({
      name: "quiet-news",
      version: "1.0.0",
      author: "test",
      hosts: [],
      permissions: [],
      capabilities: {
        data: {
          topics: [{ name: "headlines", history_days: 30, body: { type: "object", properties: { score: { type: "number" } }, required: ["score"], additionalProperties: false } }],
        },
      },
    });
    admit(db, newsManifest, {}, sha256("quiet-news"), () => {});

    const file = JSON.stringify({
      agentix: 2,
      name: "quiet-news-test",
      directions: "Test a quiet history_days > 0 topic.",
      explore: { every: "1h" },
      uses: {
        main: { orb: "paper-dex" },
        quiet: { thread: "quiet-news" },
      },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:eth", "paper:usdc"] },
      },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 1, wake: "each" },
        news: { from: "quiet", room: "data.quiet-news.headlines", last: 1, wake: "each" },
      },
      tree: {
        id: "root",
        kind: "line",
        title: "quiet news",
        children: [
          { id: "g", kind: "wait", title: "news gate", if: "size(news.body) > 0 && news.body[0].score > 0.0" },
          { id: "b", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1" } } }, as: "entry" },
          { id: "s", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "entry.qty" }, trigger_price: { cel: "50" } } }, as: "stop_ord" },
          { id: "w", kind: "wait", if: "stop_ord.state == 'filled'" },
        ],
      },
    });

    db.query("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-quiet', 'h-quiet', 'Quiet', 1)").run();
    db.query("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'vh-quiet', ?, 1)").run(file);

    const T0 = Date.now() - 4 * 3_600_000;
    const H = 3_600_000;
    const batch = await prepareBatch(
      db,
      {
        instrument: async () => ({
          assets: ["paper:eth", "paper:usdc"],
          display: "ETH/USDC",
          kind: "spot",
          base: "paper:eth",
          quote: "paper:usdc",
          quote_decimals: 6,
          settle: "paper:usdc",
          price_asset: "paper:usdc",
          qty_asset: "paper:eth",
          qty_decimals: 18,
          contract_size: "1",
          contract_asset: "paper:eth",
          min_qty: "0.001",
          lot_step: "0.001",
          tick_size: "0.01",
        }),
        statementOf: async () => ({ as_of: Date.now(), balances: [] }),
        ask: async (_who, tool, _input) => {
          if (tool === "bars") {
            return {
              items: [
                { time: T0 + 2 * H, body: { open: 100, high: 101, low: 99, close: 100, volume: 10 } },
                { time: T0 + H, body: { open: 100, high: 101, low: 99, close: 100, volume: 10 } },
                { time: T0, body: { open: 100, high: 101, low: 99, close: 100, volume: 10 } },
              ],
            };
          }
          if (tool === "items") return { items: [] }; // Quiet window: 0 items, but history_days=30!
          return {};
        },
      },
      {
        thread: "paper-dex",
        release_hash: sha256("paper-dex"),
        trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } },
        interval: "1h",
        from: T0,
        to: T0 + 3 * H,
        starting: [{ amount: "10000000000", asset: "paper:usdc", decimals: 6 }],
      } as any,
      undefined,
      1,
    );
    expect(batch.unsupplied).toEqual([]);
    expect(batch.data.news).toEqual([]);
  });
});
