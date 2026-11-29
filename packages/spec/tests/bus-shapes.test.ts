// Spec: docs/reference/threads/. The bus's shapes, held by their committed JSON Schema files, read by
// a real validator (ajv, draft 2020-12), as a host in another language would read them.
// proves: threads/errors.1, threads/rooms/overview.1, threads/manifest.3
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { CONTENT, Entry, TradeInput } from "../index";

const ajv = new Ajv2020({ strict: false, allErrors: true });
const read = (id: string) => ajv.getSchema(`${id}.schema.json`) ?? ajv.compile(JSON.parse(readFileSync(join(import.meta.dir, `../schemas/${id}.schema.json`), "utf8")));
const fits = (id: string, value: unknown) => read(id)(value) === true;
const money = { amount: "1500000", asset: "erc20:usdc", decimals: 6 };

describe("an error", () => {
  test("each of the six kinds fits", () => {
    for (const kind of ["rate_limited", "unauthorized", "venue_down", "refused", "invalid", "timeout"]) expect(fits("error", { error: { kind, message: "x" } })).toBe(true);
  });
  test("a kind outside the list is refused", () => expect(fits("error", { error: { kind: "busy", message: "x" } })).toBe(false));
});

describe("a message", () => {
  const head = { room: "market.binance.x.bar.1m", source: "binance@1.2.0", sent: 1793106000000, time: 1793106000000 };
  const bar = { time: 1793106000000, open: 1, high: 2, low: 1, close: 2, volume: 3 };
  test("a body that is a list, newest first, fits", () => expect(fits("message", { ...head, body: [bar, { ...bar, time: 1793105940000 }] })).toBe(true));
  test("an empty list fits", () => expect(fits("message", { ...head, body: [] })).toBe(true));
  test("visible_at may be given where it differs", () => expect(fits("message", { ...head, visible_at: 1793106000500, body: [bar] })).toBe(true));
  test("a body that isn't a list is refused", () => expect(fits("message", { ...head, body: bar })).toBe(false));
  test("a message with no time is refused", () => expect(fits("message", { room: head.room, source: head.source, sent: head.sent, body: [bar] })).toBe(false));
  test("the old items with ids are refused", () => expect(fits("message", { ...head, items: [{ id: "1", time: 1, body: bar }] })).toBe(false));
  test("an error fits", () => expect(fits("message", { room: head.room, source: head.source, sent: head.sent, error: { kind: "venue_down", message: "x" } })).toBe(true));
  test("a body and an error together are refused", () => expect(fits("message", { ...head, body: [], error: { kind: "venue_down", message: "x" } })).toBe(false));
});

describe("the shipped rooms' items", () => {
  test("a bar carries its open time", () => expect(fits("room.bar", { time: 1, open: 1, high: 2, low: 1, close: 2, volume: 3 })).toBe(true));
  test("a bar with no time is refused", () => expect(fits("room.bar", { open: 1, high: 2, low: 1, close: 2, volume: 3 })).toBe(false));
  test("a clock tick carries its time", () => expect(fits("room.clock", { interval: "5s", time: 1 })).toBe(true));
  test("a clock tick with no time is refused", () => expect(fits("room.clock", { interval: "5s" })).toBe(false));
});

describe("a manifest", () => {
  const m = { name: "rain", version: "1.0.0", author: "me", hosts: [], permissions: [] };
  test("a room with a body fits", () => expect(fits("manifest", { ...m, rooms: { "data.rain.miami": { body: { type: "object" } } } })).toBe(true));
  test("a room with no body is refused", () => expect(fits("manifest", { ...m, rooms: { "data.rain.miami": { history: "rain_history" } } })).toBe(false));
  test("a room's max is gone: the thread decides how many it publishes", () => expect(fits("manifest", { ...m, rooms: { "data.rain.miami": { body: { type: "object" }, max: 500 } } })).toBe(false));
});

describe("tools", () => {
  test("a statement's balances are money", () => expect(fits("tool.statement.output", { as_of: 1, balances: [money] })).toBe(true));
  test("a trade carries the spot order", () =>
    expect(fits("tool.trade.input", { action_id: "a1", spot: { assets: ["binance:SOL", "binance:USDT"], side: "buy", type: "market", qty: { amount: "1", asset: "binance:SOL", decimals: 9 } } })).toBe(true));
  test("held sizes a spot sell and is refused for a buy", () => {
    const order = { assets: ["binance:SOL", "binance:USDT"], qty: "held" };
    for (const fields of [{ type: "market" }, { type: "limit", price: "100" }, { type: "stop_loss", trigger_price: "90" }]) {
      const sell = { action_id: "a1", spot: { ...order, ...fields, side: "sell" } };
      const buy = { ...sell, spot: { ...sell.spot, side: "buy" } };
      expect(fits("tool.trade.input", sell)).toBe(true);
      expect(fits("tool.trade.input", buy)).toBe(false);
      expect(TradeInput.safeParse(sell).success).toBe(true);
      expect(TradeInput.safeParse(buy).success).toBe(false);
    }
  });
  test("an action id over 32 characters is refused", () => expect(fits("tool.status.input", { action_id: "x".repeat(33) })).toBe(false));
});

// proves: threads/rooms/journal.5
test("block.failed has the same content schema in the room and its own file", () => {
  // proves: threads/rooms/journal.5
  const room = JSON.parse(readFileSync(join(import.meta.dir, "../schemas/room.journal.schema.json"), "utf8"));
  const own = JSON.parse(readFileSync(join(import.meta.dir, "../schemas/journal.block-failed.schema.json"), "utf8"));
  const branch = room.anyOf.find((b: any) => b.properties?.type?.const === "block.failed");
  expect(branch.properties.content).toEqual(own.properties.content);
});

test("block.failed carries the values it read and optional title and directions", () => {
  const head = { id: 1, sector_id: 1, mission_id: 7, deployment_id: null, seq: 3, at: 1, visible_at: 1, by: { kind: "composer" }, cause: null, type: "block.failed" };
  const content = { block: "1.2", error: { kind: "error", message: "failed" }, to: "scout" };
  expect(fits("journal.block-failed", { ...head, content: { ...content, values: {}, title: "title", directions: "directions" } })).toBe(true);
  expect(fits("journal.block-failed", { ...head, content })).toBe(false);
});

describe("a journal entry", () => {
  const head = { id: 1, sector_id: 1, mission_id: 7, deployment_id: null, seq: 3, at: 1, visible_at: 1, by: { kind: "user" }, cause: null };
  test("feedback with a rating fits", () => expect(Entry.safeParse({ ...head, type: "user.feedback", content: { about: 2, rating: "up", comment: null } }).success).toBe(true));
  test("a type's content of another type is refused", () => expect(Entry.safeParse({ ...head, type: "chat", content: { about: 2, rating: "up", comment: null } }).success).toBe(false));
  test("a writer outside the page's list is refused", () => expect(Entry.safeParse({ ...head, by: { kind: "reflex" }, type: "chat", content: { text: "hi" } }).success).toBe(false));
});

// Every entry type the journal page names has a shape. Reads the page's type tables, so a type added to
// the page and not to the shape fails here by itself.
// proves: threads/rooms/journal.5
describe("the journal page's types", () => {
  const page = readFileSync(join(import.meta.dir, "../../../docs/reference/threads/rooms/journal.mdx"), "utf8");
  const named = new Set<string>();
  let column = -1;
  for (const line of page.slice(page.indexOf("### Entry types in a mission's journal"), page.indexOf("## Rules")).split("\n")) {
    if (!line.startsWith("|")) { column = -1; continue; }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (column === -1) { column = cells.findIndex((c) => c === "Types" || c === "Type"); continue; }
    if (/^-+$/.test(cells[0]!)) continue;
    for (const m of (cells[column] ?? "").matchAll(/`([a-z_]+(?:\.[a-z_]+)*)`/g)) named.add(m[1]!);
  }
  test("the tables name types", () => expect(named.size).toBeGreaterThan(50));
  // proves: threads/rooms/journal.5
  test("each type built in 6.7a has a content shape", () => {
    // template.*, checkin.due, user.answered, expectation.* are host-written (7.2b + 9.5 + 8.2a)
    expect([...named].filter((t) => !(t in CONTENT))).toEqual([]);
  });
});

describe("journal entries, after the master's check", () => {
  const head = { id: 1, sector_id: 1, mission_id: 7, deployment_id: null, seq: 3, at: 1, visible_at: 1, by: { kind: "scout" }, cause: null };
  test("scout.failed fits", () => expect(Entry.safeParse({ ...head, type: "scout.failed", content: { reason: "the model timed out" } }).success).toBe(true));
  test("feedback with neither a rating nor a comment is refused", () =>
    expect(Entry.safeParse({ ...head, by: { kind: "user" }, type: "user.feedback", content: { about: 2, rating: null, comment: null } }).success).toBe(false));
  test("chat carries no mission in its content", () =>
    expect(Entry.safeParse({ ...head, by: { kind: "user" }, type: "chat", content: { mission_id: 7, text: "hi" } }).success).toBe(false));
  test("a thread's own type fits", () => expect(Entry.safeParse({ ...head, by: { kind: "thread", id: "cryptonews" }, type: "cryptonews.headline", content: { title: "x" } }).success).toBe(true));
  test("a thread's own type with no thread named is refused", () => expect(Entry.safeParse({ ...head, by: { kind: "thread" }, type: "cryptonews.headline", content: { title: "x" } }).success).toBe(false));
  test("a misspelt built-in type from the host is refused", () => expect(Entry.safeParse({ ...head, by: { kind: "host" }, type: "mission.strated", content: {} }).success).toBe(false));
  test("a retired manager.said from the scout is refused", () => expect(Entry.safeParse({ ...head, type: "manager.said", content: { text: "x" } }).success).toBe(false));
  test("a retired scout.decided from the scout is refused", () => expect(Entry.safeParse({ ...head, type: "scout.decided", content: { text: "x" } }).success).toBe(false));
  test("a thread's type written by the door is refused", () => expect(Entry.safeParse({ ...head, by: { kind: "door" }, type: "cryptonews.headline", content: { title: "x" } }).success).toBe(false));
  test("a thread's own type can't take a built-in name", () =>
    expect(Entry.safeParse({ ...head, by: { kind: "thread" }, type: "fill.not_applied", content: { anything: 1 } }).success).toBe(false));
});
