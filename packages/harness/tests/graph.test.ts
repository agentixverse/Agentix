import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildAgentixStrategy,
  isLosslessFlowSubset,
  parsePromptToSpec,
  patchStrategyFromNodeEdit,
  strategyToVisualGraph,
  type AgentixStrategyFile,
} from "../src";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

function loadTemplate(name: string): AgentixStrategyFile {
  return JSON.parse(
    readFileSync(resolve(REPO_ROOT, "templates", name), "utf8"),
  ) as AgentixStrategyFile;
}

/**
 * Astra audit §3 P0 counterexample: a Composer-valid 9-kind tree with ZERO trades.
 * Before the fix, strategyToVisualGraph() fabricated a 3-node graph with title "Buy SOL".
 */
const ASTRA_NINE_KIND_ZERO_TRADE: AgentixStrategyFile = {
  agentix: 2,
  name: "nine-kind-zero-trade",
  directions: "Observe bars and write a journal note without placing any trades.",
  explore: { every: "15m" },
  uses: {
    main: { orb: "paper-net" },
  },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["paper:sol", "paper:usdc"],
    },
  },
  rooms: {
    bars: {
      from: "main",
      room: "market.{assets}.bar.15m",
      assets: ["pair"],
      last: 30,
    },
  },
  tree: {
    kind: "line",
    id: "sequence",
    state: { hi: "0.0" },
    children: [
      { kind: "let", id: "label", values: { one: "1" } },
      {
        kind: "if",
        id: "decision",
        if: "true",
        then: [
          {
            kind: "all",
            id: "parallel",
            children: [
              {
                kind: "race",
                id: "conditions",
                children: [
                  { kind: "wait", id: "t1", if: "sys.now > 0" },
                  { kind: "wait", id: "t2", if: "sys.now > 0" },
                ],
              },
              {
                kind: "watch",
                id: "observe",
                on: "bars",
                children: [
                  {
                    kind: "set",
                    id: "mutate",
                    values: { hi: "bars.body[0].close" },
                  },
                ],
              },
            ],
          },
        ],
        else: [
          {
            kind: "call",
            id: "note",
            tool: "sys.journal.note",
            input: { text: "ok" },
          },
        ],
      },
    ],
  },
};

const BLANK_INCOMPLETE_STRATEGY: AgentixStrategyFile = {
  agentix: 2,
  name: "untitled-strategy",
  directions: "",
  uses: {},
  inputs: {},
  tree: { id: "root", kind: "line", children: [] },
};

describe("strategyToVisualGraph & isLosslessFlowSubset", () => {
  test("P0 reproduction: returns null (never fabricates 'Buy SOL') for Astra's 9-kind zero-trade tree", () => {
    expect(isLosslessFlowSubset(ASTRA_NINE_KIND_ZERO_TRADE)).toBe(false);
    const graph = strategyToVisualGraph(ASTRA_NINE_KIND_ZERO_TRADE);
    expect(graph).toBeNull();
  });

  test("returns null for blank/incomplete draft with empty tree children", () => {
    expect(isLosslessFlowSubset(BLANK_INCOMPLETE_STRATEGY)).toBe(false);
    expect(strategyToVisualGraph(BLANK_INCOMPLETE_STRATEGY)).toBeNull();
  });

  test("returns null when pair input is renamed away from 'pair'", () => {
    const base = buildAgentixStrategy(
      parsePromptToSpec("Buy SOL when RSI falls below 30 and sell above 70"),
    );
    const renamed = JSON.parse(
      JSON.stringify(base).replaceAll('"pair"', '"asset_list"'),
    ) as AgentixStrategyFile;
    expect(isLosslessFlowSubset(renamed)).toBe(false);
    expect(strategyToVisualGraph(renamed)).toBeNull();
  });

  test("returns null when a strategy has multiple distinct entry trades", () => {
    const base = buildAgentixStrategy(
      parsePromptToSpec("Buy SOL when RSI falls below 30 and sell above 70"),
    );
    const multiEntry: AgentixStrategyFile = JSON.parse(JSON.stringify(base));
    if (multiEntry.tree.kind === "line") {
      multiEntry.tree.children.splice(2, 0, {
        id: "second_entry_buy",
        kind: "call",
        title: "Buy SOL again",
        tool: "main.trade",
        input: {
          spot: {
            assets: { cel: "pair" },
            side: "buy",
            type: "market",
            quote_qty: { cel: "order_usd" },
          },
        },
        as: "entry2",
      });
    }
    expect(isLosslessFlowSubset(multiEntry)).toBe(false);
    expect(strategyToVisualGraph(multiEntry)).toBeNull();
  });

  test("returns null for non-trade single call (e.g. venue panel tool)", () => {
    const panelStrategy: AgentixStrategyFile = {
      agentix: 2,
      name: "panel-probe",
      directions: "Check venue status",
      uses: { venue: { orb: "propstream" } },
      tree: {
        id: "panel",
        kind: "call",
        tool: "venue.status",
        input: {},
      },
    };
    expect(isLosslessFlowSubset(panelStrategy)).toBe(false);
    expect(strategyToVisualGraph(panelStrategy)).toBeNull();
  });

  test("returns null for non-spot (e.g. perp) or market-sell trade strategies", () => {
    const perpStrategy: AgentixStrategyFile = {
      agentix: 2,
      name: "perp-short-sol",
      directions: "Short SOL perp when RSI > 75",
      uses: { main: { orb: "paper-net" } },
      inputs: {
        pair: {
          schema: { type: "assets", mode: "spot" },
          by: "fixed",
          default: ["paper:sol", "paper:usdc"],
        },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "sig", kind: "wait", if: "bars.body[0].close > 100" },
          {
            id: "short_perp",
            kind: "call",
            tool: "main.trade",
            input: { perp: { market: "SOL-PERP", side: "short", qty: 1 } },
          },
        ],
      },
    };
    expect(isLosslessFlowSubset(perpStrategy)).toBe(false);
    expect(strategyToVisualGraph(perpStrategy)).toBeNull();
  });

  test("returns valid 3-stage VisualGraph for all bundled linear starter templates", () => {
    for (const file of [
      "bonk-rsi-reversion.json",
      "sol-ema-pullback.json",
      "wif-dip-buyer.json",
    ]) {
      const strategy = loadTemplate(file);
      expect(isLosslessFlowSubset(strategy)).toBe(true);
      const graph = strategyToVisualGraph(strategy);
      expect(graph).not.toBeNull();
      expect(graph!.nodes).toHaveLength(3);
      expect(graph!.edges).toHaveLength(2);
      expect(graph!.nodes.map((n) => n.kind)).toEqual([
        "signal",
        "trigger",
        "action",
      ]);
    }
  });

  test("returns valid 3-stage VisualGraph for builder-generated strategies and preserves patchStrategyFromNodeEdit", () => {
    const strategy = buildAgentixStrategy(
      parsePromptToSpec("Buy BONK when RSI falls below 30 and sell above 70"),
    );
    expect(isLosslessFlowSubset(strategy)).toBe(true);
    const graph = strategyToVisualGraph(strategy);
    expect(graph).not.toBeNull();
    expect(graph!.nodes[2]!.title).toBe("Buy BONK");

    const patched = patchStrategyFromNodeEdit(strategy, {
      inputKey: "stop_loss_pct",
      value: 5,
    });
    expect(patched.visualGraph).not.toBeNull();
    expect(patched.strategy.inputs?.stop_loss_pct?.default).toBe(5);
  });
});
