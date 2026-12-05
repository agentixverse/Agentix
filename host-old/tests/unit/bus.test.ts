// Build plan 1.3: the old bus, which stays for the shipped threads until 6.2c. Build plan 6.2a: rooms,
// calls, the gate and clock rooms; 6.7e: a message is a list, newest first, replaced whole, against docs/reference/threads/rooms/overview.mdx,
// rooms/clock.mdx, tools/overview.mdx and errors.mdx.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createBus, type Message } from "../../src/infrastructure/bus";
import { migrate } from "../../src/infrastructure/database";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clockFor, clockMs, startClockRooms } from "../../src/infrastructure/clock";
import { HOST_ROOMS, impliedRooms } from "../../src/infrastructure/declared";
import { Manifest } from "../../src/threads/manifest";
import { createGates } from "../../src/infrastructure/gate";
import { createRooms, type Declared, RoomRefused, type RoomMessage } from "../../src/infrastructure/rooms";
import { CallRefused, createTools, type Delivered, type ToolSpec } from "../../src/infrastructure/tools";
import { createSandboxes, socketFolder } from "../../src/sandbox/sandboxes";

function bus(capacity?: number) {
  const events: { event: string; detail?: Record<string, unknown> }[] = [];
  return { events, b: createBus({ log: (event, detail) => events.push({ event, detail }), capacity }) };
}
const BAR = "market.binance.ETH-USDC.bar.1h";
const pub = (subject: string, body: unknown = 1, more = {}) => ({ source: "binance@1.2.0", type: "t", subject, body, ...more });
const settled = () => Bun.sleep(5);

describe("subjects", () => {
  // The bus carries only the journal's events now (build plan 6.2e).
  test("read left to right; * is one word, and a last * is the rest", async () => {
    const b = createBus({ log: () => {} });
    const heard: Record<string, string[]> = {};
    for (const pattern of ["journal.*.fill", "journal.3.*", "journal.*.mission.*"]) b.subscribe(pattern, (m) => void (heard[pattern] = [...(heard[pattern] ?? []), m.subject]));
    for (const subject of ["journal.3.fill", "journal.31.fill", "journal.3.mission.started", "journal.4.kill"]) b.publish({ source: "host", type: "t", subject, body: {} });
    await b.drain();
    expect(heard["journal.*.fill"]).toEqual(["journal.3.fill", "journal.31.fill"]);
    expect(heard["journal.3.*"]).toEqual(["journal.3.fill", "journal.3.mission.started"]);
    expect(heard["journal.*.mission.*"]).toEqual(["journal.3.mission.started"]);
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
    expect(a.map((m) => m.body)).toEqual([[1], [2]]);
    expect(c).toHaveLength(2);
    expect(a[0]).toMatchObject({ source: "binance@1.2.0", type: "t", subject: BAR, time: 100, schema: 1 });
    expect(a[0]!.id).toStartWith("msg_");
    expect(a[0]!.visible_at).toBeGreaterThan(0);
  });

  test("a subscriber that throws is said out loud, and reaches nobody else", async () => {
    const { b, events } = bus();
    const got: unknown[] = [];
    b.subscribe(BAR, () => { throw new Error("boom"); }, "bad");
    b.subscribe(BAR, (m) => void got.push(m.body));
    b.publish(pub(BAR, 1));
    b.publish(pub(BAR, 2));
    await settled();
    expect(got).toEqual([1, 2]);
    expect(events.filter((e) => e.event === "bus-subscriber-failed")).toHaveLength(2);
  });

  test("unsubscribing ends delivery", async () => {
    const { b } = bus();
    const got: unknown[] = [];
    const off = b.subscribe(BAR, (m) => void got.push(m.body));
    b.publish(pub(BAR, 1));
    await settled();
    off();
    b.publish(pub(BAR, 2));
    await settled();
    expect(got).toEqual([1]);
  });
});

describe("must arrive", () => {
  test("the same id arriving twice is kept once", async () => {
    const { b } = bus();
    const got: unknown[] = [];
    b.subscribe(BAR, (m) => void got.push(m.body));
    expect(b.publish(pub(BAR, "pushed", { id: "msg_a" }))).not.toBeNull();
    expect(b.publish(pub(BAR, "polled", { id: "msg_a" }))).toBeNull();
    await settled();
    expect(got).toEqual(["pushed"]);
  });
});

describe("seeing it", () => {
  test("every subject shows its count, and every subscriber its lag", async () => {
    const { b } = bus();
    b.subscribe(BAR, () => {}, "reflex");
    b.publish(pub(BAR));
    await settled();
    expect(b.stats().subjects[BAR]).toMatchObject({ count: 1 });
    expect(b.stats().subscribers).toEqual([{ name: "reflex", pattern: BAR, queued: 0, dropped: 0 }]);
  });
});

// ── Build plan 6.2a and 6.7e: rooms, calls, the gate, clock rooms ──

const z4 = (body: unknown) => (typeof body === "object" && body !== null && "close" in body ? null : "needs close");
const DECLARED: Declared[] = [
  { thread: "binance", pattern: "market.binance.{assets}.bar.{interval}", check: z4 },
  { thread: "binance", pattern: "orders.binance.report", check: () => null },
  { thread: "noaa", pattern: "data.noaa.rainfall.{city}", check: () => null, history: "rainfall_history" },
  ...HOST_ROOMS,
];
const SOL = "market.binance.binance:SOL-binance:USDT.bar.1h";
const BINANCE = { thread: "binance", orb: 7, source: "binance@1.2.0" };
/** A list of bars, newest first: bars(3, 1) is [3, 2, 1]. */
const bars = (...ns: number[]) => ns.map((n) => ({ time: n, close: n }));
const at = (time: number, visible_at?: number) => ({ time, ...(visible_at === undefined ? {} : { visible_at }) });
const body = (m: RoomMessage | null | undefined) => (m && "body" in m ? m.body : null);

function roomsWorld(o: { now?: () => number } = {}) {
  const wanted: { instanceId: number | null; wanted: { room: string; last: number }[] }[] = [];
  const events: string[] = [];
  let t = 1;
  const r = createRooms({ declared: () => DECLARED, log: (e) => void events.push(e), onWanted: (instanceId, w) => void wanted.push({ instanceId, wanted: w }), now: o.now ?? (() => t++) });
  return { r, wanted, events };
}

describe("rooms", () => {
  test("a message is a list, newest first, in the envelope; a new one replaces the last whole", async () => {
    // proves: threads/rooms/overview.1, threads/rooms/overview.10
    const { r } = roomsWorld();
    r.publish(BINANCE, SOL, bars(2, 1), at(2));
    r.publish(BINANCE, SOL, bars(3, 2, 1), at(3, 4));
    const newest = r.newest(SOL)!;
    expect(newest).toMatchObject({ room: SOL, source: "binance@1.2.0", time: 3, visible_at: 4 });
    expect(body(newest)).toEqual(bars(3, 2, 1));
    expect("items" in newest).toBe(false);
  });

  test("visible_at is left out when it is the same as time", () => {
    // proves: threads/rooms/overview.1
    const { r } = roomsWorld();
    expect("visible_at" in r.publish(BINANCE, SOL, bars(1), at(1, 1))).toBe(false);
  });

  test("a new listener is handed the newest message at once", async () => {
    // proves: threads/rooms/overview.7
    const { r } = roomsWorld();
    r.publish(BINANCE, SOL, bars(1), at(1));
    const got: unknown[] = [];
    r.subscribe(SOL, { last: 5, who: "host" }, (m) => void got.push(body(m)));
    await r.drain();
    expect(got).toEqual([bars(1)]);
  });

  test("a publish to a room the thread never declared is refused; so is one in another thread's room", () => {
    // proves: threads/rooms/overview.8, threads/rooms/overview.11
    const { r } = roomsWorld();
    expect(() => r.publish(BINANCE, "market.binance.x.quote", bars(1), at(1))).toThrow(RoomRefused);
    expect(() => r.publish(BINANCE, "data.noaa.rainfall.miami", bars(1), at(1))).toThrow(/didn't declare/);
  });

  test("an item that doesn't fit the room's schema is refused, and nothing is delivered", async () => {
    // proves: threads/rooms/overview.8
    const { r } = roomsWorld();
    expect(() => r.publish(BINANCE, SOL, [...bars(2), { open: 1 }], at(2))).toThrow(/item 1 of .* doesn't fit the room's schema/);
    expect(r.newest(SOL)).toBeNull();
  });

  test("a body that isn't a list, or a message with no time, is refused", () => {
    // proves: threads/rooms/overview.1
    const { r } = roomsWorld();
    expect(() => r.publish(BINANCE, SOL, { time: 1, close: 1 } as never, at(1))).toThrow(/isn't a list/);
    expect(() => r.publish(BINANCE, SOL, bars(1), {} as never)).toThrow(/time/);
    expect(r.newest(SOL)).toBeNull();
  });

  test("a topic's item that doesn't fit the topic's schema is refused at publish, and nothing is delivered", () => {
    // proves: threads/rooms/overview.8, threads/rooms/overview.13
    const news = Manifest.parse({ name: "news", version: "1.0.0", author: "t", hosts: [], permissions: [], capabilities: { data: { topics: [{ name: "news-eth", history_days: 0, body: { type: "object", properties: { score: { type: "number" } }, required: ["score"] } }] } } });
    const declared: Declared[] = impliedRooms(news).map((x) => ({ thread: "news", pattern: x.pattern, check: x.check }));
    const r = createRooms({ declared: () => declared, log: () => {}, onWanted: () => {} });
    const NEWS = { thread: "news", orb: 0, source: "news@1.0.0" };
    r.publish(NEWS, "data.news.news-eth", [{ score: 0.4 }], at(1));
    expect(() => r.publish(NEWS, "data.news.news-eth", [{ score: "high" }, { score: 0.4 }], at(2))).toThrow(/doesn't fit the room's schema/);
    expect(() => r.publish(NEWS, "data.news.news-eth", [{}], at(3))).toThrow(/doesn't fit the room's schema/);
    expect(body(r.newest("data.news.news-eth"))).toEqual([{ score: 0.4 }]);
  });

  test("rooms are scoped by instanceId, so two instances publishing the same room name never meet", async () => {
    // proves: threads/rooms/overview.9
    const { r } = roomsWorld();
    const got1: unknown[] = [];
    const got2: unknown[] = [];
    r.subscribe("orders.binance.report", { last: 1, who: "host", instanceId: 101 }, (m) => void got1.push(body(m)));
    r.subscribe("orders.binance.report", { last: 1, who: "host", instanceId: 202 }, (m) => void got2.push(body(m)));
    const m1 = r.publish({ ...BINANCE, instanceId: 101 }, "orders.binance.report", [{ id: "a" }], at(1));
    const m2 = r.publish({ ...BINANCE, instanceId: 202 }, "orders.binance.report", [{ id: "b" }], at(2));
    expect(m1.room).toBe("orders.binance.report");
    expect(m2.room).toBe("orders.binance.report");
    await r.drain();
    expect(got1).toEqual([[{ id: "a" }]]);
    expect(got2).toEqual([[{ id: "b" }]]);
  });

  test("the room's instance is told its rooms with listeners, and the longest last each, with no cap", () => {
    // proves: threads/rooms/overview.5
    const { r, wanted } = roomsWorld();
    const off = r.subscribe("data.noaa.rainfall.miami", { last: 50, who: "host", instanceId: 42 }, () => {});
    r.subscribe("data.noaa.rainfall.miami", { last: 10, who: "host", instanceId: 42 }, () => {});
    r.subscribe("data.noaa.rainfall.nyc", { last: 9000, who: "host", instanceId: 42 }, () => {});
    expect(r.wanted(42)).toEqual([{ room: "data.noaa.rainfall.miami", last: 50 }, { room: "data.noaa.rainfall.nyc", last: 9000 }]);
    off();
    expect(wanted.at(-1)).toEqual({ instanceId: 42, wanted: [{ room: "data.noaa.rainfall.miami", last: 10 }, { room: "data.noaa.rainfall.nyc", last: 9000 }] });
    expect(() => r.subscribe("data.nobody.x", { last: 1, who: "host" }, () => {})).toThrow(/nobody declares/);
  });

  test("a listener names last, a whole number from 1, with no default", () => {
    // proves: threads/rooms/overview.5
    const { r } = roomsWorld();
    for (const last of [0, -1, 1.5, undefined]) expect(() => r.subscribe(SOL, { last: last as number, who: "host" }, () => {})).toThrow(/last/);
  });

  test("a listener that names more than the thread publishes gets what it publishes: no refusal, no error", async () => {
    // proves: threads/rooms/overview.5
    const { r, events } = roomsWorld();
    const got: unknown[] = [];
    r.subscribe(SOL, { last: 50, who: "host" }, (m) => void got.push(m));
    r.publish(BINANCE, SOL, bars(3, 2, 1), at(3));
    await r.drain();
    expect(got.map((m) => body(m as RoomMessage))).toEqual([bars(3, 2, 1)]);
    expect(got.some((m) => "error" in (m as object))).toBe(false);
    expect(events).toEqual([]);
  });

  test("a room that can't publish sends an error in place of its list", async () => {
    const { r } = roomsWorld();
    const got: unknown[] = [];
    r.subscribe(SOL, { last: 1, who: "host" }, (m) => void got.push(m));
    r.publishError(BINANCE, SOL, { kind: "venue_down", message: "binance is down" });
    await r.drain();
    expect(got).toEqual([expect.objectContaining({ room: SOL, error: { kind: "venue_down", message: "binance is down" } })]);
  });

  test("a slow listener gets the newest list, not every one: the list holds the recent items", async () => {
    // proves: threads/rooms/overview.3
    const { r } = roomsWorld();
    let open!: () => void;
    const gate = new Promise<void>((done) => (open = done));
    const got: unknown[] = [];
    r.subscribe(SOL, { last: 3, who: "host" }, async (m) => {
      await gate;
      got.push(body(m));
    });
    for (let n = 1; n <= 4; n++) r.publish(BINANCE, SOL, bars(n + 1, n), at(n + 1));
    open();
    await Bun.sleep(5);
    await r.drain();
    expect(got).toEqual([bars(2, 1), bars(5, 4)]);
  });

  test("publishes remain ordered when the clock repeats or moves backward", async () => {
    // proves: threads/rooms/overview.3, threads/rooms/overview.7
    let now = 10;
    const { r } = roomsWorld({ now: () => now });
    const got: unknown[] = [];
    r.subscribe(SOL, { last: 1, who: "host" }, (m) => void got.push(body(m)));
    const first = r.publish(BINANCE, SOL, bars(1), at(1));
    await r.drain();
    const second = r.publish(BINANCE, SOL, bars(2), at(2));
    await r.drain();
    now = 9;
    const third = r.publish(BINANCE, SOL, bars(3), at(3));
    await r.drain();
    const joined: unknown[] = [];
    r.subscribe(SOL, { last: 1, who: "host" }, (m) => void joined.push(body(m)));
    await r.drain();
    expect([first.sent, second.sent, third.sent]).toEqual([10, 11, 12]);
    expect(got).toEqual([bars(1), bars(2), bars(3)]);
    expect(joined).toEqual([bars(3)]);
  });
});

describe("call", () => {
  const sma: ToolSpec = { thread: "indicators", name: "sma", input: (v) => (typeof v === "object" && v !== null && "period" in v ? null : "needs period"), output: (v) => (typeof v === "number" ? null : "a number"), movesMoney: false, pure: true };
  const trade: ToolSpec = { thread: "binance", name: "trade", input: () => null, output: () => null, movesMoney: true, pure: false };
  const TARGET = { kind: "instance" as const, instanceId: 7, sectorId: 1, thread: "indicators", releaseHash: "h", orbId: 7 };
  const THREAD = { host: true as const, target: TARGET };

  function toolsWorld(deliver: (t: ToolSpec, target: import("../../src/infrastructure/tools").CallTarget, input: unknown) => Promise<Delivered>, o: { now?: () => number } = {}) {
    const delivered: unknown[] = [];
    const events: string[] = [];
    const gates = createGates({ onPaper: () => false, log: (e) => void events.push(e), ...o });
    const t = createTools({
      tool: (name) => ({ "indicators.sma": sma, "binance.trade": trade })[name] ?? null,
      deliver: (tool, target, input) => {
        delivered.push(input);
        return deliver(tool, target, input);
      },
      gates,
      log: (e) => void events.push(e),
      ...o,
    });
    return { t, gates, delivered, events };
  }

  test("the input is checked before it is delivered, and the output after: `invalid`", async () => {
    // proves: threads/errors.1
    const { t, delivered } = toolsWorld(async () => ({ output: "not a number" }));
    await expect(t.call("indicators.sma", { values: [1] }, THREAD)).rejects.toMatchObject({ error: { kind: "invalid" } });
    expect(delivered).toEqual([]);
    await expect(t.call("indicators.sma", { period: 2 }, THREAD)).rejects.toMatchObject({ error: { kind: "invalid", message: expect.stringContaining("output") } });
  });

  test("the caller is checked: only the door calls a tool that moves money", async () => {
    // proves: threads/rooms/overview.11
    const { t } = toolsWorld(async () => ({ output: 1 }));
    await expect(t.call("binance.trade", {}, THREAD)).rejects.toThrow(/only the door/);
    await expect(t.call("binance.trade", {}, { door: true, target: TARGET })).resolves.toBe(1);
    await expect(t.call("nobody.tool", {}, { door: true, target: TARGET })).rejects.toThrow(/no tool/);
    expect(await t.call("indicators.sma", { period: 2 }, THREAD)).toBe(1);
  });

  test("many jobs in one call are each checked, and answered in the same order", async () => {
    // proves: threads/tools/overview.3
    const { t } = toolsWorld(async (_t, _o, input) => ({ output: { jobs: (input as { jobs: { period: number }[] }).jobs.map((j) => j.period * 10) } }));
    expect(await t.call("indicators.sma", { jobs: [{ period: 2 }, { period: 3 }] }, THREAD)).toEqual({ jobs: [20, 30] });
    await expect(t.call("indicators.sma", { jobs: [{ period: 2 }, { nope: 1 }] }, THREAD)).rejects.toMatchObject({ error: { kind: "invalid", message: expect.stringContaining("job 1") } });
    const short = toolsWorld(async () => ({ output: { jobs: [1] } }));
    await expect(short.t.call("indicators.sma", { jobs: [{ period: 2 }, { period: 3 }] }, THREAD)).rejects.toMatchObject({ error: { kind: "invalid" } });
    const oneFailed = toolsWorld(async () => ({ output: { jobs: [1, { error: { kind: "refused", message: "no such period" } }] } }));
    expect(await oneFailed.t.call("indicators.sma", { jobs: [{ period: 2 }, { period: 3 }] }, THREAD)).toEqual({ jobs: [1, { error: { kind: "refused", message: "no such period" } }] });
  });

  test("a tool past its deadline gives `timeout`", async () => {
    // proves: threads/tools/overview.6, threads/errors.1
    const { t } = toolsWorld(() => new Promise(() => {}));
    await expect(t.call("indicators.sma", { period: 2 }, THREAD, { deadlineMs: 20 })).rejects.toMatchObject({ error: { kind: "timeout" } });
  });

  test("a thread's own error comes back in the one shape; anything else counts as the thread failing", async () => {
    // proves: threads/errors.1
    const said = toolsWorld(async () => ({ error: { kind: "venue_down", message: "down" } }));
    await expect(said.t.call("indicators.sma", { period: 2 }, THREAD)).rejects.toMatchObject({ error: { kind: "venue_down", message: "down" } });
    const lied = toolsWorld(async () => ({ error: { kind: "timeout", message: "a thread can't say this" } }));
    await expect(lied.t.call("indicators.sma", { period: 2 }, THREAD)).rejects.toMatchObject({ error: { kind: "invalid" } });
  });

  test("a job answered `rate_limited` shuts the gate too: the next routine read doesn't reach the thread", async () => {
    // proves: threads/errors.7
    const now = 1_000_000;
    const { t, gates, delivered } = toolsWorld(async () => ({ output: { jobs: [20, { error: { kind: "rate_limited", message: "wait", retry_after_ms: 60_000 } }] } }), { now: () => now });
    await t.call("indicators.sma", { jobs: [{ period: 2 }, { period: 3 }] }, THREAD);
    expect(gates.shut({ thread: "indicators", orb_id: 7 })).toMatchObject({ until: now + 60_000 });
    await expect(t.call("indicators.sma", { period: 2 }, THREAD)).rejects.toMatchObject({ error: { kind: "rate_limited" } });
    expect(delivered).toHaveLength(1);
  });

  test("a `rate_limited` answer shuts the gate on `call`: routine reads wait without reaching the thread, money still goes", async () => {
    // proves: threads/errors.7, threads/errors.8
    let now = 1_000_000;
    let say: Delivered = { error: { kind: "rate_limited", message: "wait", retry_after_ms: 5_000 } };
    const { t, gates, delivered } = toolsWorld(async () => say, { now: () => now });
    await expect(t.call("indicators.sma", { period: 2 }, THREAD)).rejects.toMatchObject({ error: { kind: "rate_limited" } });
    expect(gates.shut({ thread: "indicators", orb_id: 7 })).toMatchObject({ until: now + 5_000 });
    expect(delivered).toHaveLength(1);
    await expect(t.call("indicators.sma", { period: 2 }, THREAD)).rejects.toMatchObject({ error: { kind: "rate_limited", retry_after_ms: 5_000 } });
    expect(delivered).toHaveLength(1);
    // An urgent read still goes.
    say = { output: 1 };
    expect(await t.call("indicators.sma", { period: 2 }, THREAD, { urgent: true })).toBe(1);
    // A venue that gave no wait: 1 s, doubling.
    const g = createGates({ onPaper: () => false, log: () => {}, now: () => now });
    g.shutFor({ thread: "x", orb_id: 1 });
    expect(g.shut({ thread: "x", orb_id: 1 })?.waitMs).toBe(1_000);
    g.shutFor({ thread: "x", orb_id: 1 });
    expect(g.shut({ thread: "x", orb_id: 1 })?.waitMs).toBe(2_000);
    // After the wait, an answer opens it.
    now += 10_000;
    say = { output: 2 };
    expect(await t.call("indicators.sma", { period: 2 }, THREAD)).toBe(2);
    expect(gates.since({ thread: "indicators", orb_id: 7 })).toBeUndefined();
  });
});

describe("clock rooms", () => {
  function clockWorld(start: number) {
    let now = start;
    const { r } = roomsWorld({ now: () => now });
    const clock = startClockRooms({ rooms: r, tickMs: 60_000, now: () => now });
    return { r, clock, at: (t: number) => (now = t), stop: clock.stop };
  }

  test("a clock.5s message lands on a whole multiple of 5 seconds, and late, keeps its boundary", async () => {
    // proves: threads/rooms/clock.6, threads/rooms/clock.9
    const w = clockWorld(1_793_109_601_234);
    const got: RoomMessage[] = [];
    w.r.subscribe("clock.5s", { last: 3, who: "host" }, (m) => void got.push(m));
    w.clock.tick(); // joined: starts at its next boundary
    w.at(1_793_109_605_900); // 0.9 s late
    w.clock.tick();
    w.stop();
    await w.r.drain();
    expect(got[0]).toMatchObject({ time: 1_793_109_605_000 });
    expect(body(got[0])).toEqual([{ interval: "5s", time: 1_793_109_605_000 }]);
  });

  test("a message holds the room's recent ticks, newest first; a listener that was away sees the newest list", async () => {
    // proves: threads/rooms/clock.8, threads/rooms/clock.5
    const w = clockWorld(1_000_000_000_000);
    const got: number[][] = [];
    w.r.subscribe("clock.1s", { last: 4, who: "host" }, (m) => void got.push(((body(m) ?? []) as { time: number }[]).map((x) => x.time - 1_000_000_000_000)));
    w.clock.tick();
    for (const t of [1_000_000_001_000, 1_000_000_002_000, 1_000_000_005_500]) {
      w.at(t);
      w.clock.tick();
      await w.r.drain();
    }
    w.stop();
    expect(got).toEqual([[1000], [2000, 1000], [5000, 4000, 3000, 2000]]);
  });

  test("only intervals a listener names are published; 1s is the shortest", () => {
    // proves: threads/rooms/clock.7
    const w = clockWorld(0);
    w.clock.tick();
    w.at(10_000);
    w.clock.tick();
    w.stop();
    expect(w.r.newest("clock.1s")).toBeNull();
    expect(clockMs("1s")).toBe(1000);
    expect(clockMs("500ms")).toBeNull();
    expect(clockMs("0s")).toBeNull();
    expect(clockFor(100)).toBe("clock.1s");
    expect(clockFor(5000)).toBe("clock.5s");
  });
});

describe("what the host keeps", () => {
  test("a migration drops bus_log: the host keeps no history", () => {
    // proves: threads/rooms/overview.10
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'bus_log'").get()).toBeNull();
  });

  test("a socket left by an earlier run is gone after start", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agentix-sock-"));
    const folder = socketFolder(dataDir);
    writeFileSync(join(folder, "old-worker.sock"), "");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const sb = createSandboxes({ dataDir, db: () => db, log: () => {} });
    await sb.reapOrphans(); // what the host runs at start
    // The whole folder goes, socket files with it: a folder with nothing in it would just be the next leftover.
    expect(existsSync(folder)).toBe(false);
  });
});

describe("the host's money rooms on a paper orb", () => {
  test("an order report the paper venue publishes as the host is checked against the room's schema", () => {
    // proves: threads/rooms/overview.8
    const { r } = roomsWorld();
    expect(() => r.publish({ thread: "host", instanceId: 7, orb: 7, source: "host" }, "orders.paper-net.report", [{ rubbish: true }], at(1))).toThrow(/doesn't fit the room's schema/);
    expect(r.newest("orders.paper-net.report", 7)).toBeNull();
  });

  test("order-report room replays newest-first reports oldest-first", () => {
    // proves: threads/rooms/orders-report.1, threads/rooms/overview.3
    const { r } = roomsWorld();
    const applied: string[] = [];
    r.watch("orders.{thread}.report", { name: "the door" }, (msg) => {
      if ("body" in msg) for (const report of [...msg.body].reverse()) applied.push((report as { action_id: string }).action_id);
    });
    const rep = (action_id: string, ms: number) => ({
      action_id,
      state: "resting",
      at: ms,
    });
    r.publish({ thread: "host", instanceId: 7, orb: 7, source: "host" }, "orders.paper-net.report", [rep("act-2", 2000), rep("act-1", 1000)], at(2));
    expect(applied).toEqual(["act-1", "act-2"]);
  });

  test("capabilities imply namespaced account rooms, mark/funding rooms, and dotted/param data topics", () => {
    const perp = Manifest.parse({
      name: "perp-dex",
      version: "1.0.0",
      author: "t",
      network: { id: "perp-net", custody: "thread" },
      account: "Trades spot and reads account statements.",
      hosts: [],
      permissions: [],
      capabilities: {
        simulated: true,
        instruments: { kinds: ["spot", "perp"] },
        market_data: { quotes: true, marks: true, funding: true },
        trade: { spot: { order_types: ["market"] } },
        statement: {},
        data: {
          topics: [
            { name: "rainfall.{city}", history_days: 0, body: { type: "object" } },
            { name: "scores.v2", history_days: 0, body: { type: "object" } },
          ],
        },
      },
    });
    const patterns = impliedRooms(perp).map((x) => x.pattern);
    expect(patterns).toContain("market.perp-dex.{assets}.mark");
    expect(patterns).toContain("market.perp-dex.{assets}.funding");
    expect(patterns).toContain("orders.perp-dex.report");
    expect(patterns).toContain("statement.perp-dex");
    expect(patterns).toContain("data.perp-dex.rainfall.{city}");
    expect(patterns).toContain("data.perp-dex.scores.v2");
  });
});

test("merged bar lists deliver every unseen bar in chronological order", async () => {
  // proves: threads/rooms/bar.1, threads/rooms/overview.3
  const { unseenRoomBars } = await import("../../src/infrastructure/rooms");
  const bar = (time: number) => ({ time, open: time, high: time, low: time, close: time, volume: 1 });
  expect(unseenRoomBars([bar(3), bar(2), bar(1)], 1).map((b: { time: number }) => b.time)).toEqual([2, 3]);
  expect(unseenRoomBars([bar(3), bar(2)], 3)).toEqual([]);
});
