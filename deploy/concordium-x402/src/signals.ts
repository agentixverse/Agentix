export type SignalBias = "long" | "short" | "flat";

export interface MarketSignal {
  asset: string;
  bias: SignalBias;
  confidence: number;
  price: number;
  reason: string;
}

export interface SignalProvider {
  computeSignal(asset: string): Promise<MarketSignal>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SignalProviderOptions {
  krakenBaseUrl?: string;
  fetchImpl?: FetchLike;
}

const DEFAULT_KRAKEN_URL = "https://api.kraken.com";

const KRAKEN_PAIRS: Record<string, string> = {
  ETH: "ETHUSD",
  BTC: "XBTUSD",
  SOL: "SOLUSD",
  CCD: "CCDUSD",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseClosePrices(ohlcRows: unknown): number[] {
  if (!Array.isArray(ohlcRows)) return [];
  const closes: number[] = [];
  for (const row of ohlcRows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const close = Number(row[4]);
    if (Number.isFinite(close) && close > 0) {
      closes.push(close);
    }
  }
  return closes;
}

export function createSignalProvider(opts: SignalProviderOptions = {}): SignalProvider {
  const baseUrl = (opts.krakenBaseUrl ?? DEFAULT_KRAKEN_URL).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    async computeSignal(rawAsset: string): Promise<MarketSignal> {
      const asset = rawAsset.trim().toUpperCase() || "ETH";
      const pair = KRAKEN_PAIRS[asset] ?? `${asset}USD`;

      try {
        const res = await fetchImpl(
          `${baseUrl}/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=5`,
          {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(6_000),
          },
        );

        if (!res.ok) {
          throw new Error(`Kraken HTTP ${res.status}`);
        }

        const body: unknown = await res.json();
        if (!isRecord(body) || !isRecord(body.result)) {
          throw new Error("unexpected Kraken OHLC payload");
        }

        const resultEntries = Object.entries(body.result).filter(([k]) => k !== "last");
        const firstSeries = resultEntries[0]?.[1];
        const closes = parseClosePrices(firstSeries);
        if (closes.length < 6) {
          throw new Error("insufficient OHLC candles");
        }

        const latest = closes[closes.length - 1]!;
        const recent = closes.slice(-6);
        const sma = recent.reduce((acc, v) => acc + v, 0) / recent.length;
        const deltaPct = ((latest - sma) / sma) * 100;

        let bias: SignalBias = "flat";
        if (deltaPct > 0.15) bias = "long";
        else if (deltaPct < -0.15) bias = "short";

        const confidence = Number(
          Math.min(0.95, Math.max(0.5, 0.55 + Math.abs(deltaPct) * 0.2)).toFixed(2),
        );

        return {
          asset,
          bias,
          confidence,
          price: Number(latest.toFixed(4)),
          reason: `Kraken 5m momentum ${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(2)}% vs 6-bar SMA (${sma.toFixed(2)})`,
        };
      } catch (err) {
        return {
          asset,
          bias: "flat",
          confidence: 0.5,
          price: 0,
          reason: `Fallback flat signal (${err instanceof Error ? err.message : String(err)})`,
        };
      }
    },
  };
}
