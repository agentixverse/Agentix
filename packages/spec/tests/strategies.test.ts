// Spec: context/design/agentix-2-composer.md & docs/reference/composer/strategy-file.mdx.
// Every case in cases/strategy-*.json fits the committed agentix: 2 strategy.schema.json (ajv draft 2020-12
// and Zod runtime) or is refused as declared.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { AmendResult, CancelResult, ChannelResult, CloseResult, GatherPlan, OrderHandle, Strategy, TryResult } from "../index";

const CASES = join(import.meta.dir, "../cases");
const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
  JSON.parse(readFileSync(join(import.meta.dir, "../schemas/strategy.schema.json"), "utf8")),
);

type Case = { name: string; proves: string[]; strategy: unknown; fits: boolean; refused_by?: "schema" | "source" | "check"; step?: string };

const files = [...new Glob("strategy-*.json").scanSync(CASES)]
  .filter((f) => (JSON.parse(readFileSync(join(CASES, f), "utf8")) as { strategy?: unknown }[]).every((c) => c.strategy !== undefined))
  .sort();

test("the agentix: 2 strategy suites are present", () => {
  expect(files).toEqual(["strategy-harness-only.json", "strategy-sol-smc-sweep.json", "strategy-venue-stop.json"]);
});

for (const file of files) {
  describe(file, () => {
    for (const c of JSON.parse(readFileSync(join(CASES, file), "utf8")) as Case[]) {
      test(`${c.name}: ${c.fits ? "fits" : `refused by ${c.refused_by}`}`, () => {
        expect(c.proves.length).toBeGreaterThan(0);
        const bySource = Strategy.safeParse(c.strategy).success;
        const bySchema = validate(c.strategy) === true;
        expect(bySource).toBe(c.fits);
        expect(bySchema).toBe(c.fits);
      });
    }
  });
}

describe("agentix: 2 tool output & gather plan schemas", () => {
  test("OrderHandle, AmendResult, CancelResult, CloseResult, TryResult, ChannelResult, GatherPlan validate", () => {
    expect(
      OrderHandle.safeParse({
        handle: "ord_01J",
        trade_id: "trd_01J",
        state: "filled",
        price: 142.35,
        qty: 0.999,
        trigger_price: null,
        slippage: 0.0012,
        fee_usd: 0.14,
        at: 1764370000000,
      }).success,
    ).toBe(true);

    expect(
      AmendResult.safeParse({
        handle: "ord_01J",
        state: "resting",
        trigger_price: 144.5,
        price: null,
        at: 1764370300000,
      }).success,
    ).toBe(true);

    expect(
      CancelResult.safeParse({
        handle: "ord_01J",
        state: "cancelled",
        filled_qty: 0,
        at: 1764370600000,
      }).success,
    ).toBe(true);

    expect(
      CloseResult.safeParse({
        trade_id: "trd_01J",
        state: "filled",
        price: 148.9,
        qty: 0.999,
        pnl_usd: 6.4,
        slippage: 0.0008,
        at: 1764370601000,
      }).success,
    ).toBe(true);

    expect(TryResult.safeParse({ ok: true, value: { go: true, qty: 1.0 }, error: null }).success).toBe(true);
    expect(
      TryResult.safeParse({
        ok: false,
        value: null,
        error: { kind: "skipped_in_test", message: "skipped in test" },
      }).success,
    ).toBe(true);

    expect(ChannelResult.safeParse({ message_id: "msg_01J", sent_at: 1764370001000 }).success).toBe(true);
    expect(
      ChannelResult.safeParse({
        text: "yes",
        from: "user",
        replied_at: 1764370045000,
        value: { go: true },
      }).success,
    ).toBe(true);

    expect(
      GatherPlan.safeParse({
        p0: { scope: "indicators", tool: "rsi", input: { real: [142.1, 141.8], time_period: 14 } },
        p1: { scope: "indicators", tool: "ema", input: { real: { $ref: "p0" }, time_period: 9 } },
        p2: { $map: { items: ["SOL", "ETH"], scope: "indicators", tool: "ema", template: { time_period: 9 } } },
      }).success,
    ).toBe(true);
  });
});
