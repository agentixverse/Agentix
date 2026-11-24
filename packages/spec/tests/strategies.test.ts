// Spec: docs/reference/composer/strategy-file.mdx. Every case in cases/strategy-*.json fits the
// strategy file or is refused, as it says. A case refused by "schema" is refused by the committed
// strategy.schema.json itself, read by a real JSON Schema validator (ajv, draft 2020-12), as the
// composer will read it. One refused by "source" is refused by the zod source only, because JSON Schema
// can't say it (two titles alike, an `if` with no `else`). The composer's `check` says those again (build
// plan 6.4a and 6.4b). One refused by "check" fits both today: only the composer can refuse it, at the build
// plan step the case names (a range's `normal` past its `limit` is 6.6b).
// proves: composer/strategy-file.3, composer/strategy-file.4, composer/strategy-file.8
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { Strategy } from "../index";

const CASES = join(import.meta.dir, "../cases");
const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
  JSON.parse(readFileSync(join(import.meta.dir, "../schemas/strategy.schema.json"), "utf8")),
);

type Case = { name: string; proves: string[]; strategy: unknown; fits: boolean; refused_by?: "schema" | "source" | "check"; step?: string };

const files = [...new Glob("strategy-*.json").scanSync(CASES)]
  // A file of strategies to check: strategy-tie.json (9.4b) is a replay's scenario, with no strategy to check (as cases.rs).
  .filter((f) => (JSON.parse(readFileSync(join(CASES, f), "utf8")) as { strategy?: unknown }[]).every((c) => c.strategy !== undefined))
  .sort();

test("the four strategies of build plan 6.1a are written", () => {
  expect(files).toEqual(["strategy-breakout-fifty.json", "strategy-news-exit.json", "strategy-regime-switch.json", "strategy-trend-trade.json"]);
});

for (const file of files) {
  describe(file, () => {
    for (const c of JSON.parse(readFileSync(join(CASES, file), "utf8")) as Case[]) {
      test(`${c.name}: ${c.fits ? "fits" : c.refused_by === "check" ? `fits until ${c.step} refuses it` : `refused by the ${c.refused_by}`}`, () => {
        expect(c.proves.length).toBeGreaterThan(0);
        const bySource = Strategy.safeParse(c.strategy).success;
        const bySchema = validate(c.strategy) === true;
        if (c.refused_by === "check") {
          expect(c.step).toMatch(/^\d+\.\d+[a-z]?$/);
          expect([bySource, bySchema]).toEqual([true, true]);
          return;
        }
        expect(bySource).toBe(c.fits);
        if (c.fits) expect(bySchema).toBe(true);
        else expect(bySchema).toBe(c.refused_by === "source");
      });
    }
  });
}
