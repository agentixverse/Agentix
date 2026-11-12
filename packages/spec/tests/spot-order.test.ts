// Spec: docs/reference/modes/spot/overview.mdx#the-order. Every case in cases/spot-order.json must
// fit the schema or be refused, as it says. The page's own examples are checked by examples.test.ts.
// proves: modes/spot/overview.1
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";

const SCHEMA = new Ajv2020({ strict: false, allErrors: true }).compile(JSON.parse(readFileSync(join(import.meta.dir, "../schemas/spot.order.schema.json"), "utf8")));
const fits = (order: unknown) => SCHEMA(order) === true;

describe("the spot order's cases", () => {
  const cases = JSON.parse(readFileSync(join(import.meta.dir, "../cases/spot-order.json"), "utf8")) as { name: string; order: unknown; fits: boolean }[];
  for (const c of cases) {
    test(`${c.name}: ${c.fits ? "fits" : "refused"}`, () => {
      expect(fits(c.order)).toBe(c.fits);
    });
  }
});
