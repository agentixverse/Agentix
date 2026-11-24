// errors rule 11: a thread that polls its venue on the clock backs off itself before its next routine read. The
// venue's wait when it gave one (rule 7, at most 5 minutes); otherwise 1 s doubling to 60 s (rule 8); reset on a success.
// Real fixture code, `agentix:thread` mocked minimal, the clock pinned by the test.
import { describe, expect, mock, test } from "bun:test";

mock.module("agentix:thread", () => ({
  thread: (cfg: unknown) => cfg,
  publish: () => {},
  publishError: () => {},
  Says: class Says extends Error {
    kind: string;
    retry_after_ms?: number;
    constructor(message: string, { kind, retry_after_ms }: { kind?: string; retry_after_ms?: number } = {}) {
      super(message);
      this.kind = kind ?? "";
      if (retry_after_ms !== undefined) this.retry_after_ms = retry_after_ms;
    }
  },
}));

// Through names, as the kit module and the JS fixture have no types here.
const venueJs = "../fixtures/venue.js";
const threadKit = "agentix:thread";
const { backoff } = await import(venueJs);
const { Says } = await import(threadKit);

const clock = () => {
  let now = 0;
  return { now: () => now, at: (ms: number) => (now = ms) };
};

describe("a thread waits before its next routine read while its venue says wait (errors rule 11)", () => {
  test("with no wait given, the polls follow 1, 2, 4 s", () => {
    const c = clock();
    const b = backoff(c.now);
    const gaps: number[] = [];
    let at = 0;
    for (let i = 0; i < 3; i++) {
      b.said(new Says("wait", { kind: "rate_limited" }));
      expect(b.ready()).toBe(false);
      c.at(at + 999);
      expect(b.ready()).toBe(false);
      c.at(at + 1000 * 2 ** i);
      expect(b.ready()).toBe(true);
      gaps.push(1000 * 2 ** i);
      at = c.now();
    }
    expect(gaps).toEqual([1000, 2000, 4000]);
  });

  test("the venue's wait is honoured, at most 5 minutes", () => {
    const c = clock();
    const b = backoff(c.now);
    b.said(new Says("wait", { kind: "rate_limited", retry_after_ms: 1500 }));
    c.at(1499);
    expect(b.ready()).toBe(false);
    c.at(1500);
    expect(b.ready()).toBe(true);

    b.said(new Says("wait", { kind: "rate_limited", retry_after_ms: 900_000 }));
    c.at(1500 + 299_999);
    expect(b.ready()).toBe(false);
    c.at(1500 + 300_000);
    expect(b.ready()).toBe(true);
  });

  test("doubling stops at 60 s", () => {
    const c = clock();
    const b = backoff(c.now);
    let at = 0;
    for (let i = 0; i < 8; i++) {
      b.said(new Says("wait", { kind: "rate_limited" }));
      c.at(at + 60_000);
      at = c.now();
    }
    b.said(new Says("wait", { kind: "rate_limited" }));
    c.at(at + 59_999);
    expect(b.ready()).toBe(false);
    c.at(at + 60_000);
    expect(b.ready()).toBe(true);
  });

  test("a success starts it again from 1 s", () => {
    const c = clock();
    const b = backoff(c.now);
    b.said(new Says("wait", { kind: "rate_limited" }));
    b.said(new Says("wait", { kind: "rate_limited" }));
    b.answered();
    expect(b.ready()).toBe(true);
    b.said(new Says("wait", { kind: "rate_limited" }));
    c.at(999);
    expect(b.ready()).toBe(false);
    c.at(1000);
    expect(b.ready()).toBe(true);
  });

  test("another kind of refusal doesn't back off", () => {
    const c = clock();
    const b = backoff(c.now);
    b.said(new Says("no", { kind: "refused" }));
    expect(b.ready()).toBe(true);
  });
});
