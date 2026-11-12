// Spec: docs/reference/threads/. The bus's shapes, held by their committed JSON Schema files, read by
// a real validator (ajv, draft 2020-12), as a host in another language would read them.
// proves: threads/errors.1, threads/rooms/overview.1, threads/manifest.3
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { CONTENT } from "../shapes/journal";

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
  const head = { room: "market.binance.x.bar.1m", source: "binance@1.2.0", sent: 1793106000000 };
  test("a list of items fits", () => expect(fits("message", { ...head, items: [{ id: "1", time: 1793106000000, body: {} }] })).toBe(true));
  test("an error fits", () => expect(fits("message", { ...head, error: { kind: "venue_down", message: "x" } })).toBe(true));
  test("items and an error together are refused", () => expect(fits("message", { ...head, items: [], error: { kind: "venue_down", message: "x" } })).toBe(false));
  test("an item may leave out visible_at", () => expect(fits("item", { id: "a", time: 1, body: null })).toBe(true));
});

describe("a manifest", () => {
  const m = { name: "rain", version: "1.0.0", author: "me", hosts: [], permissions: [] };
  test("a room with a body fits", () => expect(fits("manifest", { ...m, rooms: { "data.rain.miami": { body: { type: "object" }, max: 500 } } })).toBe(true));
  test("a room with no body is refused", () => expect(fits("manifest", { ...m, rooms: { "data.rain.miami": { max: 500 } } })).toBe(false));
});

describe("tools", () => {
  test("a statement's balances are money", () => expect(fits("tool.statement.output", { as_of: 1, balances: [money] })).toBe(true));
  test("a trade carries the spot order", () =>
    expect(fits("tool.trade.input", { action_id: "a1", spot: { assets: ["binance:SOL", "binance:USDT"], side: "buy", type: "market", qty: { amount: "1", asset: "binance:SOL", decimals: 9 } } })).toBe(true));
  test("an action id over 32 characters is refused", () => expect(fits("tool.status.input", { action_id: "x".repeat(33) })).toBe(false));
});

describe("a journal entry", () => {
  const head = { id: 1, sector_id: 1, mission_id: 7, deployment_id: null, seq: 3, at: 1, visible_at: 1, by: { kind: "user" }, cause: null };
  test("feedback with a rating fits", () => expect(fits("room.journal", { ...head, type: "user.feedback", content: { about: 2, rating: "up", comment: null } })).toBe(true));
  test("a type's content of another type is refused", () => expect(fits("room.journal", { ...head, type: "chat", content: { about: 2, rating: "up", comment: null } })).toBe(false));
  test("a writer outside the page's list is refused", () => expect(fits("room.journal", { ...head, by: { kind: "reflex" }, type: "chat", content: { text: "hi" } })).toBe(false));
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
  test("each has a content shape", () => expect([...named].filter((t) => !(t in CONTENT))).toEqual([]));
});

describe("journal entries, after the master's check", () => {
  const head = { id: 1, sector_id: 1, mission_id: 7, deployment_id: null, seq: 3, at: 1, visible_at: 1, by: { kind: "scout" }, cause: null };
  test("scout.failed fits", () => expect(fits("room.journal", { ...head, type: "scout.failed", content: { reason: "the model timed out" } })).toBe(true));
  test("feedback with neither a rating nor a comment is refused", () =>
    expect(fits("room.journal", { ...head, by: { kind: "user" }, type: "user.feedback", content: { about: 2, rating: null, comment: null } })).toBe(false));
  test("chat carries no mission in its content", () =>
    expect(fits("room.journal", { ...head, by: { kind: "user" }, type: "chat", content: { mission_id: 7, text: "hi" } })).toBe(false));
  test("a thread's own type fits", () => expect(fits("room.journal", { ...head, by: { kind: "thread", id: "cryptonews" }, type: "cryptonews.headline", content: { title: "x" } })).toBe(true));
  test("a thread's own type with no thread named is refused", () => expect(fits("room.journal", { ...head, by: { kind: "thread" }, type: "cryptonews.headline", content: { title: "x" } })).toBe(false));
  test("a misspelt built-in type from the host is refused", () => expect(fits("room.journal", { ...head, by: { kind: "host" }, type: "mission.strated", content: {} })).toBe(false));
  test("a retired manager.said from the scout is refused", () => expect(fits("room.journal", { ...head, type: "manager.said", content: { text: "x" } })).toBe(false));
  test("a retired scout.decided from the scout is refused", () => expect(fits("room.journal", { ...head, type: "scout.decided", content: { text: "x" } })).toBe(false));
  test("a thread's type written by the door is refused", () => expect(fits("room.journal", { ...head, by: { kind: "door" }, type: "cryptonews.headline", content: { title: "x" } })).toBe(false));
  test("a thread's own type can't take a built-in name", () =>
    expect(fits("room.journal", { ...head, by: { kind: "thread" }, type: "fill.not_applied", content: { anything: 1 } })).toBe(false));
});
