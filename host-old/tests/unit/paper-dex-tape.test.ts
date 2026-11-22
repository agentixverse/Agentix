// 9.4b L4: the paper-dex tape cap. Real worker code, `agentix:thread` mocked minimal, so the
// pinned clock and the store are the test's, and tape() runs unmodified. Pinned past 2026-12-14,
// when the epoch-distance count (500,000 1m bars after 2026-01-01) starts refusing asks:
// a year of 1m ending at the pinned clock must be served; a range of more than 500,000 1m
// bars is still refused, in the same words.
import { describe, expect, mock, setSystemTime, test } from "bun:test";

mock.module("agentix:thread", () => ({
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

// What the kit's store binding is (sandbox/bindings.ts): keys of JSON, get/put/delete/list.
const memoryStore = () => {
  const m = new Map<string, string>();
  return {
    async get(key: string) {
      return m.get(key) ?? null;
    },
    async put(key: string, value: string) {
      m.set(key, value);
    },
    async delete(key: string) {
      m.delete(key);
    },
    async list() {
      return [...m.keys()];
    },
  };
};

const PINNED = Date.UTC(2027, 0, 15); // a year ending here is 379 days of tape
const YEAR_FROM = PINNED - 365 * 86_400_000; // 2026-01-15: after TAPE_EPOCH, so the old count never tripped before
const ASSETS = ["paper:eth", "paper:usdc"];
const WORDS = "that range is too far from the start of this tape";

const bars = async (input: unknown, store: unknown) => {
  const mod = await import("../../../threads/paper-dex/logic/worker.js" as string);
  return mod.default.serves.bars(input, { store });
};

describe("the 1m tape cap", () => {
  test("a year of 1m ending at the pinned clock is served", async () => {
    const real = Date.now();
    setSystemTime(PINNED);
    try {
      const res = await bars({ assets: ASSETS, interval: "1m", from: YEAR_FROM, to: PINNED }, memoryStore());
      expect(res.items.length).toBeGreaterThan(500_000);
    } finally {
      setSystemTime(real);
    }
  });

  test("a range of more than 500,000 1m bars is still refused, in the same words", async () => {
    const real = Date.now();
    setSystemTime(PINNED);
    try {
      await expect(bars({ assets: ASSETS, interval: "1m", from: YEAR_FROM, to: PINNED }, null)).rejects.toThrow(WORDS);
    } finally {
      setSystemTime(real);
    }
  });
});
