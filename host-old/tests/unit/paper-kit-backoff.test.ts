// F8 (10.1d): paper-kit.js statement backoff must be timed from the clock tick, not from when
// the async statement answer returns (threads/errors.mdx rule 11).
import { describe, expect, mock, test } from "bun:test";

const erroredAt: number[] = [];
let currentTick = 0;

class FakeSays extends Error {
  kind: string;
  retry_after_ms?: number;
  constructor(message: string, { kind, retry_after_ms }: { kind?: string; retry_after_ms?: number } = {}) {
    super(message);
    this.kind = kind ?? "";
    if (retry_after_ms !== undefined) this.retry_after_ms = retry_after_ms;
  }
}

mock.module("agentix:thread", () => ({
  thread: (cfg: unknown) => cfg,
  publish: () => {},
  publishError: (room: string) => {
    if (room.startsWith("statement.") && room.endsWith(".{orb}")) erroredAt.push(currentTick);
  },
  Says: FakeSays,
}));

mock.module("../../src/threads/kit/worker.js", () => ({
  default: { definition: { serves: {}, tools: {} } },
}));

const paperKitMod = "../../src/threads/kit/paper-kit.js";
const { default: paperKit } = await import(paperKitMod);

describe("paper-kit.js statement backoff timed from clock tick (F8)", () => {
  test("a 50ms rate_limited statement reply still retries on the exact venue wait clock tick", async () => {
    let nowMs = 1000;
    const origNow = Date.now;
    Date.now = () => nowMs;
    try {
      erroredAt.length = 0;
      let statementCall = true;
      const env = {
        PAPER: { speaks: true, thread: "paper-dex" },
        account: {
          read: async () => ({
            data: {
              open: true,
              balances: {},
              orders: {},
              reports: [],
              lines: [],
              costs: {},
              // Trigger rate_limited (1000ms) only on the statement read, not on reports.
              drills: statementCall ? { rate_limit_ms: 1000 } : {},
            },
            version: 1,
          }),
          write: async () => {
            // Simulate 50ms latency on the statement's rate-limit answer.
            if (statementCall) {
              nowMs += 50;
              statementCall = false;
            }
            return true;
          },
        },
      };
      // Tick 1000: statement rate_limited (retry_after_ms=1000), answer arrives at 1050.
      // Timed from tick 1000 -> statementAt = 2000 (not 2050!), so tick 2000 retries immediately.
      for (const tick of [1000, 1500, 2000, 2500, 3000]) {
        currentTick = tick;
        nowMs = tick;
        statementCall = true;
        await paperKit.on("clock.1s", [], env, undefined, tick);
      }
      expect(erroredAt).toEqual([1000, 2000, 3000]);
    } finally {
      Date.now = origNow;
    }
  });
});
