import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type AgentixStrategyFile,
  StrategyEditError,
  authorStrategy,
  buildAgentixStrategy,
  isRebuildableStrategy,
  parsePromptToSpec,
  planStrategyEdit,
} from "../src";

const template = (name: string): AgentixStrategyFile =>
  JSON.parse(readFileSync(resolve(import.meta.dir, `../../../templates/${name}.json`), "utf8"));

/** Everything except the named inputs' defaults must be byte-identical. */
function expectOnlyDefaultsChanged(before: AgentixStrategyFile, after: AgentixStrategyFile, keys: string[]) {
  const restored: AgentixStrategyFile = JSON.parse(JSON.stringify(after));
  for (const k of keys) restored.inputs![k]!.default = before.inputs![k]!.default;
  expect(JSON.stringify(restored)).toBe(JSON.stringify(before));
}

async function expectEditError(p: Promise<unknown>, code: StrategyEditError["code"], msg?: RegExp) {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(StrategyEditError);
    expect((err as StrategyEditError).code).toBe(code);
    if (msg) expect((err as Error).message).toMatch(msg);
    return;
  }
  throw new Error("expected a StrategyEditError");
}

const passing = () => ({ passed: true });

describe("incremental strategy edits (offline)", () => {
  it("changes only max hold on sol-ema-pullback; trailing stop, ATR sizing and filters survive byte-for-byte", async () => {
    const sol = template("sol-ema-pullback");
    const before = JSON.stringify(sol);
    const r = await authorStrategy({
      prompt: "Change only the maximum holding time to 36 hours. Keep the entry, sizing, trailing stop and all other rules unchanged.",
      previousStrategy: sol,
      env: {},
      checkStrategy: passing,
    });
    expect(r.assistant).toBe(false);
    expect(r.strategy.inputs!.max_hold_ms!.default).toBe(36 * 3_600_000);
    expectOnlyDefaultsChanged(sol, r.strategy, ["max_hold_ms"]);
    expect(JSON.stringify(sol)).toBe(before); // input not mutated
    expect(r.edit).toEqual({
      changed: true,
      question: false,
      changes: [{ input: "max_hold_ms", from: 604_800_000, to: 129_600_000, label: "max hold" }],
    });
    expect(r.summary).toContain("7d → 36h");
    expect(r.summary).not.toContain("SL"); // no bogus spec-derived defaults in the summary
    expect(JSON.stringify(r.strategy.tree)).toContain("trail_stop");
    expect(JSON.stringify(r.strategy.tree)).toContain("main.amend");
  });

  it("edits fraction-percent inputs on bonk/wif templates and leaves the rest untouched", async () => {
    const bonk = template("bonk-rsi-reversion");
    const r = await authorStrategy({ prompt: "stop loss to 4% and take profit to 12%", previousStrategy: bonk, env: {} });
    expect(r.strategy.inputs!.stop_pct!.default).toBe(0.04);
    expect(r.strategy.inputs!.tp_pct!.default).toBe(0.12);
    expectOnlyDefaultsChanged(bonk, r.strategy, ["stop_pct", "tp_pct"]);

    const wif = template("wif-dip-buyer");
    const w = await authorStrategy({ prompt: "dip to 10%, max hold 2 days", previousStrategy: wif, env: {} });
    expect(w.strategy.inputs!.dip_pct!.default).toBe(0.1);
    expect(w.strategy.inputs!.max_hold_ms!.default).toBe(172_800_000);
    expectOnlyDefaultsChanged(wif, w.strategy, ["dip_pct", "max_hold_ms"]);
  });

  it("preserves a hand-added custom filter on an edit", async () => {
    const sol = template("sol-ema-pullback");
    const custom: AgentixStrategyFile = JSON.parse(JSON.stringify(sol));
    const tree = custom.tree as unknown as { children: Array<Record<string, unknown>> };
    tree.children.splice(1, 0, {
      id: "volume_filter",
      kind: "wait",
      title: "Volume above 20-bar average",
      if: "bars.body[0].volume > indicators.sma({'real': bars.body.map(b, b.volume), 'time_period': 20})[0]",
    });
    const r = await authorStrategy({ prompt: "set trailing stop to 2 ATR and take profit 4R", previousStrategy: custom, env: {} });
    expect(r.strategy.inputs!.trail_atr!.default).toBe(2);
    expect(r.strategy.inputs!.tp_r!.default).toBe(4);
    expectOnlyDefaultsChanged(custom, r.strategy, ["trail_atr", "tp_r"]);
  });

  it("questions never mutate", async () => {
    const sol = template("sol-ema-pullback");
    for (const prompt of ["what does this strategy do?", "Why is the stop 2 ATR?", "explain the exits"]) {
      const r = await authorStrategy({ prompt, previousStrategy: sol, env: {} });
      expect(JSON.stringify(r.strategy)).toBe(JSON.stringify(sol));
      expect(r.edit).toEqual({ changed: false, question: true, changes: [] });
    }
  });

  it("refuses unsupported, ambiguous and out-of-range edits instead of rebuilding", async () => {
    const sol = template("sol-ema-pullback");
    const bonk = template("bonk-rsi-reversion");
    const cases: Array<[AgentixStrategyFile, string, StrategyEditError["code"], RegExp?]> = [
      [sol, "set stop loss to 5%", "unsupported", /ATR/],
      [sol, "size $500", "unsupported", /units of SOL/],
      [sol, "make it safer", "unsupported"],
      [sol, "add a volume filter", "unsupported", /custom rules/],
      [sol, "switch to 4h candles", "unsupported", /interval/],
      [sol, "switch to a crossover", "unsupported"],
      [sol, "tighten the stop", "ambiguous"],
      [sol, "increase max hold by 2 hours", "ambiguous"],
      [sol, "set 36 hours", "ambiguous"],
      [sol, "max hold to 36", "ambiguous", /unit/],
      [sol, "max hold to 30 minutes", "out_of_range"],
      [bonk, "rsi entry 60", "out_of_range"],
      [bonk, "RSI 25 and 25", "out_of_range"],
      [bonk, "set the EMA period to 20", "unsupported", /no EMA period/],
    ];
    for (const [strategy, prompt, code, msg] of cases) {
      await expectEditError(authorStrategy({ prompt, previousStrategy: strategy, env: {} }), code, msg);
    }
  });

  it("refuses an edit the composer check rejects", async () => {
    const sol = template("sol-ema-pullback");
    await expectEditError(
      authorStrategy({
        prompt: "max hold 36 hours",
        previousStrategy: sol,
        env: {},
        checkStrategy: () => ({ passed: false, refusals: [{ pointer: "/", code: "x", reason: "nope" }] }),
      }),
      "refused",
      /nope/,
    );
  });

  it("compiler-generated strategies still accept structural edits via a lossless rebuild", async () => {
    const generated = buildAgentixStrategy(parsePromptToSpec("Buy BONK when RSI falls below 30 and sell above 70"));
    expect(isRebuildableStrategy(generated)).toBe(true);
    expect(isRebuildableStrategy(template("sol-ema-pullback"))).toBe(false);
    const r = await authorStrategy({ prompt: "switch to 4h candles", previousStrategy: generated, env: {} });
    expect(r.strategy.rooms!.bars!.room).toBe("market.{assets}.bar.4h");
    expect(r.strategy.inputs!.stop_loss_pct!.default).toBe(8);

    const p = await authorStrategy({ prompt: "max hold 36 hours", previousStrategy: generated, env: {} });
    expect(p.strategy.inputs!.max_hold_ms!.default).toBe(129_600_000);
    expect(p.strategy.tree).toEqual(generated.tree);
  });

  it("planner maps phrasing to inputs", () => {
    const bonk = template("bonk-rsi-reversion");
    expect(planStrategyEdit("RSI 25/70", bonk)).toEqual({
      kind: "params",
      changes: [{ input: "rsi_entry", value: 25 }, { input: "rsi_exit", value: 70 }],
    });
    expect(planStrategyEdit("Can you set the stop loss to 5%?", bonk)).toEqual({
      kind: "params",
      changes: [{ input: "stop_pct", value: 0.05 }],
    });
  });
});

describe("incremental strategy edits (configured model)", () => {
  let server: ReturnType<typeof Bun.serve>;
  let reply: unknown = {};
  let calls = 0;
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: async () => {
        calls++;
        return Response.json({
          id: "cmpl-1",
          object: "chat.completion",
          created: 0,
          model: "fake",
          choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(reply) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
      },
    });
  });
  afterAll(() => server.stop(true));
  const modelConfig = () => ({ providerName: "fake", modelId: "fake", baseURL: `http://localhost:${server.port}/v1`, apiKey: "k" });

  it("uses a valid model edit and reports assistant: true", async () => {
    const sol = template("sol-ema-pullback");
    reply = { kind: "edit", changes: [{ input: "max_hold_ms", value: 129_600_000 }], reason: "" };
    const before = calls;
    const r = await authorStrategy({ prompt: "hold positions a day and a half at most (max hold)", previousStrategy: sol, modelConfig: modelConfig(), checkStrategy: passing });
    expect(calls).toBe(before + 1);
    expect(r.assistant).toBe(true);
    expect(r.strategy.inputs!.max_hold_ms!.default).toBe(129_600_000);
    expectOnlyDefaultsChanged(sol, r.strategy, ["max_hold_ms"]);
  });

  it("drops a model edit that touches unrequested inputs and falls back to the deterministic plan", async () => {
    const sol = template("sol-ema-pullback");
    reply = { kind: "edit", changes: [{ input: "max_hold_ms", value: 129_600_000 }, { input: "base_qty", value: 50 }], reason: "" };
    const r = await authorStrategy({ prompt: "Change only the maximum holding time to 36 hours", previousStrategy: sol, modelConfig: modelConfig() });
    expect(r.assistant).toBe(false);
    expectOnlyDefaultsChanged(sol, r.strategy, ["max_hold_ms"]);
    expect(r.strategy.inputs!.base_qty!.default).toBe(2);
  });

  it("an out-of-range model value falls back; a model refusal without a deterministic plan is thrown", async () => {
    const sol = template("sol-ema-pullback");
    reply = { kind: "edit", changes: [{ input: "max_hold_ms", value: 5 }], reason: "" };
    const r = await authorStrategy({ prompt: "max hold 36 hours", previousStrategy: sol, modelConfig: modelConfig() });
    expect(r.assistant).toBe(false);
    expect(r.strategy.inputs!.max_hold_ms!.default).toBe(129_600_000);

    reply = { kind: "unsupported", changes: [], reason: "needs a new volume rule" };
    await expectEditError(
      authorStrategy({ prompt: "only trade when it feels right", previousStrategy: sol, modelConfig: modelConfig() }),
      "unsupported",
      /volume rule/,
    );
  });

  it("rejects valid but unrequested values and changes to rules the user asked to preserve", async () => {
    const sol = template("sol-ema-pullback");
    for (const changes of [
      [{ input: "max_hold_ms", value: 72 * 3600000 }],
      [{ input: "max_hold_ms", value: 36 * 3600000 }, { input: "trail_atr", value: 3 }],
    ]) {
      reply = { kind: "edit", changes, reason: "" };
      const r = await authorStrategy({ prompt: "Set max hold to 36 hours. Keep the trailing stop unchanged.", previousStrategy: sol, modelConfig: modelConfig() });
      expect(r.assistant).toBe(false);
      expect(r.strategy.inputs!.max_hold_ms!.default).toBe(36 * 3600000);
      expectOnlyDefaultsChanged(sol, r.strategy, ["max_hold_ms"]);
    }
  });

  it("a question never mutates even if the model is consulted", async () => {
    const sol = template("sol-ema-pullback");
    reply = { kind: "edit", changes: [{ input: "max_hold_ms", value: 129_600_000 }], reason: "" };
    const r = await authorStrategy({ prompt: "what is the max hold?", previousStrategy: sol, modelConfig: modelConfig() });
    expect(JSON.stringify(r.strategy)).toBe(JSON.stringify(sol));
    expect(r.edit?.question).toBe(true);
  });
});
