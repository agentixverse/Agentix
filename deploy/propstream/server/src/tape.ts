// The authoritative price tape: one USD price per CoinGecko id, with the time it was true.
// Endpoint and key-header patterns follow threads/coingecko/logic/coingecko-core.js (public / pro bases,
// x-cg-demo-api-key / x-cg-pro-api-key).
import { e18, type Tick } from "./types";

export interface PriceTape {
  /** The newest tick for this pair, or null if none has arrived. */
  latest(pair: string): Tick | null;
  /** Ticks for this pair from `from` (ms), oldest first. */
  history(pair: string, from?: number): Tick[];
}

/** Whether a tick is too old to trade on. No tick is stale. */
export const isStale = (tick: Tick | null, now: number, maxStaleMs: number) => tick === null || now - tick.at > maxStaleMs;

/** Ticks kept per pair, so `history` and bars have something to read. */
const KEEP = 5_000;

export class MemoryTape implements PriceTape {
  private readonly ticks = new Map<string, Tick[]>();
  push(tick: Tick): void {
    const list = this.ticks.get(tick.pair) ?? [];
    const last = list[list.length - 1];
    if (last && tick.at <= last.at) return; // the tape only moves forward
    list.push(tick);
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
    this.ticks.set(tick.pair, list);
  }
  latest(pair: string): Tick | null {
    const list = this.ticks.get(pair);
    return list?.[list.length - 1] ?? null;
  }
  history(pair: string, from = 0): Tick[] {
    return (this.ticks.get(pair) ?? []).filter((t) => t.at >= from);
  }
}

/** A tape tests drive by hand. */
export class MockPriceTape extends MemoryTape {}

export type CoinGeckoOptions = {
  pairs: readonly string[];
  apiKey?: string;
  plan?: "demo" | "pro";
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/** Polls CoinGecko's `simple/price` for every pair, in USD, stamped with CoinGecko's own `last_updated_at`. */
export class CoinGeckoTape extends MemoryTape {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly options: CoinGeckoOptions) {
    super();
    const pro = options.apiKey && options.plan === "pro";
    this.base = pro ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
    this.headers = { accept: "application/json" };
    if (options.apiKey) this.headers[pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** One poll. Returns the ticks it added; a failed poll adds none, and the tape goes stale on its own. */
  async poll(): Promise<Tick[]> {
    const ids = this.options.pairs.map(encodeURIComponent).join(",");
    const url = `${this.base}/simple/price?ids=${ids}&vs_currencies=usd&include_last_updated_at=true&precision=full`;
    const response = await this.fetchImpl(url, { headers: this.headers, signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000) });
    if (!response.ok) throw new Error(`coingecko answered ${response.status}`);
    const body = (await response.json()) as Record<string, { usd?: number | string; last_updated_at?: number }>;
    const added: Tick[] = [];
    for (const pair of this.options.pairs) {
      const row = body[pair];
      if (row?.usd === undefined || row.last_updated_at === undefined) continue;
      const tick = { pair, price: e18(plain(row.usd)), at: row.last_updated_at * 1000 };
      const before = this.latest(pair);
      this.push(tick);
      if (this.latest(pair) !== before) added.push(tick);
    }
    return added;
  }
}

/** A JSON number as a plain decimal string, cut to 18 places (no exponent, no float rounding beyond its digits). */
function plain(v: number | string): string {
  // String() keeps a float's shortest round-trip digits; only an exponent form needs toFixed.
  const text = typeof v === "string" ? v : /e/i.test(String(v)) ? v.toFixed(18) : String(v);
  const [whole, fraction = ""] = text.split(".");
  return fraction ? `${whole}.${fraction.slice(0, 18)}` : whole!;
}
