import { Output, generateText } from "ai";
import {
  type AgentixStrategyFile,
  type ResolvedPoolHint,
  type StrategySpec,
  StrategySpecSchema,
  buildAgentixStrategy,
  extractSpecFromStrategy,
  parsePromptToSpec,
} from "./builder";
import {
  type InputChange,
  StrategyEditError,
  applyInputChanges,
  describeEditableInputs,
  isRebuildableStrategy,
  planStrategyEdit,
  promptMentionsInput,
} from "./edit";
import { type VisualGraph, patchStrategyFromNodeEdit, strategyToVisualGraph } from "./graph";
import { z } from "zod";
import {
  type ModelConfig,
  createLanguageModel,
  loadModelConfig,
} from "./model";

export interface CheckRefusal {
  block?: string | null;
  pointer: string;
  code: string;
  reason: string;
}

export interface CheckWarning {
  block?: string | null;
  pointer?: string;
  code: string;
  severity?: string;
  reason: string;
}

export interface CheckStrategyResult {
  passed: boolean;
  refusals?: CheckRefusal[];
  warnings?: CheckWarning[];
  protection?: unknown[];
}

export interface AuthorStrategyOptions {
  prompt: string;
  previousSpec?: StrategySpec;
  previousStrategy?: AgentixStrategyFile;
  resolvedPool?: ResolvedPoolHint;
  env?: Record<string, string | undefined>;
  modelConfig?: ModelConfig | null;
  checkStrategy?: (
    file: AgentixStrategyFile,
  ) => Promise<CheckStrategyResult> | CheckStrategyResult;
}

export interface AuthorStrategyResult {
  strategy: AgentixStrategyFile;
  spec: StrategySpec;
  visualGraph: VisualGraph;
  summary: string;
  steps: string[];
  assistant: boolean;
  check?: CheckStrategyResult;
  /** Set when an existing strategy was edited in place (parameter edit or question). */
  edit?: {
    changed: boolean;
    /** true when the prompt read as a question: nothing was changed */
    question: boolean;
    changes: InputChange[];
  };
}

const AUTHOR_SYSTEM_PROMPT = [
  "You are Agentix's strategy compiler assistant.",
  "Convert the user's trading idea (or incremental edit) into a single valid StrategySpec JSON object.",
  "Choose the best archetype from: rsi, ema_pullback, cross, dip.",
  "Keep `name` lowercase alphanumeric with hyphens only (^[a-z0-9-]+$).",
  "If a previous spec is provided, preserve unchanged fields and apply only the requested edits.",
  "Do not invent extra fields; return clean realistic parameters.",
].join(" ");

function buildSummaryAndSteps(
  spec: StrategySpec,
  wasEdit: boolean,
): { summary: string; steps: string[] } {
  const pair = `${spec.baseSymbol}/${spec.quoteSymbol}`;
  const entryStep = (() => {
    switch (spec.archetype) {
      case "rsi":
        return `Wait for ${spec.interval} RSI(${spec.rsiPeriod}) < ${spec.rsiEntry} on ${pair}`;
      case "ema_pullback":
        return `Wait for ${spec.interval} ${pair} close > EMA(${spec.emaPeriod}) with RSI(${spec.rsiPeriod}) < ${spec.rsiEntry}`;
      case "cross":
        return `Wait for ${spec.interval} ${spec.maType.toUpperCase()}(${spec.fastMaPeriod}) to cross above ${spec.maType.toUpperCase()}(${spec.slowMaPeriod}) on ${pair}`;
      case "dip":
        return `Wait for ${spec.interval} ${pair} price to drop >= ${spec.dipPct}% below its ${spec.dipLookback}-bar high`;
    }
  })();

  const exitStep = (() => {
    switch (spec.archetype) {
      case "rsi":
        return `Exit on +${spec.takeProfitPct}% take profit, RSI > ${spec.rsiExit}, or ${spec.maxHoldHours}h timeout`;
      case "cross":
        return `Exit on +${spec.takeProfitPct}% take profit, ${spec.maType.toUpperCase()} death cross, or ${spec.maxHoldHours}h timeout`;
      default:
        return `Exit on +${spec.takeProfitPct}% take profit or ${spec.maxHoldHours}h timeout`;
    }
  })();

  const steps = [
    entryStep,
    `Market buy $${spec.orderUsd} of ${spec.baseSymbol} via ${spec.orb}`,
    `Place venue-resting stop loss at -${spec.stopLossPct}%`,
    exitStep,
  ];

  const verb = wasEdit ? "Updated" : "Compiled";
  const summary = `${verb} ${spec.title} (${spec.interval}, $${spec.orderUsd} size, -${spec.stopLossPct}% SL / +${spec.takeProfitPct}% TP).`;
  return { summary, steps };
}

/**
 * Orchestrate ONE bounded single-turn strategy authoring step.
 *
 * - If a model is configured, asks the LLM for a structured `StrategySpec`
 *   matching `StrategySpecSchema` in one turn, compiles it into `agentix: 2`
 *   JSON, and validates via `checkStrategy`.
 * - If unconfigured, if the LLM call fails, or if `checkStrategy` refuses the
 *   LLM output, falls back cleanly to the deterministic local planner and
 *   reports `assistant: false`.
 */
export async function authorStrategy(
  opts: AuthorStrategyOptions,
): Promise<AuthorStrategyResult> {
  if (opts.previousStrategy && !opts.previousSpec) {
    return editStrategy(opts, opts.previousStrategy);
  }
  return compileStrategy(opts);
}

const EditPlanSchema = z.object({
  kind: z.enum(["edit", "question", "unsupported"]),
  changes: z.array(z.object({ input: z.string(), value: z.number() })),
  reason: z.string(),
});

const EDIT_SYSTEM_PROMPT = [
  "You edit parameters of an existing Agentix trading strategy.",
  "You may ONLY change the default value of the listed numeric inputs, and ONLY the ones the user explicitly asks to change.",
  "Convert units to the input's unit (milliseconds, fraction vs percent, USD vs token quantity, ATR/R multiples).",
  "Never change an input the user did not name. Never invent a value the user did not give.",
  "If the user asks a question, return kind 'question' with no changes.",
  "If the request needs new or removed rules, a different market, interval or strategy type, or is vague (no value), return kind 'unsupported' with the reason.",
].join(" ");

function hoursLabel(ms: number): string {
  const h = ms / 3_600_000;
  return h >= 48 && Number.isInteger(h / 24) ? `${h / 24}d` : `${Math.round(h * 100) / 100}h`;
}

function formatChange(c: InputChange): string {
  const fmt = (v: unknown) => (c.input.endsWith("_ms") && typeof v === "number" ? hoursLabel(v) : String(v));
  return `${c.label} (${c.input}): ${fmt(c.from)} → ${fmt(c.to)}`;
}

/**
 * Edit an existing strategy in place. Parameter edits move only the named
 * inputs; questions change nothing; structural edits are allowed only on a
 * strategy the compiler can rebuild losslessly, and refused otherwise.
 */
async function editStrategy(
  opts: AuthorStrategyOptions,
  original: AgentixStrategyFile,
): Promise<AuthorStrategyResult> {
  const config = opts.modelConfig !== undefined ? opts.modelConfig : loadModelConfig(opts.env);
  const rebuildable = isRebuildableStrategy(original);

  let plan: ReturnType<typeof planStrategyEdit> | null = null;
  let planError: StrategyEditError | null = null;
  try {
    plan = planStrategyEdit(opts.prompt, original);
  } catch (err) {
    if (!(err instanceof StrategyEditError)) throw err;
    planError = err;
  }

  if (plan?.kind === "question") {
    return finishEdit(opts, original, original, [], { assistant: false, question: true });
  }
  if (plan?.kind === "structural") {
    if (rebuildable) {
      if (plan.reason !== "changing the bar interval" || !/\b(?:1m|5m|15m|1h|4h|1d|hourly|daily)\b/i.test(opts.prompt)) {
        throw new StrategyEditError("unsupported", "This changes the rules. Edit the relevant step directly, or specify a new parameter value.");
      }
      // A timeframe change must preserve every other parameter, including risk.
      const spec = extractSpecFromStrategy(original);
      const interval = parsePromptToSpec(opts.prompt, spec).interval;
      const next = buildAgentixStrategy({ ...spec, interval });
      const check = await opts.checkStrategy?.(next);
      if (check && !check.passed) throw new StrategyEditError("refused", "The new interval did not pass validation.", check);
      return { ...await finishEdit(opts, original, next, [], { assistant: false, question: false, check }),
        summary: `Bar interval changed from ${spec.interval} to ${interval}.`,
        edit: { changed: interval !== spec.interval, question: false, changes: [] } };
    }
    throw new StrategyEditError(
      "unsupported",
      `This strategy has custom rules, so ${plan.reason} can't be done as an edit without rebuilding it and losing them. Edit the rules directly, or change one parameter at a time (editable inputs: ${Object.keys(original.inputs ?? {}).join(", ")}).`,
    );
  }

  if (!plan && planError && (planError.code === "out_of_range" ||
    /\d/.test(opts.prompt) || /\b(?:double|halve|increase by|decrease by)\b/i.test(opts.prompt))) throw planError;

  const apply = (changes: Array<{ input: string; value: number }>) => {
    const applied = applyInputChanges(original, changes);
    let next = applied.strategy;
    if (rebuildable) {
      // compiler-generated strategy: keep its titles/directions in step with the new values
      for (const c of applied.changes) {
        next = patchStrategyFromNodeEdit(next, { inputKey: c.input, value: c.to }).strategy;
      }
    }
    return { strategy: next, changes: applied.changes };
  };

  if (config) {
    try {
      const response = await generateText({
        model: createLanguageModel(config),
        abortSignal: AbortSignal.timeout(35_000),
        maxRetries: 0,
        system: EDIT_SYSTEM_PROMPT,
        prompt: [
          `User request: ${opts.prompt}`,
          `Strategy directions: ${original.directions ?? ""}`,
          `Editable inputs (key: current default [unit] schema):\n${describeEditableInputs(original)}`,
        ].join("\n"),
        output: Output.object({ schema: EditPlanSchema }),
      });
      const modelPlan = EditPlanSchema.parse(response.output);
      if (modelPlan.kind === "question" && !plan) {
        return finishEdit(opts, original, original, [], { assistant: true, question: true });
      }
      if (modelPlan.kind === "unsupported" && !plan) {
        throw new StrategyEditError("unsupported", modelPlan.reason || "That change isn't supported as an incremental edit.");
      }
      if (modelPlan.kind === "edit" && modelPlan.changes.length > 0) {
        const unrequested = modelPlan.changes.filter((c) => !promptMentionsInput(opts.prompt, c.input));
        // If the request has an unambiguous local interpretation, require
        // an exact match. A valid but different value could change risk.
        const agrees = !plan || (plan.changes.length === modelPlan.changes.length &&
          plan.changes.every(expected => modelPlan.changes.some(c => c.input === expected.input && c.value === expected.value)));
        if (!unrequested.length && agrees) {
          const { strategy, changes } = apply(modelPlan.changes);
          const check = opts.checkStrategy ? await opts.checkStrategy(strategy) : undefined;
          if (!check || check.passed) {
            return finishEdit(opts, original, strategy, changes, { assistant: true, question: false, check });
          }
        }
      }
    } catch (err) {
      // a model refusal with no deterministic plan is the answer; anything else falls back
      if (err instanceof StrategyEditError && !plan) throw err;
    }
  }

  if (!plan) throw planError ?? new StrategyEditError("unsupported", "That change isn't supported as an incremental edit.");
  const { strategy, changes } = apply(plan.changes);
  const check = opts.checkStrategy ? await opts.checkStrategy(strategy) : undefined;
  if (check && !check.passed) {
    throw new StrategyEditError(
      "refused",
      `The edited strategy fails the composer check: ${(check.refusals ?? []).map((r) => r.reason).join("; ") || "refused"}`,
      check,
    );
  }
  return finishEdit(opts, original, strategy, changes, { assistant: false, question: false, check });
}

async function finishEdit(
  opts: AuthorStrategyOptions,
  original: AgentixStrategyFile,
  strategy: AgentixStrategyFile,
  changes: InputChange[],
  meta: { assistant: boolean; question: boolean; check?: CheckStrategyResult },
): Promise<AuthorStrategyResult> {
  const check = meta.check ?? (opts.checkStrategy ? await opts.checkStrategy(strategy) : undefined);
  const summary = meta.question
    ? "No change: that reads as a question, so the strategy was left as it is."
    : changes.length === 0
      ? "No change: the strategy already has those values."
      : `Updated ${original.name}: ${changes.map(formatChange).join("; ")}. Everything else is unchanged.`;
  return {
    strategy,
    spec: extractSpecFromStrategy(strategy),
    visualGraph: strategyToVisualGraph(strategy, { latestPrice: opts.resolvedPool?.latestPrice }),
    summary,
    steps: changes.map(formatChange),
    assistant: meta.assistant,
    check,
    edit: { changed: changes.length > 0, question: meta.question, changes },
  };
}

/** Full compile: a new strategy, or a structural edit of a compiler-generated one. */
async function compileStrategy(
  opts: AuthorStrategyOptions,
): Promise<AuthorStrategyResult> {
  const prevSpec =
    opts.previousSpec ??
    (opts.previousStrategy
      ? extractSpecFromStrategy(opts.previousStrategy)
      : undefined);

  const deterministicSpec = parsePromptToSpec(
    opts.prompt,
    prevSpec,
    opts.resolvedPool,
  );

  const config =
    opts.modelConfig !== undefined
      ? opts.modelConfig
      : loadModelConfig(opts.env);

  let chosenSpec: StrategySpec = deterministicSpec;
  let chosenStrategy: AgentixStrategyFile =
    buildAgentixStrategy(deterministicSpec);
  let assistant = false;
  let checkResult: CheckStrategyResult | undefined;

  if (config) {
    try {
      const model = createLanguageModel(config);
      const userPrompt = [
        `User request: ${opts.prompt}`,
        prevSpec ? `Previous spec JSON: ${JSON.stringify(prevSpec)}` : null,
        opts.resolvedPool
          ? `Resolved market hint: ${JSON.stringify(opts.resolvedPool)}`
          : null,
        `Baseline deterministic spec: ${JSON.stringify(deterministicSpec)}`,
      ]
        .filter(Boolean)
        .join("\n");

      const response = await generateText({
        model,
        system: AUTHOR_SYSTEM_PROMPT,
        abortSignal: AbortSignal.timeout(35_000),
        maxRetries: 0,
        prompt: userPrompt,
        output: Output.object({ schema: StrategySpecSchema }),
      });

      const candidateSpec = StrategySpecSchema.parse(response.output);
      const candidateStrategy = buildAgentixStrategy(candidateSpec);

      if (opts.checkStrategy) {
        const candidateCheck = await opts.checkStrategy(candidateStrategy);
        if (candidateCheck.passed) {
          chosenSpec = candidateSpec;
          chosenStrategy = candidateStrategy;
          checkResult = candidateCheck;
          assistant = true;
        }
      } else {
        chosenSpec = candidateSpec;
        chosenStrategy = candidateStrategy;
        assistant = true;
      }
    } catch {
      // Fall back cleanly to deterministic planner
      assistant = false;
    }
  }

  if (!assistant && opts.checkStrategy) {
    checkResult = await opts.checkStrategy(chosenStrategy);
  }

  const visualGraph = strategyToVisualGraph(chosenStrategy, {
    latestPrice: opts.resolvedPool?.latestPrice,
  });
  const { summary, steps } = buildSummaryAndSteps(chosenSpec, Boolean(prevSpec));

  return {
    strategy: chosenStrategy,
    spec: chosenSpec,
    visualGraph,
    summary,
    steps,
    assistant,
    check: checkResult,
  };
}
