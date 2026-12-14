import { describe, expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Range } from "../index";

const schemaPath = join(import.meta.dir, "../schemas/expectation.range.schema.json");
const casesPath = join(import.meta.dir, "../cases/expectations.json");

const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const cases = JSON.parse(readFileSync(casesPath, "utf8")) as {
  name: string;
  expect: Record<string, unknown>;
  refused_by?: string;
}[];

const ajv = new Ajv2020({ strict: false, allErrors: false });
const validate = ajv.compile(schema);

// proves: composer/expectations.1
// proves: composer/expectations.2
// proves: composer/expectations.3
// proves: composer/expectations.4
// proves: composer/expectations.5
// proves: composer/expectations.6
// proves: composer/expectations.7
// proves: composer/expectations.8
// proves: composer/expectations.9
// proves: composer/expectations.10
// proves: composer/expectations.11
// proves: composer/blocks/order.12
// proves: laws/policy.8
describe("expectations (8.2a)", () => {
  for (const c of cases) {
    test(`case: ${c.name}`, () => {
      // The JSON Schema describes one range, so each range of the table is checked on its own;
      // the typed Range (the zod twin, generated from the same schema) does the same.
      const ranges = Object.values(c.expect) as unknown[];
      const jsonOk = ranges.map((r) => validate(r));
      const zodOk = ranges.map((r) => Range.safeParse(r).success);
      if (c.refused_by === "schema") {
        expect(jsonOk).toEqual([false]);
        expect(zodOk).toEqual([false]);
        return;
      }
      // Refusals the composer owns (expect.normal_over_limit, expect.inapplicable_measure) name a
      // rule the schema can't express; each range is still a well-formed range, so both
      // validators read them as valid.
      expect(jsonOk).toEqual(ranges.map(() => true));
      expect(zodOk).toEqual(ranges.map(() => true));
    });
  }
});
