// F0 (10.1d): load-aware e2e scheduling in host-old/tests/run.ts.
// Verifies with a fake load reader (no real hosts): waits when 1-min load >= 8, logs each wait,
// respects max concurrency (--jobs), and enforces maxWaitMs so it never hangs.
import { describe, expect, test } from "bun:test";
import { runLoadAwarePool } from "../run";

describe("runLoadAwarePool (F0)", () => {
  test("waits while load >= 8, logs time and load on each wait, and starts files once load drops below 8", async () => {
    const loads = [12.4, 9.1, 6.5, 5.2];
    let idx = 0;
    let clock = 0;
    const logs: string[] = [];
    const started: Array<{ file: string; at: number }> = [];

    const results = await runLoadAwarePool(["a.test.ts", "b.test.ts"], {
      concurrency: 2,
      maxLoad: 8,
      pollMs: 1000,
      maxWaitMs: 10_000,
      loadAvg: () => loads[Math.min(idx++, loads.length - 1)]!,
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
      log: (m) => logs.push(m),
      runOne: async (file) => {
        started.push({ file, at: clock });
        return { file, ok: true };
      },
    });

    expect(results.map((r) => r.file)).toEqual(["a.test.ts", "b.test.ts"]);
    // Two waits (load 12.4 and 9.1) of 1000ms each before load drops to 6.5.
    expect(started[0]).toEqual({ file: "a.test.ts", at: 2000 });
    expect(logs.length).toBe(2);
    expect(logs[0]).toContain("12.40");
    expect(logs[1]).toContain("9.10");
  });

  test("keeps at most concurrency e2e files running at once even when load < 8", async () => {
    let active = 0;
    let peak = 0;
    const resolvers: Array<() => void> = [];

    const run = runLoadAwarePool(["1.test.ts", "2.test.ts", "3.test.ts", "4.test.ts"], {
      concurrency: 2,
      maxLoad: 8,
      pollMs: 100,
      maxWaitMs: 5000,
      loadAvg: () => 2.0,
      sleep: async () => {},
      log: () => {},
      runOne: async (file) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((r) => resolvers.push(r));
        active--;
        return file;
      },
    });

    const flush = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => queueMicrotask(r)); };
    // Wait for initial batch to start
    await flush();
    expect(peak).toBe(2);
    expect(resolvers.length).toBe(2);

    while (resolvers.length) {
      resolvers.shift()!();
      await flush();
    }
    const results = await run;
    expect(results.length).toBe(4);
    expect(peak).toBe(2);
  });

  test("caps total wait so persistently high load never hangs the runner", async () => {
    let clock = 0;
    const logs: string[] = [];
    const results = await runLoadAwarePool(["x.test.ts"], {
      concurrency: 1,
      maxLoad: 8,
      pollMs: 1000,
      maxWaitMs: 3000,
      loadAvg: () => 15.0,
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
      log: (m) => logs.push(m),
      runOne: async (file) => ({ file, at: clock }),
    });

    expect(results).toEqual([{ file: "x.test.ts", at: 3000 }]);
    expect(logs.some((l) => l.includes("15.00"))).toBe(true);
    expect(logs.some((l) => l.includes("wait-cap"))).toBe(true);
  });
});
