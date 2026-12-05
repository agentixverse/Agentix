import { afterEach, describe, expect, mock, test } from "bun:test";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";

const realKit = await import(THREAD_KIT_URL);

class MockSays extends Error {
  kind: string | undefined;
  retry_after_ms?: number;
  constructor(message: string, opts?: { kind?: string; retry_after_ms?: number }) {
    super(message);
    this.kind = opts?.kind;
    if (opts?.retry_after_ms !== undefined) this.retry_after_ms = opts.retry_after_ms;
  }
}

mock.module("agentix:thread", () => ({
  ...realKit,
  thread: (cfg: unknown) => cfg,
  publish: () => {},
  publishError: () => {},
  Says: MockSays,
}));

const VALID_KINDS = new Set(["rate_limited", "unauthorized", "venue_down", "refused"]);

describe("M3: binance-testnet.depth error shape", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("depth network rejection comes back as Says with kind 'venue_down', not outside the error shape", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed: ECONNRESET");
    }) as unknown as typeof fetch;

    const mod = (await import("../../../threads/binance-testnet/logic/worker.js" as string)) as {
      default: { serves: { depth: (input: { assets: string[] }) => Promise<unknown> } };
    };

    let caught: unknown;
    try {
      await mod.default.serves.depth({ assets: ["binance:BTC", "binance:USDT"] });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(MockSays);
    expect((caught as MockSays).kind).toBe("venue_down");
  });

  test("depth 400 Bad Request from Binance comes back as Says with kind 'refused', not a raw Error", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: -1121, msg: "Invalid symbol." }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const mod = (await import("../../../threads/binance-testnet/logic/worker.js" as string)) as {
      default: { serves: { depth: (input: { assets: string[] }) => Promise<unknown> } };
    };

    let caught: unknown;
    try {
      await mod.default.serves.depth({ assets: ["binance:BOGUS", "binance:USDT"] });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(MockSays);
    expect(VALID_KINDS.has((caught as MockSays).kind ?? "")).toBe(true);
    expect((caught as MockSays).kind).toBe("refused");
  });

  test("408 Request Timeout and Binance -1007 map to venue_down (never refused)", async () => {
    const { whyFrom } = (await import("../../../threads/binance-testnet/logic/binance.js" as string)) as {
      whyFrom: (status: number, retryAfter: number, body: { code?: number; msg?: string } | null) => { kind: string } | null;
    };
    expect(whyFrom(408, 0, { msg: "Request Timeout" })).toEqual({ kind: "venue_down" });
    expect(whyFrom(400, 0, { code: -1007, msg: "Timeout waiting for response from backend server. Send status unknown; execution status unknown." })).toEqual({ kind: "venue_down" });
  });

  // The money path: a kind on trade promises nothing reached the venue (threads/errors.mdx rule 2).
  type Serves = { trade: (a: unknown, env: unknown) => Promise<unknown>; cancel: (a: unknown, env: unknown) => Promise<unknown> };
  const envOf = (data: Record<string, unknown> = {}) => {
    let state = { data, version: 0 };
    return {
      secrets: { get: async () => "x" },
      storage: { read: async () => state, write: async (next: Record<string, unknown>, v: number) => (v === state.version ? ((state = { data: next, version: v + 1 }), true) : false) },
      get data() { return state.data; },
    };
  };
  const routeFetch = (order: () => Response) => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes("/exchangeInfo")) return Response.json({ symbols: [{ symbol: "SOLUSDT", status: "TRADING", filters: [] }] });
      return order();
    }) as unknown as typeof fetch;
  };
  const buy = (id: string) => ({ action_id: id, spot: { assets: ["binance:SOL", "binance:USDT"], side: "buy", type: "market", qty: { amount: "100000000", asset: "binance:SOL", decimals: 8 } } });
  const serves = async () => ((await import("../../../threads/binance-testnet/logic/worker.js" as string)) as { default: { serves: Serves } }).default.serves;

  test("a 408 / -1007 answer to an order is a plain failure (action unknown), never a Says kind", async () => {
    const s = await serves();
    for (const [status, body] of [[408, { msg: "Request Timeout" }], [400, { code: -1007, msg: "execution status unknown" }]] as const) {
      routeFetch(() => Response.json(body, { status }));
      const env = envOf();
      let caught: unknown;
      try { await s.trade(buy(`t-${status}`), env); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(MockSays);
      expect((env.data as { burned?: Record<string, boolean> }).burned?.[`t-${status}`]).toBeUndefined();
    }
  });

  test("an unknown 4xx on an order is still answered rejected, and the id is burned", async () => {
    const s = await serves();
    routeFetch(() => Response.json({ code: -1013, msg: "Filter failure: LOT_SIZE" }, { status: 400 }));
    const env = envOf();
    const r = (await s.trade(buy("t-lot"), env)) as { state: string };
    expect(r.state).toBe("rejected");
    expect((env.data as { burned: Record<string, boolean> }).burned["t-lot"]).toBe(true);
  });

  test("cancel of an order already gone (-2011) has nothing to do", async () => {
    const s = await serves();
    routeFetch(() => Response.json({ code: -2011, msg: "Unknown order sent." }, { status: 400 }));
    const env = envOf({ orders: { "t-gone": { symbol: "SOLUSDT", qty: { amount: "1", asset: "binance:SOL", decimals: 8 }, resting: true } } });
    let caught: unknown;
    try { await s.cancel({ action_id: "c-1", target: "t-gone" }, env); } catch (e) { caught = e; }
    expect(caught).toBeUndefined();
  });

  test("journal seq 266: depth with another venue's assets (paper:sol) comes back refused, inside the shape", async () => {
    globalThis.fetch = (async () => Response.json({ code: -1100, msg: "Illegal characters found in parameter 'symbol'" }, { status: 400 })) as unknown as typeof fetch;
    const s = ((await import("../../../threads/binance-testnet/logic/worker.js" as string)) as { default: { serves: { depth: (i: unknown) => Promise<unknown> } } }).default.serves;
    let caught: unknown;
    try { await s.depth({ assets: ["paper:sol", "paper:usdc"] }); } catch (e) { caught = e; }
    expect((caught as MockSays).kind).toBe("refused");
  });
});
