// The runtime's own rules, each checked on the schema it touches. An `x-strip` object strips the keys it doesn't
// name; a looseObject keeps them; a strict object refuses them. The
// asset list is readonly at its top. The journal's groups partition its types. The schemas say what the runtime
// reads: every object declares whether it is open or closed.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { schemaIds } from "../generate/types";
import { AssetList, Block, DECIMAL, Depth, Instrument, KillEntry, KillScope, Money, NARRATIVE, SHAPES, Statement, UNWRITTEN, WRITTEN, CONTENT } from "../index";
import { contentOf } from "../runtime/journal";
import { readSchema, type Json } from "../runtime/load";
import { instanceOf } from "./samples";

const root = (id: string): Json => readSchema(id);

describe("the schemas convert, and serialize back to JSON Schema", () => {
  test("SHAPES holds every schema, by its id", () => {
    expect(Object.keys(SHAPES).sort()).toEqual(schemaIds());
  });

  test("every shape is a zod schema, and can be written back as JSON Schema", () => {
    for (const id of schemaIds()) expect(() => z.toJSONSchema(SHAPES[id]!, { target: "draft-2020-12" })).not.toThrow();
  });
});

describe("x-strip, loose and strict objects", () => {
  test("no schema marks an object x-strip: every closed object refuses an unknown key", () => {
    const marked: string[] = [];
    const walk = (n: unknown, id: string): void => {
      if (Array.isArray(n)) return n.forEach((x) => walk(x, id));
      if (n === null || typeof n !== "object") return;
      if ((n as Json)["x-strip"] !== undefined) marked.push(id);
      for (const v of Object.values(n as Json)) walk(v, id);
    };
    for (const id of schemaIds()) walk(root(id), id);
    expect([...new Set(marked)]).toEqual([]);
  });

  test("a quote with a key it doesn't name is refused, not stripped", () => {
    expect(SHAPES["room.quote"]!.safeParse({ bid: "1", ask: "2", as_of: 1, venue_note: "hi" }).success).toBe(false);
  });

  test("a looseObject keeps the keys it doesn't name", () => {
    const parsed = Statement.safeParse({ as_of: 1, balances: [], open_orders: [{ client_id: "a", more: 2 }] });
    expect(parsed.success).toBe(true);
    expect(((parsed.data as Json).open_orders as Json[])[0]!.more).toBe(2);
  });

  test("a strict object refuses the keys it doesn't name", () => {
    expect(KillEntry.safeParse({ id: "k", reason: "r", scope: { kind: "tradespace" }, level: "reduce", why: "w", extra: 1 }).success).toBe(false);
    expect(Money.safeParse({ amount: "1", asset: "binance:SOL", decimals: 9, extra: 1 }).success).toBe(false);
  });
});

describe("the kill's scope", () => {
  test("takes each of its three forms, and refuses the rest", () => {
    expect(KillScope.safeParse({ kind: "tradespace" }).success).toBe(true);
    expect(KillScope.safeParse({ kind: "sector", id: 1 }).success).toBe(true);
    expect(KillScope.safeParse({ kind: "release", hash: "h" }).success).toBe(true);
    expect(KillScope.safeParse({ kind: "sector" }).success).toBe(false);
    expect(KillScope.safeParse({ kind: "galaxy" }).success).toBe(false);
  });

  test("a kill entry takes one of them", () => {
    expect(KillEntry.safeParse({ id: "k", reason: "r", scope: { kind: "release", hash: "h" }, level: "freeze", why: "w" }).success).toBe(true);
  });
});

describe("the store's size", () => {
  const block = (keys: number) => ({
    type: "order",
    title: "buy",
    via: "venue",
    fields: { side: "buy", type: "market", qty: { cel: "size" } },
    keep: Object.fromEntries(Array.from({ length: keys }, (_, i) => [`k${i}`, "1"])),
  });

  test("keeps at most 64 values", () => {
    expect(Block.safeParse(block(0)).success).toBe(true);
    expect(Block.safeParse(block(64)).success).toBe(true);
    expect(Block.safeParse(block(65)).success).toBe(false);
  });
});

describe("values the code reads", () => {
  test("the asset list is readonly at its top, and a list of assets parses", () => {
    const list = AssetList.parse(["binance:SOL", ["binance:USDT"]]);
    expect(Object.isFrozen(list)).toBe(true);
  });

  test("a decimal is a string of digits with at most 18 places", () => {
    expect(DECIMAL.test("1.5")).toBe(true);
    expect(DECIMAL.test("1.0000000000000000001")).toBe(false);
    expect(DECIMAL.test("-1")).toBe(false);
  });

  test("the depth room takes its own shape", () => {
    const r = root("room.depth");
    expect(Depth.safeParse(instanceOf(r, r, "full")).success).toBe(true);
  });
});

describe("the journal's groups", () => {
  test("partition its types, and the content map holds each one", () => {
    const groups = [...Object.keys(NARRATIVE), ...Object.keys(WRITTEN), ...Object.keys(UNWRITTEN)];
    expect(new Set(groups).size).toBe(groups.length);
    expect(Object.keys(CONTENT).sort()).toEqual([...groups].sort());
  });

  test("user feedback needs a rating or a comment", () => {
    const feedback = contentOf("user.feedback");
    expect(feedback.safeParse({ about: 2, rating: "up", comment: null }).success).toBe(true);
    expect(feedback.safeParse({ about: 2, rating: null, comment: "x" }).success).toBe(true);
    expect(feedback.safeParse({ about: 2, rating: null, comment: null }).success).toBe(false);
  });
});

describe("an instrument's rules", () => {
  const r = root("tool.instruments.output");
  const full = instanceOf((r.$defs as Json).instrument, r, "full") as Json;
  // A base with neither strike nor right, nor expiry: each test adds the fields its kind needs.
  const { strike: _s, right: _r, expiry: _x, ...plain } = full;
  const EXPIRY = 1893456000000;

  test("an option needs its expiry, strike and right", () => {
    const option = { ...full, kind: "option", expiry: EXPIRY, strike: "100", right: "call" };
    const { expiry: _e, ...noExpiry } = option;
    expect(Instrument.safeParse(option).success).toBe(true);
    expect(Instrument.safeParse(noExpiry).success).toBe(false);
  });

  test("a perp takes no expiry", () => {
    expect(Instrument.safeParse({ ...plain, kind: "perp" }).success).toBe(true);
    expect(Instrument.safeParse({ ...plain, kind: "perp", expiry: EXPIRY }).success).toBe(false);
  });

  test("a future and an outcome need an expiry", () => {
    for (const kind of ["future", "outcome"]) {
      expect(Instrument.safeParse({ ...plain, kind, expiry: EXPIRY }).success).toBe(true);
      expect(Instrument.safeParse({ ...plain, kind }).success).toBe(false);
    }
  });
});

describe("every object says whether it is open or closed", () => {
  // A schema object that lists its properties names its `additionalProperties`, so the runtime never has to guess.
  const undeclared = (node: unknown, at: string, out: string[]): string[] => {
    if (Array.isArray(node)) return node.reduce<string[]>((acc, n, i) => undeclared(n, `${at}[${i}]`, acc), out);
    if (node === null || typeof node !== "object") return out;
    const o = node as Json;
    if (o.type === "object" && o.properties && !("additionalProperties" in o)) out.push(at);
    for (const [k, v] of Object.entries(o)) undeclared(v, `${at}/${k}`, out);
    return out;
  };
  test("no schema object with properties leaves additionalProperties out", () => {
    const missing = schemaIds().flatMap((id) => undeclared(root(id), id, []));
    expect(missing).toEqual([]);
  });
});
