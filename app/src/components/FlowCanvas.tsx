import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { controlsStyle, fitIntoSpot, fitWhenMeasured, type Frame } from "../lib/frame";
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

const nodeTypes = { card: FlowCard };

interface FlowCanvasProps {
  graph: VisualGraph;
  backtest: BacktestResponse | null;
  days: number;
  busy: boolean;
  failed?: boolean;
  onPatch: PatchFn;
  frame?: Frame | null;
}

export function FlowCanvas({ graph, backtest, days, busy, failed, onPatch, frame }: FlowCanvasProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [inited, setInited] = useState(false);
  const [placed, setPlaced] = useState(false);
  const placeOnce = useCallback(() => setPlaced(true), []);
  const { nodes, edges } = useMemo(() => {
    const signalNode = graph.nodes.find((n) => n.kind === "signal");
    const triggerNode = graph.nodes.find((n) => n.kind === "trigger");
    const actionNode = graph.nodes.find((n) => n.kind === "action");
    const signal = signalNode?.data as SignalNodeData | undefined;
    const trigger = triggerNode?.data as TriggerNodeData | undefined;
    const action = actionNode?.data as ActionNodeData | undefined;
    const base = action?.baseSymbol ?? signal?.pairLabel.split("/")[0]?.trim() ?? "";

    const entryRule = trigger?.rules.find((r) => r.role === "entry");
    const exitRule = trigger?.rules.find((r) => r.role === "exit");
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
    const priceThread = signal?.orb ?? "price";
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

    const nodesOut: Node<CardData>[] = [
      card("signal", 0, 95, {
        kind: "signal",
        source: `From the ${priceThread} thread, in its own sandbox`,
        title: `${signal?.pairLabel ?? base} price`,
        fields: signalNode?.fields ?? [],
        hasIn: false,
        hasOut: true,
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
                {tested ? "No price data for this pair." : failed ? "The replay failed." : `Loading ${intervalWords(signal?.interval)}…`}
              </div>
            )}
          </div>
        ),
      }),
      card("entry", 330, 0, {
        kind: "when",
        source: usesIndicators ? `Indicators: ${(signal?.indicators ?? []).join(", ")}` : "Checked on every candle",
        title: <>Buy when {lowerFirst(entryRule?.label ?? "the entry rule is met")}</>,
        status: tested ? { label: timesLabel(buys), tone: buys > 0 ? "on" : "off" } : undefined,
        fields: entryRule?.pills ?? [],
        hasIn: true,
        hasOut: true,
      }),
      card("buy", 660, 0, {
        kind: "do",
        source: "Checked against your guardrails before it goes out",
        title: (
          action?.orderUsd ? (
            <>
              Buy <span className="tabular-nums">${action.orderUsd.toLocaleString("en-US")}</span> of {base}
            </>
          ) : (
            <>Buy {base}</>
          )
        ),
        fields: actionFields,
        hasIn: true,
        hasOut: false,
        body: protectionWords(action?.protectionPosture) ? (
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--agx-ink-3)]">
            {protectionWords(action?.protectionPosture)}
          </p>
        ) : undefined,
      }),
      card("exit", 330, 205, {
        kind: "when",
        source: "Checked on every candle",
        title: <>Sell when {lowerFirst(exitRule?.label ?? "the exit rule is met")}</>,
        status: tested ? { label: timesLabel(sells.length), tone: sells.length > 0 ? "on" : "off" } : undefined,
        fields: exitRule?.pills ?? [],
        hasIn: true,
        hasOut: true,
      }),
      card("sell", 660, 205, {
        kind: "do",
        title: <>Sell all {base}</>,
        fields: [],
        hasIn: true,
        hasOut: false,
        body: tested && sells.length > 0 ? (
          <p className="mt-1.5 text-[11.5px] text-[var(--agx-ink-2)]">
            Closed {sells.length} {sells.length === 1 ? "trade" : "trades"} ·{" "}
            <span className="font-medium tabular-nums" style={{ color: realized >= 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
              {realized >= 0 ? "+" : "−"}${Math.abs(realized).toFixed(2)}
            </span>
          </p>
        ) : (
          protectionWords(action?.protectionPosture) ? <p className="mt-1.5 text-[11px] text-[var(--agx-ink-3)]">Also sells if the stop-loss is hit.</p> : undefined
        ),
      }),
    ];

    const edge = (id: string, source: string, target: string, width: number): Edge => ({
      id,
      source,
      target,
      type: "default",
      style: { stroke: "rgba(255,255,255,0.92)", strokeWidth: width, strokeLinecap: "round" },
    });
    return {
      nodes: nodesOut,
      edges: [edge("s-e", "signal", "entry", 9), edge("e-b", "entry", "buy", 9), edge("s-x", "signal", "exit", 6), edge("x-s", "exit", "sell", 6)],
    };
  }, [graph, backtest, days, busy, failed, onPatch]);

  return (
    <div ref={boxRef} className={`h-full w-full transition-opacity duration-200 ${placed ? "opacity-100" : "opacity-0"}`}>
      <ReactFlow
        key={graph.strategyName}
        style={{ background: "transparent" }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView={!frame}
        onInit={() => setInited(true)}
        fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
        minZoom={0.4}
        maxZoom={1.6}
        nodesConnectable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        panOnScroll
        zoomOnScroll={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="rgba(25,23,24,0.14)" />
        <Controls showInteractive={false} position="bottom-left" style={controlsStyle(frame)} onFitView={() => requestAnimationFrame(() => window.dispatchEvent(new Event("agx-refit")))} />
        <AutoFit box={boxRef} frame={frame} inited={inited} onPlaced={placeOnce} />
      </ReactFlow>
    </div>
  );
}

/** Fit the cards once they are measured, and again whenever the canvas changes size. */
function AutoFit({ box, frame, inited, onPlaced }: { box: React.RefObject<HTMLDivElement | null>; frame?: Frame | null; inited: boolean; onPlaced: () => void }) {
  const flow = useReactFlow();
  const ready = inited;
  useEffect(() => {
    if (!ready) return;
    const fit = () => {
      const done = frame ? fitIntoSpot(flow, frame, 48, 0.6, 1) : (void flow.fitView({ padding: 0.08, maxZoom: 1 }), true);
      if (done) onPlaced();
      return done;
    };
    const stops: (() => void)[] = [fitWhenMeasured(fit)];
    const again = () => stops.push(fitWhenMeasured(fit));
    window.addEventListener("agx-refit", again);
    const ro = box.current ? new ResizeObserver(again) : null;
    if (box.current) ro?.observe(box.current);
    return () => {
      stops.forEach((stop) => stop());
      ro?.disconnect();
      window.removeEventListener("agx-refit", again);
    };
  }, [ready, flow, box, frame, onPlaced]);
  return null;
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
