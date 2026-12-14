import { useMemo, useState } from "react";
import {
  Check,
  Code2,
  Lock,
  Play,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import type {
  ActionNodeData,
  AgentixStrategyFile,
  BacktestFill,
  BacktestResponse,
  CheckStrategyResult,
  Deployment,
  EditableField,
  PaperOrb,
  SignalNodeData,
  StrategyTemplate,
  SweepRow,
  TradeExplanation,
  TriggerNodeData,
  VisualGraph,
} from "../types";
import { formatPct, formatPrice, formatSignedUsd, formatUsd } from "../utils/format";
import { InsightsCard } from "./InsightsCard";

interface StrategyFlowCanvasProps {
  strategy: AgentixStrategyFile;
  visualGraph: VisualGraph;
  backtest: BacktestResponse | null;
  check: CheckStrategyResult | null;
  templates: StrategyTemplate[];
  activeOrb: PaperOrb | null;
  matchingDeployment: Deployment | null;
  patching: boolean;
  backtesting: boolean;
  showInsights: boolean;
  selectedFill: BacktestFill | null;
  fillExplanation: TradeExplanation | null;
  explainingFill: boolean;
  onDismissInsights: () => void;
  onPatchField: (inputKey: string, value: number | string) => void;
  onApplySweep: (row: SweepRow) => void;
  onLoadTemplate: (tpl: StrategyTemplate) => void;
  onOpenDeploy: () => void;
  onOpenWallet: () => void;
  onOpenReportTab: (tab: "Overview" | "Fills" | "Stress test" | "Parameter sweep" | "Diagnostics") => void;
  onOpenCode: () => void;
  onClearFill: () => void;
}

function InlineNumberPill({
  field,
  disabled,
  onCommit,
}: {
  field: EditableField;
  disabled?: boolean;
  onCommit: (inputKey: string, value: number | string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(field.value));

  const commit = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(String(field.value));
      return;
    }
    if (field.type === "number" || field.type === "integer") {
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        setDraft(String(field.value));
        return;
      }
      const clamped =
        field.min !== undefined && parsed < field.min
          ? field.min
          : field.max !== undefined && parsed > field.max
            ? field.max
            : field.type === "integer"
              ? Math.round(parsed)
              : parsed;
      if (clamped !== field.value) {
        onCommit(field.inputKey, clamped);
      }
    } else if (trimmed !== String(field.value)) {
      onCommit(field.inputKey, trimmed);
    }
  };

  if (editing) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
        className="inline-flex items-center gap-1 rounded-[7px] bg-white px-2 py-0.5 shadow-sm ring-1 ring-[var(--agx-ink)]/25"
      >
        <span className="text-[11px] text-[var(--agx-ink-3)]">{field.label}</span>
        <input
          autoFocus
          type="number"
          step={field.step ?? (field.type === "integer" ? 1 : 0.5)}
          min={field.min}
          max={field.max}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setDraft(String(field.value));
              setEditing(false);
            }
          }}
          className="w-14 bg-transparent text-right text-[12px] font-medium text-[var(--agx-ink)] tabular-nums focus:outline-none"
        />
        {field.unit && <span className="text-[11px] text-[var(--agx-ink-3)]">{field.unit}</span>}
        <button
          type="submit"
          aria-label={`Apply ${field.label}`}
          className="ml-0.5 rounded p-0.5 text-[var(--agx-ink)] hover:bg-black/5"
        >
          <Check className="h-3 w-3" />
        </button>
      </form>
    );
  }

  // Format human-friendly display for ms hold durations if present
  let displayVal = String(field.value);
  let displayUnit = field.unit ?? "";
  if (field.unit === "ms" && typeof field.value === "number" && field.value >= 3_600_000) {
    displayVal = String(Math.round(field.value / 3_600_000));
    displayUnit = "h";
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        setDraft(String(field.value));
        setEditing(true);
      }}
      title={`Click to edit ${field.label}`}
      className="agx-pill inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[11.5px] leading-none text-[var(--agx-ink)]"
    >
      <span className="text-[var(--agx-ink-2)]">{field.label}</span>
      <span className="font-semibold tabular-nums">
        {displayUnit === "$" ? `$${displayVal}` : `${displayVal}${displayUnit ? ` ${displayUnit}` : ""}`}
      </span>
    </button>
  );
}

export function StrategyFlowCanvas({
  strategy,
  visualGraph,
  backtest,
  check,
  templates,
  activeOrb,
  matchingDeployment,
  patching,
  backtesting,
  showInsights,
  selectedFill,
  fillExplanation,
  explainingFill,
  onDismissInsights,
  onPatchField,
  onApplySweep,
  onLoadTemplate,
  onOpenDeploy,
  onOpenWallet,
  onOpenReportTab,
  onOpenCode,
  onClearFill,
}: StrategyFlowCanvasProps) {
  const [showCel, setShowCel] = useState(false);

  const signalNode = visualGraph.nodes.find((n) => n.kind === "signal");
  const triggerNode = visualGraph.nodes.find((n) => n.kind === "trigger");
  const actionNode = visualGraph.nodes.find((n) => n.kind === "action");

  const signalData = signalNode?.data as SignalNodeData | undefined;
  const triggerData = triggerNode?.data as TriggerNodeData | undefined;
  const actionData = actionNode?.data as ActionNodeData | undefined;

  const latestPrice = backtest?.pool?.latestPrice ?? backtest?.pool?.priceUsd ?? signalData?.latestPrice;
  const priceChangePct = backtest?.pool?.priceChangePct ?? signalData?.priceChangePct;
  const pairLabel = signalData?.pairLabel ?? backtest?.pool?.name ?? "SOL / USDC";
  const interval = signalData?.interval ?? "1h";
  const dexLabel = backtest?.pool?.dex ?? "Solana DEX";

  const highlightedBlocks = useMemo(() => {
    const set = new Set<string>();
    if (selectedFill?.blockId) set.add(selectedFill.blockId);
    for (const id of fillExplanation?.blockIds ?? []) set.add(id);
    return set;
  }, [selectedFill, fillExplanation]);

  const alternateTemplates = useMemo(
    () => templates.filter((t) => t.name !== strategy.name).slice(0, 2),
    [templates, strategy.name],
  );

  const topSweepRows = useMemo(
    () =>
      (backtest?.sweep ?? [])
        .filter((r) => !r.isCurrent)
        .sort((a, b) => b.totalReturnPct - a.totalReturnPct)
        .slice(0, 2),
    [backtest?.sweep],
  );

  const stressRows = useMemo(() => (backtest?.stress ?? []).slice(1, 3), [backtest?.stress]);

  const entryRule = triggerData?.rules.find((r) => r.role === "entry");
  const exitRules = triggerData?.rules.filter((r) => r.role === "exit") ?? [];

  const refusalsCount = check?.refusals?.length ?? 0;

  return (
    <section
      aria-label="Strategy Flow Composer"
      className="relative w-full pt-3 pb-4"
    >
      {/* Selected Fill Explanation Strip (when user inspects a trade) */}
      {selectedFill && (
        <div className="agx-sheet agx-enter mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3">
          <div className="flex items-start gap-3 min-w-0">
            <span
              className="mt-0.5 inline-flex shrink-0 items-center rounded-[7px] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
              style={{
                background:
                  selectedFill.side === "buy" ? "var(--agx-positive-soft)" : "var(--agx-negative-soft)",
                color: selectedFill.side === "buy" ? "var(--agx-positive)" : "var(--agx-negative)",
              }}
            >
              {selectedFill.side}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--agx-ink)] tabular-nums">
                <span>{fillExplanation?.headline ?? `${selectedFill.side.toUpperCase()} @ ${formatPrice(selectedFill.price)}`}</span>
                {selectedFill.pnlUsd !== undefined && (
                  <span
                    className="text-[12px] font-semibold"
                    style={{
                      color: selectedFill.pnlUsd >= 0 ? "var(--agx-positive)" : "var(--agx-negative)",
                    }}
                  >
                    {formatSignedUsd(selectedFill.pnlUsd)}
                    {selectedFill.pnlPct !== undefined ? ` (${formatPct(selectedFill.pnlPct)})` : ""}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--agx-ink-2)]">
                {explainingFill
                  ? "Tracing Composer blocks and indicator conditions..."
                  : fillExplanation?.summary ?? selectedFill.reason ?? "Executed by Composer replay."}
              </p>
              {highlightedBlocks.size > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {[...highlightedBlocks].map((blk) => (
                    <span
                      key={blk}
                      className="font-mono-code rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]"
                    >
                      #{blk}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClearFill}
            aria-label="Close trade inspector"
            className="agx-pill flex h-7 w-7 items-center justify-center rounded-[8px] text-[var(--agx-ink-2)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Horizontal Decomposition Flow Stage */}
      <div className="relative overflow-hidden rounded-[18px] px-2 py-2 lg:px-3">
        {/* Background Smooth White Bezier Ribbon Connectors (desktop) */}
        <svg
          aria-hidden="true"
          viewBox="0 0 1200 330"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 hidden h-full w-full lg:block"
        >
          {/* Left entry stub ribbons feeding Stage 1 */}
          <path
            d="M 0 172 C 42 172, 36 68, 72 68"
            fill="none"
            stroke="rgba(255,255,255,0.82)"
            strokeWidth="12"
            strokeLinecap="round"
          />
          <path
            d="M 0 172 C 36 172, 44 176, 72 176"
            fill="none"
            stroke="rgba(255,255,255,0.52)"
            strokeWidth="8"
            strokeLinecap="round"
          />
          <path
            d="M 0 172 C 42 172, 36 266, 72 266"
            fill="none"
            stroke="rgba(255,255,255,0.42)"
            strokeWidth="6"
            strokeLinecap="round"
          />

          {/* Stage 1 -> Stage 2 ribbons */}
          <path
            d="M 382 68 C 414 68, 412 68, 444 68"
            fill="none"
            stroke="rgba(255,255,255,0.86)"
            strokeWidth="12"
            strokeLinecap="round"
          />
          <path
            d="M 382 68 C 418 68, 410 176, 444 176"
            fill="none"
            stroke="rgba(255,255,255,0.52)"
            strokeWidth="8"
            strokeLinecap="round"
          />
          <path
            d="M 382 68 C 420 68, 408 266, 444 266"
            fill="none"
            stroke="rgba(255,255,255,0.4)"
            strokeWidth="6"
            strokeLinecap="round"
          />

          {/* Stage 2 -> Stage 3 ribbons */}
          <path
            d="M 762 68 C 794 68, 792 68, 824 68"
            fill="none"
            stroke="rgba(255,255,255,0.86)"
            strokeWidth="12"
            strokeLinecap="round"
          />
          <path
            d="M 762 68 C 798 68, 790 176, 824 176"
            fill="none"
            stroke="rgba(255,255,255,0.52)"
            strokeWidth="8"
            strokeLinecap="round"
          />
          <path
            d="M 762 68 C 800 68, 788 266, 824 266"
            fill="none"
            stroke="rgba(255,255,255,0.4)"
            strokeWidth="6"
            strokeLinecap="round"
          />
        </svg>

        {/* Left Obsidian Root Stub (matches reference dock bar) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-[51%] hidden h-[9px] w-4 -translate-y-1/2 rounded-r-[3px] bg-[var(--agx-ink)] lg:block"
        />

        {/* Three Horizontal Decomposition Columns */}
        <div className="relative z-10 grid grid-cols-1 gap-8 lg:grid-cols-3 lg:gap-12 lg:pl-10">
          {/* ─── STAGE 1: SIGNAL FEED ─── */}
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 pb-3">
              <div className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
                <span className="text-[13.5px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">
                  Signal Feed
                </span>
              </div>
              <span className="text-[12.5px] text-[var(--agx-ink-3)] tabular-nums">
                {pairLabel} · {interval}
              </span>
            </div>

            {/* Active Primary Solid-Black Rail */}
            <div
              className={`rounded-[12px] p-1 transition-shadow duration-150 ${
                selectedFill?.linkedNodeIds?.includes(signalNode?.id ?? "")
                  ? "ring-1 ring-[var(--agx-ink)]/30 bg-white/35"
                  : ""
              }`}
            >
              <div className="agx-rail-active w-full" />
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] tabular-nums">
                <span className="font-semibold text-[var(--agx-ink)]">{pairLabel}</span>
                <span className="text-black/15">|</span>
                <span className="font-medium text-[var(--agx-ink)]">{formatPrice(latestPrice)}</span>
                {priceChangePct !== undefined && (
                  <>
                    <span className="text-black/15">|</span>
                    <span
                      style={{
                        color: priceChangePct >= 0 ? "var(--agx-positive)" : "var(--agx-negative)",
                      }}
                    >
                      {formatPct(priceChangePct, true, 1)}
                    </span>
                  </>
                )}
                <span className="text-black/15">|</span>
                <span className="text-[var(--agx-ink-3)]">{dexLabel}</span>
              </div>

              {/* Inline Editable Signal Parameters */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {(signalNode?.fields ?? []).map((f) => (
                  <InlineNumberPill
                    key={f.inputKey}
                    field={f}
                    disabled={patching}
                    onCommit={onPatchField}
                  />
                ))}
                {(signalData?.indicators ?? []).map((ind) => (
                  <span
                    key={ind}
                    className="rounded-[6px] bg-black/[0.05] px-2 py-1 text-[11px] font-medium text-[var(--agx-ink-2)]"
                  >
                    {ind}
                  </span>
                ))}
              </div>
            </div>

            {/* Secondary Striped Paths: Alternate Starter Strategies / Market Feeds */}
            <div className="mt-6 space-y-5">
              {alternateTemplates.map((tpl, idx) => {
                const tplSig = tpl.visualGraph.nodes.find((n) => n.kind === "signal")?.data as SignalNodeData | undefined;
                const widthPct = idx === 0 ? "82%" : "58%";
                return (
                  <button
                    key={tpl.name}
                    type="button"
                    onClick={() => onLoadTemplate(tpl)}
                    className="group block w-full text-left"
                  >
                    <div className="agx-rail-striped" style={{ width: widthPct }} />
                    <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px]">
                      <span className="font-medium text-[var(--agx-ink)] group-hover:underline">
                        {tplSig?.pairLabel ?? tpl.displayName}
                      </span>
                      <span className="text-black/15">|</span>
                      <span className="text-[var(--agx-ink-2)]">{tpl.name}</span>
                      <span className="text-black/15">|</span>
                      <span className="text-[var(--agx-ink-3)]">Switch</span>
                    </div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={onOpenCode}
                className="group block w-full text-left"
              >
                <div className="agx-rail-striped w-[44%]" />
                <div className="mt-2 flex items-center gap-2 text-[11.5px] text-[var(--agx-ink-3)]">
                  <span className="font-medium text-[var(--agx-ink-2)]">indicators.wasm</span>
                  <span className="text-black/15">|</span>
                  <span>Offline TA-Lib sandbox</span>
                </div>
              </button>
            </div>
          </div>

          {/* ─── STAGE 2: TRIGGER LOGIC ─── */}
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 pb-3">
              <div className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
                <span className="text-[13.5px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">
                  Trigger Logic
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowCel((s) => !s)}
                className={`inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  showCel
                    ? "bg-[var(--agx-ink)] text-white"
                    : "text-[var(--agx-ink-3)] hover:bg-white/60 hover:text-[var(--agx-ink)]"
                }`}
              >
                <Code2 className="h-3 w-3" />
                <span>CEL</span>
              </button>
            </div>

            {/* Active Primary Solid-Black Rail: Entry Condition */}
            <div
              className={`rounded-[12px] p-1 transition-shadow duration-150 ${
                selectedFill?.linkedNodeIds?.includes(triggerNode?.id ?? "")
                  ? "ring-1 ring-[var(--agx-ink)]/30 bg-white/35"
                  : ""
              }`}
            >
              <div className="agx-rail-active w-full" />
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px]">
                <span className="font-semibold text-[var(--agx-ink)]">Entry</span>
                <span className="text-black/15">|</span>
                <span className="text-[var(--agx-ink-2)]">
                  {entryRule?.label ?? "Deterministic signal condition"}
                </span>
                {entryRule?.blockId && (
                  <>
                    <span className="text-black/15">|</span>
                    <span className="font-mono-code text-[11px] text-[var(--agx-ink-3)]">
                      #{entryRule.blockId}
                    </span>
                  </>
                )}
              </div>

              {showCel && entryRule?.expression && (
                <div className="font-mono-code mt-2 rounded-[8px] bg-black/[0.05] px-2.5 py-1.5 text-[11px] text-[var(--agx-ink)] break-all">
                  {entryRule.expression}
                </div>
              )}

              {/* Inline Editable Trigger Thresholds */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {(triggerNode?.fields ?? []).map((f) => (
                  <InlineNumberPill
                    key={f.inputKey}
                    field={f}
                    disabled={patching}
                    onCommit={onPatchField}
                  />
                ))}
              </div>
            </div>

            {/* Secondary Striped Paths: Exit Branches & Parameter Sweep Neighbors */}
            <div className="mt-6 space-y-5">
              {exitRules.slice(0, 1).map((rule) => (
                <div key={rule.blockId} className="group">
                  <div className="agx-rail-striped w-[88%]" />
                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px]">
                    <span className="font-medium text-[var(--agx-ink)]">Exit</span>
                    <span className="text-black/15">|</span>
                    <span className="text-[var(--agx-ink-2)]">{rule.label}</span>
                    <span className="text-black/15">|</span>
                    <span className="font-mono-code text-[11px] text-[var(--agx-ink-3)]">
                      #{rule.blockId}
                    </span>
                  </div>
                  {showCel && rule.expression && (
                    <div className="font-mono-code mt-1.5 rounded-[7px] bg-black/[0.045] px-2 py-1 text-[10.5px] text-[var(--agx-ink-2)] break-all">
                      {rule.expression}
                    </div>
                  )}
                </div>
              ))}

              {topSweepRows.map((row, idx) => (
                <button
                  key={`${row.paramKey}-${row.paramValue}-${idx}`}
                  type="button"
                  onClick={() => onApplySweep(row)}
                  className="group block w-full text-left"
                >
                  <div
                    className="agx-rail-striped"
                    style={{ width: idx === 0 ? "76%" : "56%" }}
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] tabular-nums">
                    <span className="font-medium text-[var(--agx-ink)] group-hover:underline">
                      {row.label}
                    </span>
                    <span className="text-black/15">|</span>
                    <span
                      style={{
                        color: row.totalReturnPct >= 0 ? "var(--agx-positive)" : "var(--agx-negative)",
                      }}
                    >
                      {formatPct(row.totalReturnPct)}
                    </span>
                    <span className="text-black/15">|</span>
                    <span className="text-[var(--agx-ink-3)]">{row.trades} trades</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* ─── STAGE 3: EXECUTION & DOOR ─── */}
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 pb-3">
              <div className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
                <span className="text-[13.5px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">
                  Execution &amp; Door
                </span>
              </div>
              <span className="inline-flex items-center gap-1 text-[12px] text-[var(--agx-ink-2)]">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--agx-positive)]" strokeWidth={1.8} />
                <span>{actionData?.protectionBadge ?? "Venue + Harness"}</span>
              </span>
            </div>

            {/* Active Primary Solid-Black Rail: Order + Protection */}
            <div
              className={`rounded-[12px] p-1 transition-shadow duration-150 ${
                selectedFill?.linkedNodeIds?.includes(actionNode?.id ?? "")
                  ? "ring-1 ring-[var(--agx-ink)]/30 bg-white/35"
                  : ""
              }`}
            >
              <div className="agx-rail-active w-full" />
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] tabular-nums">
                <span className="font-semibold text-[var(--agx-ink)]">
                  Buy {actionData?.baseSymbol ?? "SOL"}
                </span>
                <span className="text-black/15">|</span>
                <span className="text-[var(--agx-ink-2)]">
                  {actionData?.orderUsd !== undefined ? formatUsd(actionData.orderUsd, 0) : "$250"}
                </span>
                <span className="text-black/15">|</span>
                <span style={{ color: refusalsCount > 0 ? "var(--agx-negative)" : "var(--agx-positive)" }}>
                  {refusalsCount > 0 ? `${refusalsCount} refusal` : "0 refusals"}
                </span>
              </div>

              {/* Inline Editable Execution & Risk Parameters */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {(actionNode?.fields ?? []).map((f) => (
                  <InlineNumberPill
                    key={f.inputKey}
                    field={f}
                    disabled={patching}
                    onCommit={onPatchField}
                  />
                ))}
              </div>

              {/* Quick Execution Actions */}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenDeploy}
                  className="agx-pill-dark inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12px] font-medium"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>
                    {matchingDeployment?.status === "live"
                      ? "Manage Live Paper"
                      : "Review & Deploy"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={onOpenWallet}
                  className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12px] font-medium text-[var(--agx-ink)]"
                >
                  <Zap className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Paper Trade</span>
                </button>
              </div>
            </div>

            {/* Secondary Striped Paths: Cost Stress & Live Paper Orb Runtime */}
            <div className="mt-6 space-y-5">
              {stressRows.map((s, idx) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => onOpenReportTab("Stress test")}
                  className="group block w-full text-left"
                >
                  <div
                    className="agx-rail-striped"
                    style={{ width: idx === 0 ? "78%" : "58%" }}
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] tabular-nums">
                    <span className="font-medium text-[var(--agx-ink)] group-hover:underline">
                      {idx === 0 ? "2× Slippage" : "High Stress"}
                    </span>
                    <span className="text-black/15">|</span>
                    <span
                      style={{
                        color: s.totalReturnPct >= 0 ? "var(--agx-positive)" : "var(--agx-negative)",
                      }}
                    >
                      {formatPct(s.totalReturnPct)}
                    </span>
                    <span className="text-black/15">|</span>
                    <span className="text-[var(--agx-ink-3)]">
                      {s.feeBps ?? 30}bp / {s.slippageBps ?? 20}bp
                    </span>
                  </div>
                </button>
              ))}

              <button
                type="button"
                onClick={onOpenWallet}
                className="group block w-full text-left"
              >
                <div className="agx-rail-striped w-[50%]" />
                <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] tabular-nums">
                  <span className="font-medium text-[var(--agx-ink)] group-hover:underline">
                    {activeOrb?.name ?? "Solana Paper Orb"}
                  </span>
                  <span className="text-black/15">|</span>
                  <span className="text-[var(--agx-ink-2)]">
                    {formatUsd(activeOrb?.statement?.equityUsd ?? activeOrb?.statement?.cashUsdc ?? 10_000)}
                  </span>
                  <span className="text-black/15">|</span>
                  <span className="text-[var(--agx-ink-3)]">
                    {activeOrb?.reconciliation?.status ?? activeOrb?.status ?? "connected"}
                  </span>
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* Floating Single Dramatic Insights Card (reference signature piece) */}
        {showInsights && (
          <div className="mt-6 flex justify-center lg:pointer-events-auto lg:absolute lg:bottom-4 lg:left-[26%] lg:mt-0 lg:z-20">
            <InsightsCard
              backtest={backtest}
              check={check}
              orb={activeOrb}
              strategyTitle={strategy.name}
              onDismiss={onDismissInsights}
              onReview={
                (check?.refusals?.length ?? 0) > 0
                  ? () => onOpenReportTab("Diagnostics")
                  : onOpenDeploy
              }
              onApplySweep={onApplySweep}
              onInspectReconciliation={onOpenWallet}
            />
          </div>
        )}

        {/* Quiet status chip during replay */}
        {(backtesting || patching) && (
          <div className="pointer-events-none absolute right-3 top-2 inline-flex items-center gap-1.5 rounded-full bg-white/85 px-3 py-1 text-[11px] font-medium text-[var(--agx-ink-2)] shadow-sm">
            <Sparkles className="h-3 w-3 animate-pulse" />
            <span>{patching ? "Updating rule..." : "Replaying historical tape..."}</span>
          </div>
        )}
      </div>
    </section>
  );
}
