import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { controlsStyle, type Frame } from "../lib/frame";
import { AutoFit, useViewOwner } from "./AutoFit";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Hourglass, Radio, Zap } from "lucide-react";
import type {
  ActionNodeData,
  AgentixNode,
  AgentixStrategyFile,
  BacktestResponse,
  EditableField,
  SignalNodeData,
  TriggerNodeData,
  VisualGraph,
} from "../types";
import { displayField, fieldLabel, formatFieldValue, intervalWords, toStoredValue } from "../lib/plain";
import { formatPct, formatPrice } from "../utils/format";
import { Sparkline } from "./Sparkline";
import { clockTime } from "./ui";

type PatchFn = (inputKey: string, value: number) => void;

type CardKind = "signal" | "when" | "do";

type CardData = {
  kind: CardKind;
  source?: string;
  title: React.ReactNode;
  status?: { label: string; tone: "on" | "off" };
  fields: EditableField[];
  body?: React.ReactNode;
  onPatch: PatchFn;
  busy: boolean;
  hasIn: boolean;
  hasOut: boolean;
};

const KIND_META: Record<CardKind, { label: string; Icon: typeof Radio }> = {
  signal: { label: "Signal", Icon: Radio },
  when: { label: "When", Icon: Hourglass },
  do: { label: "Do", Icon: Zap },
};

/** One number on a card; click to edit, Enter to apply (re-tests on past prices). */
function NumberPill({ field, onPatch, busy }: { field: EditableField; onPatch: PatchFn; busy: boolean }) {
  const shown = displayField(field);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(shown.value));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(String(displayField(field).value));
  }, [field, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const n = Number(draft);
    if (!Number.isFinite(n) || n === Number(shown.value)) return;
    const clamped = Math.min(shown.max ?? Infinity, Math.max(shown.min ?? -Infinity, n));
    onPatch(field.inputKey, toStoredValue(field, clamped));
  };

  return (
    <span className="nodrag inline-flex items-center gap-1 text-[11.5px] text-[var(--agx-ink-2)]">
      <span>{fieldLabel(field)}</span>
      {editing ? (
        <input
          ref={inputRef}
          type="number"
          value={draft}
          step={shown.step}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setEditing(false);
          }}
          className="h-[22px] w-[64px] rounded-[6px] border border-[var(--agx-hairline-strong)] bg-white px-1.5 text-[11.5px] font-medium tabular-nums text-[var(--agx-ink)] outline-none"
        />
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => setEditing(true)}
          title="Click to change"
          className="h-[22px] rounded-[6px] bg-black/[0.055] px-1.5 font-medium tabular-nums text-[var(--agx-ink)] transition-colors hover:bg-black/10"
        >
          {formatFieldValue(field)}
        </button>
      )}
    </span>
  );
}

const FlowCard = memo(function FlowCard({ data }: NodeProps<Node<CardData>>) {
  const meta = KIND_META[data.kind];
  return (
    <div className="w-[264px] rounded-[16px] border border-white/80 bg-[rgba(250,249,249,0.9)] backdrop-blur-md shadow-[0_1px_2px_rgba(25,23,24,0.05),0_12px_28px_-18px_rgba(25,23,24,0.25)]">
      {data.hasIn && <Handle type="target" position={Position.Left} className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />}
      <div className="flex items-center justify-between px-3 pt-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--agx-ink-3)]">
          <meta.Icon className="h-3 w-3" strokeWidth={1.8} />
          {meta.label}
        </span>
        {data.status && (
          <span
            className="rounded-[5px] px-1.5 py-px text-[10.5px] font-medium"
            style={{ background: "rgba(25,23,24,0.06)", color: data.status.tone === "on" ? "var(--agx-ink)" : "var(--agx-ink-3)" }}
          >
            {data.status.label}
          </span>
        )}
      </div>
      <div className="px-3 pb-3 pt-1">
        <div className="text-[13.5px] font-medium leading-snug text-[var(--agx-ink)]">{data.title}</div>
        {data.fields.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-x-2.5 gap-y-1.5">
            {data.fields.map((f) => (
              <NumberPill key={f.inputKey} field={f} onPatch={data.onPatch} busy={data.busy} />
            ))}
          </div>
        )}
        {data.body}
        {data.source && <div className="mt-2.5 border-t border-[var(--agx-hairline)] pt-2 text-[10.5px] text-[var(--agx-ink-3)]">{data.source}</div>}
      </div>
      {data.hasOut && <Handle type="source" position={Position.Right} className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />}
    </div>
  );
});

const EmptySummaryNode = memo(function EmptySummaryNode({ data }: NodeProps<Node<{ onOpenTree?: () => void }>>) {
  return (
    <div className="agx-tile w-[360px] rounded-[18px] p-5 text-center">
      <p className="text-[13.5px] font-medium text-[var(--agx-ink)]">Nothing to summarize yet</p>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">
        Add steps on Full tree — or describe your rules in Agent — and a plain-English summary will build from what you actually wrote.
      </p>
      {data.onOpenTree && (
        <button type="button" onClick={data.onOpenTree} className="nodrag agx-pill-dark mt-4 h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium">
          Open Full tree
        </button>
      )}
    </div>
  );
});

const nodeTypes = { card: FlowCard, empty: EmptySummaryNode };

interface FlowCanvasProps {
  strategy: AgentixStrategyFile;
  graph: VisualGraph;
  backtest: BacktestResponse | null;
  days: number;
  busy: boolean;
  failed?: boolean;
  onPatch: PatchFn;
  onOpenTree?: () => void;
  frame?: Frame | null;
}

function countRealSteps(node: AgentixNode, isRoot = true): number {
  if (node.kind === "line") {
    const inner = node.children.reduce((n, c) => n + countRealSteps(c, false), 0);
    return isRoot ? inner : inner + (node.state || node.each ? 1 : 0);
  }
  if (node.kind === "all" || node.kind === "race" || node.kind === "watch") {
    return 1 + node.children.reduce((n, c) => n + countRealSteps(c, false), 0);
  }
  if (node.kind === "if") {
    return 1 + node.then.reduce((n, c) => n + countRealSteps(c, false), 0) + (node.else ?? []).reduce((n, c) => n + countRealSteps(c, false), 0);
  }
  return 1;
}

export function FlowCanvas({ strategy, graph, backtest, days, busy, failed, onPatch, onOpenTree, frame }: FlowCanvasProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [inited, setInited] = useState(false);
  const [placed, setPlaced] = useState(false);
  const placeOnce = useCallback(() => setPlaced(true), []);
  const view = useViewOwner();
  const totalSteps = useMemo(() => countRealSteps(strategy.tree), [strategy.tree]);
  const { nodes, edges, omitted } = useMemo(() => {
    const signalNode = graph.nodes.find((n) => n.kind === "signal");
    const triggerNode = graph.nodes.find((n) => n.kind === "trigger");
    const actionNode = graph.nodes.find((n) => n.kind === "action");
    const signal = signalNode?.data as SignalNodeData | undefined;
    const trigger = triggerNode?.data as TriggerNodeData | undefined;
    const action = actionNode?.data as ActionNodeData | undefined;

    const hasPair = Boolean(signal?.pair?.[0] && signal?.pair?.[1]);
    const hasRooms = Object.keys(strategy.rooms ?? {}).length > 0;
    const base = hasPair ? (action?.baseSymbol || signal?.pairLabel.split("/")[0]?.trim() || "") : "";

    const entryRule = trigger?.rules.find((r) => r.role === "entry");
    const exitRule = trigger?.rules.find((r) => r.role === "exit");
    const hasEntryCall = Boolean(action?.entryBlockId);
    const hasExitCall = Boolean(action?.exitBlockId || action?.stopBlockId);
    const rulePillKeys = new Set((trigger?.rules ?? []).flatMap((r) => r.pills.map((p) => p.inputKey)));
    const actionFields = (actionNode?.fields ?? []).filter((f) => !rulePillKeys.has(f.inputKey));

    const fills = backtest?.fills ?? [];
    const buys = fills.filter((f) => f.side === "buy").length;
    const sells = fills.filter((f) => f.side === "sell");
    const realized = sells.reduce((sum, f) => sum + (f.pnlUsd ?? 0), 0);
    const tested = Boolean(backtest);
    const timesLabel = (n: number) => (n === 0 ? `Never in ${days}d` : `${n}× in ${days}d`);

    const closes = (backtest?.bars ?? []).map((b) => b.close);
    const lastAt = backtest?.bars.at(-1)?.at;
    const priceThread = signal?.orb || "";
    const usesIndicators = (signal?.indicators ?? []).length > 0;
    const last = closes.at(-1) ?? signal?.latestPrice;
    const first = closes[0];
    const change = last !== undefined && first ? ((last - first) / first) * 100 : signal?.priceChangePct;

    const common = { onPatch, busy };
    const card = (id: string, x: number, y: number, data: Omit<CardData, "onPatch" | "busy">): Node<CardData> => ({
      id,
      type: "card",
      position: { x, y },
      data: { ...data, ...common },
      draggable: false,
      selectable: false,
    });

    const nodesOut: Node<CardData>[] = [];
    const edgesOut: Edge[] = [];
    const ids = new Set<string>();
    const addCard = (id: string, x: number, y: number, data: Omit<CardData, "onPatch" | "busy">) => {
      nodesOut.push(card(id, x, y, data));
      ids.add(id);
    };

    const hasTopBranch = Boolean(entryRule || hasEntryCall);
    const hasBottomBranch = Boolean(exitRule || hasExitCall);
    const signalY = hasTopBranch && hasBottomBranch ? 95 : 0;

    if (hasPair || hasRooms) {
      addCard("signal", 0, signalY, {
        kind: "signal",
        source: priceThread ? `From the ${priceThread} thread, in its own sandbox` : "No market thread connected yet",
        title: hasPair ? `${signal!.pairLabel} price` : "Market stream",
        fields: signalNode?.fields ?? [],
        hasIn: false,
        hasOut: hasTopBranch || hasBottomBranch,
        body: (
          <div className="mt-2.5 rounded-[10px] bg-black/[0.035] px-2.5 pb-1.5 pt-2">
            {closes.length > 1 ? (
              <>
                <div className="flex items-baseline justify-between">
                  <span className="text-[16px] font-medium tabular-nums text-[var(--agx-ink)]">{last !== undefined ? formatPrice(last) : "—"}</span>
                  {change !== undefined && (
                    <span className="text-[11px] font-medium tabular-nums" style={{ color: change >= 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
                      {formatPct(change)} · {days}d
                    </span>
                  )}
                </div>
                <Sparkline values={closes} height={34} />
                <div className="text-[10.5px] text-[var(--agx-ink-3)]">
                  {closes.length} {intervalWords(signal?.interval)} · last {clockTime(lastAt)}
                </div>
              </>
            ) : (
              <div className="py-2 text-[11.5px] text-[var(--agx-ink-3)]">
                {!hasPair || !hasRooms
                  ? "Connect a pair and bars room in Setup to load prices."
                  : tested
                    ? "No price data for this pair."
                    : failed
                      ? "The replay failed."
                      : `Run a replay in Backtest to load ${intervalWords(signal?.interval)}.`}
              </div>
            )}
          </div>
        ),
      });
    }

    if (entryRule) {
      addCard("entry", 330, 0, {
        kind: "when",
        source: usesIndicators ? `Indicators: ${(signal?.indicators ?? []).join(", ")}` : "Checked on every candle",
        title: <>Buy when {lowerFirst(entryRule.label)}</>,
        status: tested ? { label: timesLabel(buys), tone: buys > 0 ? "on" : "off" } : undefined,
        fields: entryRule.pills,
        hasIn: ids.has("signal"),
        hasOut: hasEntryCall,
      });
    }

    if (hasEntryCall) {
      addCard("buy", entryRule ? 660 : 330, 0, {
        kind: "do",
        source: "Checked against your guardrails before it goes out",
        title: action?.orderUsd ? (
          <>
            Buy <span className="tabular-nums">${action.orderUsd.toLocaleString("en-US")}</span>
            {base ? ` of ${base}` : ""}
          </>
        ) : action?.orderQty ? (
          <>
            Buy <span className="tabular-nums">{action.orderQty.toLocaleString("en-US")}</span>
            {base ? ` ${base}` : ""}
          </>
        ) : (
          <>{base ? `Buy ${base}` : "Place order"}</>
        ),
        fields: actionFields,
        hasIn: ids.has("entry") || ids.has("signal"),
        hasOut: false,
        body: protectionWords(action?.protectionPosture) ? (
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--agx-ink-3)]">{protectionWords(action?.protectionPosture)}</p>
        ) : undefined,
      });
    }

    const exitY = hasTopBranch ? 205 : 0;
    if (exitRule) {
      addCard("exit", 330, exitY, {
        kind: "when",
        source: "Checked on every candle",
        title: <>Sell when {lowerFirst(exitRule.label)}</>,
        status: tested ? { label: timesLabel(sells.length), tone: sells.length > 0 ? "on" : "off" } : undefined,
        fields: exitRule.pills,
        hasIn: ids.has("signal"),
        hasOut: hasExitCall,
      });
    }

    if (hasExitCall) {
      addCard("sell", exitRule ? 660 : 330, exitY, {
        kind: "do",
        title: <>{base ? `Sell all ${base}` : "Close position"}</>,
        fields: [],
        hasIn: ids.has("exit") || ids.has("signal"),
        hasOut: false,
        body:
          tested && sells.length > 0 ? (
            <p className="mt-1.5 text-[11.5px] text-[var(--agx-ink-2)]">
              Closed {sells.length} {sells.length === 1 ? "trade" : "trades"} ·{" "}
              <span className="font-medium tabular-nums" style={{ color: realized >= 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
                {realized >= 0 ? "+" : "−"}${Math.abs(realized).toFixed(2)}
              </span>
            </p>
          ) : protectionWords(action?.protectionPosture) ? (
            <p className="mt-1.5 text-[11px] text-[var(--agx-ink-3)]">Also sells if the stop-loss is hit.</p>
          ) : undefined,
      });
    }

    const edge = (id: string, source: string, target: string, width: number) => {
      if (!ids.has(source) || !ids.has(target)) return;
      edgesOut.push({
        id,
        source,
        target,
        type: "default",
        style: { stroke: "rgba(255,255,255,0.92)", strokeWidth: width, strokeLinecap: "round" },
      });
    };
    edge("s-e", "signal", "entry", 9);
    edge("e-b", "entry", "buy", 9);
    if (!ids.has("entry")) edge("s-b", "signal", "buy", 9);
    edge("s-x", "signal", "exit", 6);
    edge("x-s", "exit", "sell", 6);
    if (!ids.has("exit")) edge("s-s", "signal", "sell", 6);

    const shownStepCount = (entryRule ? 1 : 0) + (hasEntryCall ? 1 : 0) + (exitRule ? 1 : 0) + (hasExitCall ? 1 : 0);
    return { nodes: nodesOut, edges: edgesOut, omitted: Math.max(0, totalSteps - shownStepCount) };
  }, [strategy, graph, backtest, days, busy, failed, onPatch, totalSteps]);

  const isEmpty = totalSteps === 0 || nodes.length === 0;
  const displayNodes: Node[] = useMemo(
    () =>
      isEmpty
        ? [{ id: "@empty", type: "empty", position: { x: 0, y: 0 }, data: { onOpenTree }, draggable: false, selectable: false }]
        : nodes,
    [isEmpty, nodes, onOpenTree],
  );
  const displayEdges: Edge[] = isEmpty ? [] : edges;

  useEffect(() => {
    if (!inited || view.touched.current) return;
    window.dispatchEvent(new Event("agx-refit"));
  }, [isEmpty, inited, view.touched]);

  return (
    <div ref={boxRef} className={`relative h-full w-full transition-opacity duration-200 ${placed ? "opacity-100" : "opacity-0"}`}>
      <ReactFlow
        style={{ background: "transparent" }}
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        fitView={!frame}
        onInit={() => setInited(true)}
        onMoveStart={view.onMoveStart}
        fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
        minZoom={0.4}
        maxZoom={1.6}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        panOnScroll
        zoomOnScroll={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="rgba(25,23,24,0.14)" />
        <Controls showInteractive={false} position="bottom-left" style={controlsStyle(frame)} onZoomIn={view.onZoom} onZoomOut={view.onZoom} onFitView={view.onFit} />
        <AutoFit box={boxRef} frame={frame} inited={inited} onPlaced={placeOnce} gap={48} touched={view.touched} />
      </ReactFlow>
      {!isEmpty && omitted > 0 && onOpenTree && (
        <button
          type="button"
          onClick={onOpenTree}
          style={{ right: frame ? frame.right + 16 : 16, bottom: frame ? frame.bottom + 32 : 32 }}
          className="agx-pill absolute z-10 rounded-full px-3 py-1 text-[11.5px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
        >
          Simplified view · +{omitted} more {omitted === 1 ? "step" : "steps"} in Full tree
        </button>
      )}
    </div>
  );
}


function protectionWords(posture?: ActionNodeData["protectionPosture"]): string | null {
  switch (posture) {
    case "venue_and_harness":
    case "venue":
      return "Places a stop-loss order right after it buys.";
    case "harness_only":
      return "Agentix watches the price and sells if it hits the stop.";
    default:
      return null;
  }
}

function lowerFirst(s: string): string {
  if (!s) return s;
  if (/^[A-Z]{2,}/.test(s)) return s;
  return s[0]!.toLowerCase() + s.slice(1);
}
