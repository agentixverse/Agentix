// The host's sandbox bundles the spec for the browser. Nothing reachable from index.ts may need a Node built-in or a
// build tool, so a change that adds one fails here, not in every backtest that runs the bundle.
import { expect, test } from "bun:test";
import { join } from "node:path";

test("the spec bundles for the browser", async () => {
  let errors: string[] = [];
  try {
    const built = await Bun.build({ entrypoints: [join(import.meta.dir, "../index.ts")], target: "browser", format: "esm" });
    errors = built.logs.filter((log) => log.level === "error").map((log) => log.message);
    expect(built.success).toBe(true);
  } catch (error) {
    errors = [String(error)];
  }
  expect(errors).toEqual([]);
}, 120_000);
