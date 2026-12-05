import { describe, expect, mock, setSystemTime, test } from "bun:test";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";

const realKit = await import(THREAD_KIT_URL);

mock.module("agentix:thread", () => ({
  ...realKit,
  thread: (cfg: unknown) => cfg,
  publish: () => {},
  Says: class Says extends Error {
    kind: string;
    constructor(message: string, { kind } = { kind: "" } as { kind?: string }) {
      super(message);
      this.kind = kind ?? "";
    }
  },
}));

type BarBody = { open: number; high: number; low: number; close: number; volume: number };
type BarItem = { time: number; visible_at?: number; body: BarBody };

const loadWorker = async () => {
  const mod = await import("../../../threads/paper-net/logic/worker.js" as string);
  return mod.default as {
    serves: {
      bars: (
        input: { assets: string[]; interval: string; from: number; to: number },
        env: { store: null },
      ) => Promise<{ items: BarItem[]; simulated: boolean }>;
      quote: (input: { assets: string[]; at?: number }) => {
        bid: string;
        ask: string;
        as_of: number;
        simulated: boolean;
      };
    };
  };
};

function rollup(children: BarItem[]): BarBody {
  const ordered = [...children].sort((a, b) => a.time - b.time);
  const open = ordered[0]!.body.open;
  let high = -Infinity;
  let low = Infinity;
  let volCents = 0;
  for (const c of ordered) {
    if (c.body.high > high) high = c.body.high;
    if (c.body.low < low) low = c.body.low;
    volCents += Math.round(c.body.volume * 100);
  }
  const close = ordered[ordered.length - 1]!.body.close;
  return { open, high, low, close, volume: volCents / 100 };
}

const SOL = ["paper:sol", "paper:usdc"];
const PINNED = Date.UTC(2026, 10, 29, 0, 0, 0); // 2026-11-29T00:00:00Z (aligned to 1d; let's also test 1w-aligned)
const WEEK_MS = 7 * 86_400_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

describe("paper-net coherent hierarchical OHLCV tape", () => {
  test("exact OHLCV rollup invariance from 1m -> 5m -> 15m -> 1h -> 4h -> 1d -> 1w", async () => {
    const worker = await loadWorker();
    const real = Date.now();
    // Anchor on an exact 1w boundary (epoch-aligned) so 1w = 7×1d = 42×4h = ...
    const weekStart = Math.floor(PINNED / WEEK_MS) * WEEK_MS;
    const weekEnd = weekStart + WEEK_MS;
    setSystemTime(weekEnd + DAY_MS);

    try {
      // 1m -> 5m -> 15m -> 1h -> 4h over a full 4h block
      const blockEnd = weekStart + 4 * HOUR_MS;
      const [r1m, r5m, r15m, r1h, r4h] = await Promise.all([
        worker.serves.bars({ assets: SOL, interval: "1m", from: weekStart, to: blockEnd }, { store: null }),
        worker.serves.bars({ assets: SOL, interval: "5m", from: weekStart, to: blockEnd }, { store: null }),
        worker.serves.bars({ assets: SOL, interval: "15m", from: weekStart, to: blockEnd }, { store: null }),
        worker.serves.bars({ assets: SOL, interval: "1h", from: weekStart, to: blockEnd }, { store: null }),
        worker.serves.bars({ assets: SOL, interval: "4h", from: weekStart, to: blockEnd }, { store: null }),
      ]);

      expect(r1m.simulated).toBe(true);
      expect(r1m.items).toHaveLength(240);
      expect(r5m.items).toHaveLength(48);
      expect(r15m.items).toHaveLength(16);
      expect(r1h.items).toHaveLength(4);
      expect(r4h.items).toHaveLength(1);

      // Verify 5m === rollup(5 × 1m)
      for (const bar5 of r5m.items) {
        const children = r1m.items.filter((b) => b.time >= bar5.time && b.time < bar5.time + 5 * MIN_MS);
        expect(children).toHaveLength(5);
        expect(bar5.body).toEqual(rollup(children));
      }

      // Verify 15m === rollup(3 × 5m)
      for (const bar15 of r15m.items) {
        const children = r5m.items.filter((b) => b.time >= bar15.time && b.time < bar15.time + 15 * MIN_MS);
        expect(children).toHaveLength(3);
        expect(bar15.body).toEqual(rollup(children));
      }

      // Verify 1h === rollup(4 × 15m)
      for (const bar1h of r1h.items) {
        const children = r15m.items.filter((b) => b.time >= bar1h.time && b.time < bar1h.time + HOUR_MS);
        expect(children).toHaveLength(4);
        expect(bar1h.body).toEqual(rollup(children));
      }

      // Verify 4h === rollup(4 × 1h)
      expect(r4h.items[0]!.body).toEqual(rollup(r1h.items));

      // Verify 1d === rollup(6 × 4h) and 1w === rollup(7 × 1d)
      const [r4hWeek, r1dWeek, r1wWeek] = await Promise.all([
        worker.serves.bars({ assets: SOL, interval: "4h", from: weekStart, to: weekEnd }, { store: null }),
        worker.serves.bars({ assets: SOL, interval: "1d", from: weekStart, to: weekEnd }, { store: null }),
        worker.serves.bars({ assets: SOL, interval: "1w", from: weekStart, to: weekEnd }, { store: null }),
      ]);

      expect(r4hWeek.items).toHaveLength(42);
      expect(r1dWeek.items).toHaveLength(7);
      expect(r1wWeek.items).toHaveLength(1);

      for (const bar1d of r1dWeek.items) {
        const children = r4hWeek.items.filter((b) => b.time >= bar1d.time && b.time < bar1d.time + DAY_MS);
        expect(children).toHaveLength(6);
        expect(bar1d.body).toEqual(rollup(children));
      }

      expect(r1wWeek.items[0]!.body).toEqual(rollup(r1dWeek.items));

      // Continuity check across 1m bars including a 4h boundary
      const crossFrom = blockEnd - 5 * MIN_MS;
      const crossTo = blockEnd + 5 * MIN_MS;
      const cross = await worker.serves.bars({ assets: SOL, interval: "1m", from: crossFrom, to: crossTo }, { store: null });
      const ordered = [...cross.items].sort((a, b) => a.time - b.time);
      expect(ordered).toHaveLength(10);
      for (let i = 1; i < ordered.length; i++) {
        expect(ordered[i]!.body.open).toBe(ordered[i - 1]!.body.close);
      }
    } finally {
      setSystemTime();
    }
  });

  test("quote(at) always lies within [low, high] of its containing 1m bar", async () => {
    const worker = await loadWorker();
    const real = Date.now();
    const start = PINNED - 2 * HOUR_MS;
    setSystemTime(PINNED + MIN_MS);

    try {
      const res = await worker.serves.bars({ assets: SOL, interval: "1m", from: start, to: PINNED }, { store: null });
      expect(res.items).toHaveLength(120);

      for (let i = 0; i < res.items.length; i += 7) {
        const bar = res.items[i]!;
        for (const offsetMs of [0, 12_345, 30_000, 59_999]) {
          const at = bar.time + offsetMs;
          const q = worker.serves.quote({ assets: SOL, at });
          expect(q.simulated).toBe(true);
          expect(q.bid).toBe(q.ask);
          const price = Number(q.bid);
          expect(price).toBeGreaterThanOrEqual(bar.body.low);
          expect(price).toBeLessThanOrEqual(bar.body.high);
          if (offsetMs === 0) {
            expect(price).toBe(bar.body.open);
          }
        }
      }
    } finally {
      setSystemTime();
    }
  });

  test("determinism: repeated calls return identical bars and quotes", async () => {
    const worker = await loadWorker();
    const real = Date.now();
    setSystemTime(PINNED + DAY_MS);

    try {
      const a = await worker.serves.bars({ assets: SOL, interval: "15m", from: PINNED - DAY_MS, to: PINNED }, { store: null });
      const b = await worker.serves.bars({ assets: SOL, interval: "15m", from: PINNED - DAY_MS, to: PINNED }, { store: null });
      expect(a).toEqual(b);

      const q1 = worker.serves.quote({ assets: SOL, at: PINNED - 123_456 });
      const q2 = worker.serves.quote({ assets: SOL, at: PINNED - 123_456 });
      expect(q1).toEqual(q2);
    } finally {
      setSystemTime();
    }
  });

  test("realistic bounded price scale around BASE_PRICES (SOL near $210, never drifting to $2000)", async () => {
    const worker = await loadWorker();
    const real = Date.now();
    setSystemTime(PINNED + DAY_MS);

    try {
      const sol1d = await worker.serves.bars(
        { assets: SOL, interval: "1d", from: PINNED - 365 * DAY_MS, to: PINNED },
        { store: null },
      );
      expect(sol1d.items.length).toBeGreaterThanOrEqual(360);
      let minLow = Infinity;
      let maxHigh = -Infinity;
      for (const b of sol1d.items) {
        if (b.body.low < minLow) minLow = b.body.low;
        if (b.body.high > maxHigh) maxHigh = b.body.high;
      }
      expect(minLow).toBeGreaterThan(100);
      expect(maxHigh).toBeLessThan(400);
      // Must actually move (not flat)
      expect(maxHigh - minLow).toBeGreaterThan(25);
    } finally {
      setSystemTime();
    }
  });

  test("performance: fetching 300 bars across all 7 timeframes (1m..1w) completes in < 500ms", async () => {
    const worker = await loadWorker();
    const real = Date.now();
    setSystemTime(PINNED + DAY_MS);

    const intervals: Array<[string, number]> = [
      ["1m", MIN_MS],
      ["5m", 5 * MIN_MS],
      ["15m", 15 * MIN_MS],
      ["1h", HOUR_MS],
      ["4h", 4 * HOUR_MS],
      ["1d", DAY_MS],
      ["1w", WEEK_MS],
    ];

    try {
      const t0 = performance.now();
      for (const [iv, stepMs] of intervals) {
        const res = await worker.serves.bars(
          { assets: ["paper:eth", "paper:usdc"], interval: iv, from: PINNED - 300 * stepMs, to: PINNED },
          { store: null },
        );
        expect(res.items.length).toBeGreaterThanOrEqual(299);
      }
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(500);
    } finally {
      setSystemTime();
    }
  });

  test("preserves existing error messages for invalid interval, invalid range, and unknown assets", async () => {
    const worker = await loadWorker();
    await expect(
      worker.serves.bars({ assets: SOL, interval: "3m", from: PINNED - HOUR_MS, to: PINNED }, { store: null }),
    ).rejects.toThrow("this tape has no 3m bars");

    await expect(
      worker.serves.bars({ assets: SOL, interval: "5m", from: PINNED, to: PINNED }, { store: null }),
    ).rejects.toThrow("from and to are required");

    expect(() => worker.serves.quote({ assets: ["unknown:foo", "paper:usdc"], at: PINNED })).toThrow("No quote for");
  });
});
