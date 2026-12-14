// The rules this step moved from zod refines into the schemas, checked against the rules as HEAD wrote them. The
// reference below is HEAD's own refines, copied as they were, not the schema. Each combination of inputs must get
// the same verdict from the runtime as from HEAD's rule.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import { Instrument } from "../index";
import { contentOf } from "../runtime/journal";
import { readSchema, type Json } from "../runtime/load";
import { instanceOf } from "./samples";

const KINDS = ["spot", "perp", "future", "option", "pool", "outcome"] as const;
const has = (value: Json, key: string): boolean => value[key] !== undefined;

/** HEAD's three refines on an instrument (packages/spec/shapes/tools/instruments.ts, before this step). */
const headInstrument = (i: Json): boolean =>
  (!["future", "option", "outcome"].includes(i.kind as string) || has(i, "expiry")) &&
  (i.kind !== "perp" || !has(i, "expiry")) &&
  ((i.kind === "option") === (has(i, "strike") && has(i, "right")));

describe("an instrument's rules are HEAD's, for every kind and every presence of expiry, strike and right", () => {
  const root = readSchema("tool.instruments.output");
  const full = instanceOf((root.$defs as Json).instrument, root, "full") as Json;

  test("the runtime agrees with HEAD on all 48 combinations", () => {
    const mismatches: string[] = [];
    for (const kind of KINDS) {
      for (let mask = 0; mask < 8; mask++) {
        const instrument: Json = { ...full, kind };
        if (!(mask & 1)) delete instrument.expiry;
        if (!(mask & 2)) delete instrument.strike;
        if (!(mask & 4)) delete instrument.right;
        const runtime = Instrument.safeParse(instrument).success;
        if (runtime !== headInstrument(instrument)) mismatches.push(`${kind} mask ${mask}: runtime ${runtime}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  test("the reference accepts an option with all three, so the check can pass", () => {
    const option = { ...full, kind: "option", expiry: 1893456000000, strike: "100", right: "call" };
    expect(headInstrument(option)).toBe(true);
    expect(Instrument.safeParse(option).success).toBe(true);
  });
});

describe("user feedback needs a rating or a comment, as HEAD's refine did", () => {
  const feedback = contentOf("user.feedback");

  test("the runtime agrees with HEAD on all four combinations", () => {
    for (const rating of [null, "up"]) {
      for (const comment of [null, "x"]) {
        const head = rating !== null || comment !== null;
        expect({ rating, comment, runtime: feedback.safeParse({ about: 2, rating, comment }).success }).toEqual({ rating, comment, runtime: head });
      }
    }
  });
});
