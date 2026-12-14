import { generateText } from "ai";
import type { AgentixNode, AgentixStrategyFile } from "./builder";
import {
  type ModelConfig,
  createLanguageModel,
  loadModelConfig,
} from "./model";

export interface TradeFill {
  id?: string;
  side: "buy" | "sell";
  price: number;
  qty?: number;
  quoteUsd?: number;
  at?: number | string;
  blockId?: string;
  reason?: string;
  exitCause?: string;
  feeUsd?: number;
  slippageBps?: number;
  pnlUsd?: number;
  pnlPct?: number;
  entryPrice?: number;
  holdMs?: number;
}

export interface TradeExplainContext {
  signals?: Record<string, number | string>;
  bar?: {
    open?: number;
    high?: number;
    low?: number;
    close: number;
    volume?: number;
    at?: number | string;
  };
  pair?: string;
  interval?: string;
}

export interface ExplainTradeOptions {
  strategy: AgentixStrategyFile;
  fill: TradeFill;
  context?: TradeExplainContext;
  env?: Record<string, string | undefined>;
  modelConfig?: ModelConfig | null;
}

export interface TradeExplanation {
  headline: string;
  summary: string;
  bullets: string[];
  blockIds: string[];
  assistant: boolean;
}

function findNodeById(
  node: AgentixNode,
  targetId: string,
): AgentixNode | undefined {
  if (node.id === targetId) return node;
  if ("children" in node) {
    for (const child of node.children) {
      const hit = findNodeById(child, targetId);
      if (hit) return hit;
    }
  }
  if (node.kind === "if") {
    for (const child of node.then) {
      const hit = findNodeById(child, targetId);
      if (hit) return hit;
    }
    if (node.else) {
      for (const child of node.else) {
        const hit = findNodeById(child, targetId);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

function findFirstWait(node: AgentixNode): { id: string; title?: string; expr: string } | undefined {
  if (node.kind === "wait") {
    return { id: node.id, title: node.title, expr: node.if };
  }
  if ("children" in node) {
    for (const child of node.children) {
      const hit = findFirstWait(child);
      if (hit) return hit;
    }
  }
  if (node.kind === "if") {
    for (const child of node.then) {
      const hit = findFirstWait(child);
      if (hit) return hit;
    }
  }
  return undefined;
}

function formatPrice(price: number): string {
  if (price >= 100) return `$${price.toFixed(2)}`;
  if (price >= 1) return `$${price.toFixed(4)}`;
  if (price >= 0.001) return `$${price.toFixed(6)}`;
  return `$${price.toExponential(3)}`;
}

function formatHold(holdMs: number): string {
  const mins = Math.round(holdMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = mins / 60;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function buildDeterministicExplanation(
  strategy: AgentixStrategyFile,
  fill: TradeFill,
  context?: TradeExplainContext,
): TradeExplanation {
  const pairRaw = strategy.inputs?.pair?.default;
  const pairLabel =
    context?.pair ??
    (Array.isArray(pairRaw) &&
    pairRaw.length >= 2 &&
    typeof pairRaw[0] === "string" &&
    typeof pairRaw[1] === "string"
      ? `${(pairRaw[0].split(":")[1] ?? pairRaw[0]).toUpperCase()}/${(pairRaw[1].split(":")[1] ?? pairRaw[1]).toUpperCase()}`
      : strategy.name);

  const entryWait = findFirstWait(strategy.tree);
  const blockNode = fill.blockId
    ? findNodeById(strategy.tree, fill.blockId)
    : undefined;

  const sideVerb = fill.side === "buy" ? "Entered long" : "Closed position";
  const headline = `${sideVerb} ${pairLabel} @ ${formatPrice(fill.price)}`;

  const bullets: string[] = [];

  // Signal values
  if (context?.signals && Object.keys(context.signals).length > 0) {
    const formattedSignals = Object.entries(context.signals)
      .map(([k, v]) => `${k}=${typeof v === "number" ? Number(v.toFixed(4)) : v}`)
      .join(", ");
    bullets.push(`Signals at execution: ${formattedSignals}.`);
  }

  // Trigger rule
  if (fill.side === "buy" && entryWait) {
    bullets.push(
      `Entry trigger (${entryWait.id}): ${entryWait.title ?? entryWait.expr}.`,
    );
  } else if (fill.exitCause || fill.reason) {
    bullets.push(`Exit cause: ${fill.exitCause ?? fill.reason}.`);
  } else if (blockNode?.title) {
    bullets.push(`Triggered by block "${blockNode.title}" (${blockNode.id}).`);
  }

  // Execution price, size, slippage & fee impact
  const execParts = [`Fill price ${formatPrice(fill.price)}`];
  if (fill.quoteUsd !== undefined) {
    execParts.push(`notional $${fill.quoteUsd.toFixed(2)}`);
  } else if (fill.qty !== undefined) {
    execParts.push(`qty ${fill.qty}`);
  }
  if (fill.slippageBps !== undefined) {
    execParts.push(`slippage ${fill.slippageBps.toFixed(1)} bps`);
  }
  if (fill.feeUsd !== undefined) {
    execParts.push(`fee $${fill.feeUsd.toFixed(4)}`);
  }
  bullets.push(`Execution: ${execParts.join(", ")}.`);

  // PnL & hold duration (for exits)
  if (fill.pnlUsd !== undefined || fill.pnlPct !== undefined) {
    const pnlParts: string[] = [];
    if (fill.pnlUsd !== undefined) {
      const sign = fill.pnlUsd >= 0 ? "+" : "-";
      pnlParts.push(`${sign}$${Math.abs(fill.pnlUsd).toFixed(2)}`);
    }
    if (fill.pnlPct !== undefined) {
      const sign = fill.pnlPct >= 0 ? "+" : "";
      pnlParts.push(`(${sign}${fill.pnlPct.toFixed(2)}%)`);
    }
    if (fill.entryPrice !== undefined) {
      pnlParts.push(`from entry ${formatPrice(fill.entryPrice)}`);
    }
    if (fill.holdMs !== undefined) {
      pnlParts.push(`over ${formatHold(fill.holdMs)}`);
    }
    bullets.push(`Realized PnL: ${pnlParts.join(" ")}.`);
  }

  const blockIds = Array.from(
    new Set(
      [
        fill.blockId,
        fill.side === "buy" ? entryWait?.id : undefined,
        fill.side === "buy" ? "entry_buy" : "close_pos",
      ].filter((id): id is string => Boolean(id)),
    ),
  );

  const summary = [headline + ".", ...bullets].join(" ");

  return {
    headline,
    summary,
    bullets,
    blockIds,
    assistant: false,
  };
}

/**
 * Produce a crisp deterministic + optional single-turn LLM explanation for why
 * a specific historical backtest trade or paper fill fired.
 */
export async function explainTrade(
  opts: ExplainTradeOptions,
): Promise<TradeExplanation> {
  const base = buildDeterministicExplanation(
    opts.strategy,
    opts.fill,
    opts.context,
  );

  const config =
    opts.modelConfig !== undefined
      ? opts.modelConfig
      : loadModelConfig(opts.env);

  if (!config) {
    return base;
  }

  try {
    const model = createLanguageModel(config);
    const response = await generateText({
      model,
      system:
        "You explain executed crypto trades concisely in 2-3 clear sentences. Cite the exact indicator values, trigger rule, execution price, fee/slippage, and PnL/exit cause without inventing numbers.",
      prompt: JSON.stringify({
        strategyName: opts.strategy.name,
        directions: opts.strategy.directions,
        fill: opts.fill,
        context: opts.context,
        deterministicSummary: base.summary,
      }),
    });

    const text = response.text.trim();
    if (text.length > 0) {
      return {
        ...base,
        summary: text,
        assistant: true,
      };
    }
  } catch {
    // Fall back cleanly to deterministic explanation
  }

  return base;
}
