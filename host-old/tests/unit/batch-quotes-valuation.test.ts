import { describe, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { post } from "../../src/trading/books";
import { createMoneyViews, type Price } from "../../src/trading/figures";
import { createValuation } from "../../src/trading/valuation";
import { Manifest } from "../../src/threads/manifest";
import { impliedTools } from "../../src/infrastructure/declared";
import { admit } from "../../src/threads/releases";
import { sha256 } from "@agentix/kernel";
import type { Sandboxes } from "../../src/sandbox/sandboxes";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";

const realKit = await import(THREAD_KIT_URL);

const NOW = 1_800_000_000_000;
const THREADS_DIR = join(import.meta.dir, "../../../threads");

function setupDb() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'sec-1', 'Paper', 'paper', 'active', 1)");
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'orb-1', 'paper', 'Main', 'connected', 1)");
  const manifest = Manifest.parse(JSON.parse(readFileSync(join(THREADS_DIR, "paper-net/agx.json"), "utf8")));
  const hash = sha256("paper-net-batch-test");
  admit(db, manifest, {}, hash, () => {});
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', ?, 'attached', 1)", [hash]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  return db;
}

function addHolding(db: Database, asset: string, amount: bigint, decimals = 6) {
  post(db, {
    sectorId: 1,
    orbId: 1,
    seq: 1,
    entry: "seed",
    legs: [
      { account: `asset:${asset}`, money: { amount: String(amount), asset, decimals } },
      { account: `trading:${asset}`, money: { amount: String(-amount), asset, decimals } },
    ],
  });
}

describe("batch quotes valuation", () => {
  test("quotesOf + orbBalances + orbValue price 520 assets in 1 single quotes IPC call each (no host cache)", async () => {
    const db = setupDb();
    const totalAssets = 520;
    for (let i = 0; i < totalAssets; i++) {
      const asset = `paper:coin${String(i).padStart(4, "0")}`;
      addHolding(db, asset, BigInt((i + 1) * 1_000_000), 6);
    }

    const calls: Array<{ tool: string; listsCount: number }> = [];
    const sandboxes: Pick<Sandboxes, "ask"> = {
      async ask(_scope, tool, input) {
        const lists = (input as { lists: string[][] }).lists;
        calls.push({ tool, listsCount: lists.length });
        return {
          items: lists.map((assets, idx) =>
            idx % 50 === 0
              ? { assets, error: `${assets[0]} has no price` }
              : {
                  assets,
                  quote: {
                    bid: "2.00",
                    ask: "2.00",
                    bid_size: null,
                    ask_size: null,
                    as_of: NOW,
                    simulated: true,
                  },
                },
          ),
        };
      },
    };

    const valuation = createValuation({ db: () => db, sandboxes });
    const views = createMoneyViews({
      db,
      now: () => NOW,
      price: async () => {
        throw new Error("singular price() must not be called when prices() is wired");
      },
      prices: async (assets, o) => {
        const out = new Map<string, Price | { error: string }>();
        const batch = await valuation.quotesOf(assets, { mode: "paper", at: o.at, sectorId: o.sectorId, orbId: o.orbId });
        for (const [asset, entry] of batch) {
          out.set(
            asset,
            "quote" in entry
              ? { bid: entry.quote.bid, ask: entry.quote.ask, as_of: entry.quote.as_of, closed: entry.quote.closed === true, source: entry.source }
              : { error: entry.error },
          );
        }
        return out;
      },
    });

    const balances = await views.orbBalances(1, NOW);
    expect(calls).toEqual([{ tool: "quotes", listsCount: totalAssets }]);
    expect(balances).toHaveLength(totalAssets);
    expect(balances.filter((b) => b.usd !== undefined)).toHaveLength(totalAssets - 11);
    expect(balances.filter((b) => b.unpriced !== undefined)).toHaveLength(11);

    // Calling orbValue makes a fresh single batch IPC call (no host-side price caching — Rule 9)
    const val = await views.orbValue(1, NOW);
    expect(calls).toEqual([
      { tool: "quotes", listsCount: totalAssets },
      { tool: "quotes", listsCount: totalAssets },
    ]);
    expect(val.coverage.priced).toHaveLength(totalAssets - 11);
    expect(val.coverage.unpriced).toHaveLength(11);
  });

  test("orbBalances sorts priced holdings descending by USD value, then unpriced holdings A->Z", async () => {
    const db = setupDb();
    addHolding(db, "paper:zeta", 10_000_000n, 6);  // unpriced
    addHolding(db, "paper:small", 5_000_000n, 6);  // $5
    addHolding(db, "paper:alpha", 10_000_000n, 6); // unpriced
    addHolding(db, "paper:big", 100_000_000n, 6);  // $500
    addHolding(db, "paper:mid", 50_000_000n, 6);   // $50
    addHolding(db, "paper:mid_a", 50_000_000n, 6); // $50 tie -> alphabetical

    const views = createMoneyViews({
      db,
      now: () => NOW,
      price: async () => null,
      prices: async () =>
        new Map<string, Price | { error: string }>([
          ["paper:big", { bid: "5", ask: "5", as_of: NOW, source: "paper-net" }],
          ["paper:mid", { bid: "1", ask: "1", as_of: NOW, source: "paper-net" }],
          ["paper:mid_a", { bid: "1", ask: "1", as_of: NOW, source: "paper-net" }],
          ["paper:small", { bid: "1", ask: "1", as_of: NOW, source: "paper-net" }],
          ["paper:zeta", { error: "no market" }],
          ["paper:alpha", { error: "no market" }],
        ]),
    });

    const balances = await views.orbBalances(1, NOW);
    expect(balances.map((b) => b.asset)).toEqual([
      "paper:big",
      "paper:mid",
      "paper:mid_a",
      "paper:small",
      "paper:alpha",
      "paper:zeta",
    ]);
    expect(balances.slice(0, 4).every((b) => b.usd !== undefined)).toBe(true);
    expect(balances.slice(4).every((b) => b.unpriced === "no market")).toBe(true);
  });

  test("agentix:thread SDK auto-shims serves.quotes over serves.quote when a thread does not override it", async () => {
    const sdk = await import("../../../packages/sandbox/src/kit/thread.js" as string) as {
      thread: (def: {
        serves: {
          quote: (input: { assets: string[]; at?: number }) => Promise<{ bid: string; ask: string; bid_size: null; ask_size: null; as_of: number }>;
        };
      }) => {
        fetch: (req: Request, env: Record<string, never>) => Promise<Response>;
      };
    };

    const worker = sdk.thread({
      serves: {
        async quote({ assets, at }) {
          if (assets[0] === "paper:missing") throw new Error("no quote for missing");
          return { bid: "10", ask: "10", bid_size: null, ask_size: null, as_of: at ?? NOW };
        },
      },
    });

    const helloRes = await worker.fetch(new Request("http://thread/kit/hello"), {});
    const hello = (await helloRes.json()) as { serves: string[] };
    expect(hello.serves).toContain("quote");
    expect(hello.serves).toContain("quotes");
  });

  test("real threads/paper-net/logic/worker.js serves.quotes returns valid quotes + per-item errors in one call", async () => {
    mock.module("agentix:thread", () => ({
      ...realKit,
      thread: (cfg: unknown) => cfg,
      publish: () => {},
      publishError: () => {},
      Says: class Says extends Error {
        kind: string;
        constructor(message: string, { kind } = { kind: "" } as { kind?: string }) {
          super(message);
          this.kind = kind ?? "";
        }
      },
    }));

    const mod = (await import("../../../threads/paper-net/logic/worker.js" as string)) as {
      default: {
        serves: {
          quotes: (input: { lists: string[][]; at?: number }) => {
            items: Array<{
              assets: string[];
              quote?: { bid: string; ask: string; as_of: number; simulated: boolean };
              error?: string;
            }>;
          };
        };
      };
    };

    const res = mod.default.serves.quotes({
      lists: [
        ["paper:sol", "fiat:usd"],
        ["paper:eth", "fiat:usd"],
        ["unknown:foo", "fiat:usd"],
        ["paper:usdc", "fiat:usd"],
      ],
      at: NOW,
    });

    expect(res.items).toHaveLength(4);
    expect(res.items[0]!.quote).toBeDefined();
    expect(Number(res.items[0]!.quote!.bid)).toBeGreaterThan(100);
    expect(Number(res.items[0]!.quote!.bid)).toBeLessThan(400);
    expect(res.items[0]!.quote!.simulated).toBe(true);

    expect(res.items[1]!.quote).toBeDefined();
    expect(Number(res.items[1]!.quote!.bid)).toBeGreaterThan(2000);

    expect(res.items[2]!.quote).toBeUndefined();
    expect(res.items[2]!.error).toContain("No quote for");

    expect(res.items[3]!.quote).toBeDefined();
    expect(Number(res.items[3]!.quote!.bid)).toBe(1);
  });

  test("impliedTools requires both quote and quotes when market_data.quotes is declared (enforced by agx test)", () => {
    const m = Manifest.parse({
      name: "sample-venue",
      version: "1.0.0",
      author: "test",
      hosts: [],
      permissions: [],
      capabilities: {
        market_data: { quotes: true },
        instruments: { kinds: ["spot"] },
      },
    });
    const required = impliedTools(m);
    expect(required).toContain("quote");
    expect(required).toContain("quotes");
  });

  test("real threads/truemarkets-uat/logic/worker.js serves.quotes caches and coalesces candle calls in one batch", async () => {
    const fetchCalls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      if (url.includes("symbol=SOL")) {
        return new Response(
          JSON.stringify({ candles: [{ t: Date.now() - 60_000, open: "200", high: "205", low: "199", close: "202.50", volume: "100" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ candles: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    try {
      mock.module("agentix:thread", () => ({
        ...realKit,
        thread: (def: unknown) => def,
        publish: () => {},
        publishError: () => {},
        Says: class Says extends Error {
          kind?: string;
          constructor(msg: string, opts?: { kind?: string }) {
            super(msg);
            this.kind = opts?.kind;
          }
        },
      }));

      const tmPath = join(THREADS_DIR, "truemarkets-uat/logic/worker.js");
      const mod = (await import(tmPath)) as {
        default: {
          serves: {
            quotes: (
              input: { lists: string[][]; ttl_ms?: number },
              env?: Record<string, unknown>,
            ) => Promise<{ items: Array<{ assets: string[]; quote?: { bid: string; ask: string; simulated?: boolean }; error?: string }> }>;
          };
        };
      };

      const res = await mod.default.serves.quotes(
        {
          lists: [
            ["truemarkets:USDC", "fiat:usd"],
            ["truemarkets:SOL", "fiat:usd"],
            ["truemarkets:SOL", "fiat:usd"],
            ["truemarkets:UNKNOWN", "fiat:usd"],
          ],
          ttl_ms: 5_000,
        },
        {},
      );

      expect(res.items).toHaveLength(4);
      expect(res.items[0]!.quote?.bid).toBe("1");
      expect(res.items[1]!.quote?.bid).toBe("202.50");
      expect(res.items[2]!.quote?.bid).toBe("202.50");
      expect(res.items[3]!.quote).toBeUndefined();
      expect(res.items[3]!.error).toContain("no quote available");
      // SOL was requested twice in one batch -> only 1 HTTP fetch for SOL!
      expect(fetchCalls.filter((u) => u.includes("symbol=SOL"))).toHaveLength(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
