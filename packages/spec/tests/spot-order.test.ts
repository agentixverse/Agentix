// Spec: docs/reference/modes/spot/overview.mdx and its order types. The examples on those pages are the
// tests, as CommonMark's spec examples are its test suite: every JSON example must fit the schema the
// page names, and every case in cases/spot-order.json must fit or be refused as it says.
// proves: modes/spot/overview.1, conventions.5, conventions.6
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { REFERENCE } from "./rules";

const SCHEMA = z.fromJSONSchema(JSON.parse(readFileSync(join(import.meta.dir, "../schemas/spot.order.schema.json"), "utf8")));
const fits = (order: unknown) => SCHEMA.safeParse(order).success;

/** Every ```json block on the spot pages that is a spot order. */
function examples(): { page: string; order: unknown }[] {
  const out: { page: string; order: unknown }[] = [];
  for (const file of new Glob("modes/spot/**/*.mdx").scanSync(REFERENCE)) {
    for (const m of readFileSync(join(REFERENCE, file), "utf8").matchAll(/```json\n([\s\S]*?)```/g)) {
      const value = JSON.parse(m[1]!);
      if (value && typeof value === "object" && "spot" in value) out.push({ page: file, order: value });
    }
  }
  return out;
}

describe("the spot order", () => {
  const found = examples();

  test("the pages hold examples to check", () => {
    expect(found.length).toBeGreaterThanOrEqual(8);
  });

  for (const { page, order } of found) {
    test(`the example on ${page} fits the schema`, () => {
      expect(SCHEMA.safeParse(order).error?.issues ?? []).toEqual([]);
    });
  }

  const cases = JSON.parse(readFileSync(join(import.meta.dir, "../cases/spot-order.json"), "utf8")) as { name: string; order: unknown; fits: boolean }[];
  for (const c of cases) {
    test(`${c.name}: ${c.fits ? "fits" : "refused"}`, () => {
      expect(fits(c.order)).toBe(c.fits);
    });
  }
});
