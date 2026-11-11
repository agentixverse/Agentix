// Build plan 1.3: the bus, against docs/reference/threads/rooms/overview.mdx.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createBus, type Message, NoAnswer, subjectMatches } from "../src/infrastructure/bus";
import { migrate } from "../src/infrastructure/database";

function bus(capacity?: number) {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const events: { event: string; detail?: Record<string, unknown> }[] = [];
  return { db, events, b: createBus({ db: () => db, log: (event, detail) => events.push({ event, detail }), capacity }) };
}
const BAR = "market.binance.ETH-USDC.bar.1h";
const pub = (subject: string, body: unknown = 1, more = {}) => ({ source: "binance@1.2.0", type: "t", subject, body, ...more });
const settled = () => Bun.sleep(5);

describe("subjects", () => {
  test("read left to right; * is one word, and a last * is the rest", () => {
    expect(subjectMatches("market.*.ETH-USDC.bar.1h", BAR)).toBe(true);
    expect(subjectMatches("market.*.BTC-USDC.bar.1h", BAR)).toBe(false);
    expect(subjectMatches("market.binance.*", BAR)).toBe(true);
    expect(subjectMatches("market.binance", BAR)).toBe(false);
    expect(subjectMatches(BAR, BAR)).toBe(true);
    expect(subjectMatches("journal.3.*", "journal.3.mission.started")).toBe(true);
    expect(subjectMatches("journal.3.*", "journal.31.fill")).toBe(false);
  });
});

describe("publish and subscribe", () => {
  test("every subscriber gets each message, in order, with its header", async () => {
    const { b } = bus();
    const a: Message[] = [];
    const c: Message[] = [];
    b.subscribe("market.*", (m) => void a.push(m));
    b.subscribe(BAR, (m) => void c.push(m));
    b.subscribe("orders.*", () => { throw new Error("not for this one"); });
    b.publish(pub(BAR, [1], { time: 100 }));
    b.publish(pub(BAR, [2]));
    await settled();
    expect(a.map((m) => [m.seq, m.body])).toEqual([[1, [1]], [2, [2]]]);
    expect(c).toHaveLength(2);
    expect(a[0]).toMatchObject({ source: "binance@1.2.0", type: "t", subject: BAR, time: 100, schema: 1 });
    expect(a[0]!.id).toStartWith("msg_");
    expect(a[0]!.visible_at).toBeGreaterThan(0);
  });

  test("a subscriber that throws is said out loud, and reaches nobody else", async () => {
    const { b, events } = bus();
    const got: number[] = [];
    b.subscribe(BAR, () => { throw new Error("boom"); }, "bad");
    b.subscribe(BAR, (m) => void got.push(m.seq));
    b.publish(pub(BAR));
    b.publish(pub(BAR));
    await settled();
    expect(got).toEqual([1, 2]);
    expect(events.filter((e) => e.event === "bus-subscriber-failed")).toHaveLength(2);
  });

  test("unsubscribing ends delivery", async () => {
    const { b } = bus();
    const got: number[] = [];
    const off = b.subscribe(BAR, (m) => void got.push(m.seq));
    b.publish(pub(BAR));
    await settled();
    off();
    b.publish(pub(BAR));
    await settled();
    expect(got).toEqual([1]);
  });
});

describe("must arrive", () => {
  test("trim keeps what a subscriber could still need, and no more", () => {
    const { b, db } = bus();
    for (let i = 0; i < 5; i++) b.publish(pub("statement.1", i));
    b.trim(2);
    expect((db.query("SELECT COUNT(*) AS n FROM bus_log").get() as { n: number }).n).toBe(2);
    expect(b.since("statement.1", 0).map((m) => m.body)).toEqual([3, 4]);
  });

  test("a bar is logged, and can be read again from any seq, across a restart", () => {
    const { b, db, events } = bus();
    b.publish(pub(BAR, [1]));
    b.publish(pub(BAR, [2]));
    b.publish(pub(BAR, [3]));
    expect(b.since(BAR, 1).map((m) => m.body)).toEqual([[2], [3]]);
    const again = createBus({ db: () => db, log: (event) => void events.push({ event }) });
    expect(again.publish(pub(BAR, [4]))?.seq).toBe(4);
  });

  test("the same id arriving twice is kept once", async () => {
    const { b } = bus();
    const got: unknown[] = [];
    b.subscribe(BAR, (m) => void got.push(m.body));
    expect(b.publish(pub(BAR, "pushed", { id: "msg_a" }))).not.toBeNull();
    expect(b.publish(pub(BAR, "polled", { id: "msg_a" }))).toBeNull();
    await settled();
    expect(got).toEqual(["pushed"]);
    expect(b.since(BAR, 0)).toHaveLength(1);
  });

  test("a gap in a publisher's seq is said out loud, and the message still arrives", async () => {
    const { b, events } = bus();
    const gaps: Message[] = [];
    const got: number[] = [];
    b.subscribe("bus.gap", (m) => void gaps.push(m));
    b.subscribe(BAR, (m) => void got.push(m.seq));
    b.publish(pub(BAR, 1, { seq: 1 }));
    b.publish(pub(BAR, 2, { seq: 2 }));
    b.publish(pub(BAR, 4, { seq: 4 }));
    await settled();
    expect(got).toEqual([1, 2, 4]);
    expect(gaps.map((m) => m.body)).toEqual([{ subject: BAR, expected: 3, got: 4 }]);
    expect(events.some((e) => e.event === "bus-gap")).toBe(true);
    // One it has already passed is a duplicate.
    expect(b.publish(pub(BAR, 2, { seq: 2 }))).toBeNull();
  });

  test("a slow subscriber falls behind alone, and catches up in order from the log", async () => {
    const { b } = bus(2);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const slow: number[] = [];
    const quick: number[] = [];
    b.subscribe(BAR, async (m) => {
      await gate;
      slow.push(m.seq);
    });
    b.subscribe(BAR, (m) => void quick.push(m.seq));
    for (let i = 0; i < 10; i++) b.publish(pub(BAR));
    await Bun.sleep(20);
    // quick has a queue of two too, but it keeps draining; both get everything in the end.
    open();
    await Bun.sleep(30);
    const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(slow).toEqual(all);
    expect(quick).toEqual(all);
  });
});

describe("latest wins", () => {
  test("a quote isn't logged; a slow subscriber skips to the newest; anyone can read the newest", async () => {
    const { b, db } = bus();
    const Q = "market.binance.ETH-USDC.quote";
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const got: unknown[] = [];
    b.subscribe(Q, async (m) => {
      await gate;
      got.push(m.body);
    });
    for (const p of [1, 2, 3, 4]) b.publish(pub(Q, p));
    await settled();
    open();
    await settled();
    expect(got).toEqual([1, 4]);
    expect(b.latest(Q)?.body).toBe(4);
    expect(db.query("SELECT COUNT(*) AS n FROM bus_log").get()).toEqual({ n: 0 });
  });
});

describe("request and reply", () => {
  test("a request names the subject its reply comes back on", async () => {
    const { b } = bus();
    b.subscribe("mcp.paper-dex", (m) => {
      const req = m.body as { id: number };
      b.reply(m, { jsonrpc: "2.0", id: req.id, result: "ok" });
    });
    expect(await b.request("mcp.paper-dex", { jsonrpc: "2.0", id: 7, method: "tools/call" }, { source: "host", type: "mcp.call", timeoutMs: 200 })).toEqual({ jsonrpc: "2.0", id: 7, result: "ok" });
  });

  test("a request carries its deadline, and a finished one leaves nothing behind", async () => {
    const { b } = bus();
    let deadline: number | undefined;
    b.subscribe("mcp.x", (m) => {
      deadline = m.deadline;
      b.reply(m, "ok");
    });
    const before = Date.now();
    await b.request("mcp.x", {}, { source: "host", type: "mcp.call", timeoutMs: 500 });
    expect(deadline).toBeGreaterThanOrEqual(before + 500);
    await settled();
    const s = b.stats();
    expect(Object.keys(s.subjects)).toEqual(["mcp.x"]);
    expect(s.subscribers.map((x) => x.pattern)).toEqual(["mcp.x"]);
  });

  test("nobody answering is a timeout, not a hang", async () => {
    const { b } = bus();
    await expect(b.request("mcp.nobody", {}, { source: "host", type: "mcp.call", timeoutMs: 20 })).rejects.toThrow(NoAnswer);
  });
});

describe("seeing it", () => {
  test("every subject shows its count, and every subscriber its lag", async () => {
    const { b } = bus();
    b.subscribe(BAR, () => {}, "reflex");
    b.publish(pub(BAR));
    await settled();
    expect(b.stats().subjects[BAR]).toMatchObject({ count: 1 });
    expect(b.stats().subscribers).toEqual([{ name: "reflex", pattern: BAR, queued: 0, behind: 0, dropped: 0 }]);
  });
});
