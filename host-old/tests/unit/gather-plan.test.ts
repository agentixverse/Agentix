import { describe, expect, test } from "bun:test";
import {
  MAX_PURE_CALLS_PER_CYCLE,
  runGatherPlan,
  type GatherPlan,
  type PureInvokeFn,
} from "../../src/reflex/pure-tools";

describe("Cap'n Web Phase 1 pure-gather plan runner (runGatherPlan)", () => {
  test("resolves topological $ref chains across dependent nodes and resolves scope via uses", async () => {
    const calls: Array<{ thread: string; tool: string; input: unknown }> = [];
    const invoke: PureInvokeFn = (thread, tool, input) => {
      calls.push({ thread, tool, input });
      if (tool === "rsi") return { output: [42.5, 41.0, 39.5] };
      if (tool === "ema") {
        const real = (input as { real: number[] }).real;
        return { output: [real.reduce((a, b) => a + b, 0) / real.length] };
      }
      return { error: { kind: "unknown", message: `unexpected ${tool}` } };
    };

    // Intentionally pass p1 before p0 in object order to verify topological ordering
    const plan: GatherPlan = {
      p1: {
        scope: "ind",
        tool: "ema",
        input: { real: { $ref: "p0" }, time_period: 3 },
      },
      p0: {
        scope: "ind",
        tool: "rsi",
        input: { real: [100, 101, 102], time_period: 14 },
      },
    };

    const res = await runGatherPlan(plan, invoke, { ind: { thread: "indicators" } });
    // After 12.6b, runGatherPlan passes the strategy handle ("ind") to invoke so targetOf(deployment, handle) resolves it.
    expect(calls.map((c) => `${c.thread}.${c.tool}`)).toEqual(["ind.rsi", "ind.ema"]);
    expect(res.p0).toEqual([42.5, 41.0, 39.5]);
    expect(res.p1).toEqual([41]);
  });

  test("batches $map nodes into one { jobs: [...] } call per thread", async () => {
    const calls: Array<{ thread: string; tool: string; input: unknown }> = [];
    const invoke: PureInvokeFn = (thread, tool, input) => {
      calls.push({ thread, tool, input });
      const jobs = (input as { jobs: Array<{ real: number[] }> }).jobs;
      return { output: { jobs: jobs.map((j) => [j.real[0]! * 2]) } };
    };

    const plan: GatherPlan = {
      p0: {
        $map: {
          items: [[10], [20], [30]],
          scope: "indicators",
          tool: "ema",
          template: { real: { $item: true }, time_period: 5 },
        },
      },
    };

    const res = await runGatherPlan(plan, invoke, { indicators: { thread: "indicators" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      thread: "indicators",
      tool: "ema",
      input: {
        jobs: [
          { real: [10], time_period: 5 },
          { real: [20], time_period: 5 },
          { real: [30], time_period: 5 },
        ],
      },
    });
    expect(res.p0).toEqual([[20], [40], [60]]);
  });

  test("refuses $ref cycles cleanly", async () => {
    const plan: GatherPlan = {
      p0: { scope: "indicators", tool: "ema", input: { real: { $ref: "p1" } } },
      p1: { scope: "indicators", tool: "rsi", input: { real: { $ref: "p0" } } },
    };

    await expect(runGatherPlan(plan, () => ({ output: [] }))).rejects.toThrow(/cycle/i);
  });

  test("enforces the 256-pure-call per-cycle safety cap", async () => {
    const items = Array.from({ length: MAX_PURE_CALLS_PER_CYCLE + 1 }, (_, i) => [i]);
    const plan: GatherPlan = {
      p0: {
        $map: {
          items,
          scope: "indicators",
          tool: "ema",
          template: { real: { $item: true } },
        },
      },
    };

    await expect(runGatherPlan(plan, () => ({ output: { jobs: [] } }))).rejects.toThrow(/256/);
  });
});
