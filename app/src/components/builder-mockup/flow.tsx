import * as React from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { motion } from "framer-motion";
import { AlertTriangle, Clock, Flag, GitBranch, Layers, Newspaper, Scale, ShieldAlert, ShoppingCart, TrendingUp, Waves } from "lucide-react";

import { cn } from "@/utils";

import { BLOCKS, MISSIONS, TOKEN_PATH, checkStrategy, stopPrice, testStats, type BlockId, type Mode, type Params } from "./data";
import { Sentence } from "./sentences";
import { useBuilder, useNav } from "./state";
import { HealthBar, StateBadge, Stepper } from "./ui";

const ICON: Record<BlockId, React.ComponentType<{ className?: string }>> = {
  trend: TrendingUp,
  dip: Waves,
  size: Scale,
  buy: GitBranch,
  buy_full: ShoppingCart,
  buy_half: ShoppingCart,
  manage: Layers,
  stop: ShieldAlert,
  target: Flag,
  stalled: Clock,
  news: Newspaper,
};

const KIND_LABEL: Record<string, string> = {
  logic: "Logic",
  listen: "Listen",
  order: "Order",
  group: "Group",
};

// ── Where everything sits ───────────────────────────────────────────────────────────────────────

const CARD_W = 268;
const POS: Partial<Record<BlockId, { x: number; y: number }>> = {
  trend: { x: 0, y: 40 },
  dip: { x: 316, y: 40 },
  size: { x: 632, y: 40 },
  buy_full: { x: 980, y: 66 },
  buy_half: { x: 980, y: 276 },
  stop: { x: 24, y: 540 },
  target: { x: 330, y: 540 },
  stalled: { x: 636, y: 540 },
  news: { x: 942, y: 540 },
};
const BUY_FRAME = { x: 948, y: 0, w: 332, h: 486 };
const MANAGE_FRAME = { x: 0, y: 496, w: 1240, h: 268 };

/** The centre of a card, where the moving token stops. */
const centre = (id: BlockId) => {
  const p = POS[id]!;
  return { x: p.x + CARD_W / 2 - 16, y: p.y + 92 };
};

// ── Card ────────────────────────────────────────────────────────────────────────────────────────

type CardData = { id: BlockId; mode: Mode };

function bigNumber(id: BlockId, mode: Mode, p: Params) {
  const stats = testStats(p);
  const b = BLOCKS[id];
  if (mode === "build") {
    const value = id === "stop" ? `$${stopPrice(p).toFixed(2)}` : id === "dip" ? (p.rsi > 41 ? "true" : "false") : b.build.value;
    const tone = value === "true" ? "text-emerald-500" : value === "false" ? "text-muted-foreground" : value === "can't say" ? "text-muted-foreground/70 italic" : "text-foreground";
    return { main: value, tone, caption: "now", share: value === "true" ? 1 : value === "false" ? 0.2 : 0.5 };
  }
  const scale = stats.trades / 41;
  const passed =
    id === "trend"
      ? stats.trendPassed
      : id === "dip"
        ? stats.dipPassed
        : id === "stop"
          ? Math.round(((stats.trades - stats.wins) * 15) / 19)
          : id === "target"
            ? Math.round(stats.wins * 0.9)
            : Math.round(b.test.passed * scale);
  const runs = id === "trend" ? stats.bars : id === "dip" ? stats.trendPassed : Math.round(b.test.runs * scale);
  return { main: passed.toLocaleString(), tone: "text-foreground", caption: `of ${runs.toLocaleString()} runs`, share: passed / Math.max(1, runs) };
}

function CardNode({ data, selected }: NodeProps<Node<CardData>>) {
  const { id, mode } = data;
  const b = BLOCKS[id];
  const Icon = ICON[id];
  const p = useBuilder((s) => s.params);
  const inactive = useBuilder((s) => !!s.inactiveBlocks[id]);
  const n = bigNumber(id, mode, p);
  const refusals = checkStrategy(p).filter((r) => r.block === id);
  const hasError = refusals.some((r) => r.severity === "error");
  const hasDraft = refusals.some((r) => r.severity === "draft");
  const here = mode === "live" ? MISSIONS.filter((m) => (m.state === "in_trade" || m.state === "exploring") && m.at === id) : [];
  const { search } = useNav();
  const isSel = selected || search.block === id;

  return (
    <div
      data-testid={`card-${id}`}
      className={cn(
        "group relative w-[268px] cursor-pointer rounded-2xl border bg-card text-card-foreground shadow-sm transition-[border-color,box-shadow,opacity] duration-150 ease-out",
        inactive && "opacity-55",
        hasError
          ? "border-red-500/70 ring-2 ring-red-500/20"
          : isSel
            ? "border-primary shadow-lg ring-4 ring-primary/15"
            : "border-border hover:border-primary/40 hover:shadow-md",
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-2 !border-0 !bg-muted-foreground/40" />
      <Handle type="source" position={Position.Right} className="!size-2 !border-0 !bg-muted-foreground/40" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!opacity-0" />

      <div className="flex items-center gap-1.5 px-4 pt-3 text-[11px] font-medium text-muted-foreground">
        <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] font-semibold text-foreground/80 tabular-nums">{b.number}</span>
        <Icon className="size-3.5 shrink-0" />
        <span className={cn("font-semibold text-foreground", inactive && "line-through")}>{b.title}</span>
        <span className="text-muted-foreground/60">/ {KIND_LABEL[b.kind]}</span>
        {hasError ? (
          <span className="ml-auto inline-flex items-center gap-0.5 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400" title={refusals[0]?.reason}>
            <AlertTriangle className="size-3" /> check
          </span>
        ) : hasDraft ? (
          <span className="ml-auto rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">draft</span>
        ) : mode === "live" ? (
          <StateBadge state={inactive ? "idle" : b.live} className="ml-auto" />
        ) : null}
      </div>

      {/* Composer metadata strip: tags, bound, ask, inactive */}
      {b.tags?.length || b.bound || b.askSummary || inactive ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1 px-4 text-[10px]">
          {b.tags?.map((t) => (
            <span key={t} className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">
              .{t}
            </span>
          ))}
          {b.bound ? <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">bound: {b.bound}</span> : null}
          {b.askSummary ? <span className="rounded bg-muted/80 px-1.5 py-0.5 text-muted-foreground">{b.askSummary}</span> : null}
          {inactive ? <span className="rounded bg-zinc-500/15 px-1.5 py-0.5 font-medium text-zinc-500">active: false</span> : null}
        </div>
      ) : null}

      <div className="px-4 pt-2 text-[13px] leading-relaxed text-foreground/85">
        <Sentence id={id} />
      </div>

      <div className="mt-3 flex items-end justify-between border-t border-dashed border-border/80 px-4 pt-2.5 pb-3">
        {mode === "live" ? (
          <div className="flex min-h-9 items-center gap-1.5">
            {here.length ? (
              here.map((m) => (
                <span key={m.id} className="rounded-full bg-primary px-2 py-0.5 font-outfit text-[11px] font-bold text-primary-foreground shadow">
                  #{m.id}
                </span>
              ))
            ) : (
              <span className="text-[11px] text-muted-foreground">no mission here</span>
            )}
          </div>
        ) : (
          <div>
            <div className={cn("font-outfit text-[28px] leading-none font-medium tracking-tight tabular-nums", n.tone)}>{n.main}</div>
            <div className="mt-1 text-[10.5px] text-muted-foreground">{mode === "test" ? n.caption : `${n.caption} · ${b.build.why.split(".")[0]}`}</div>
          </div>
        )}
        {mode === "test" ? (
          <div className="flex flex-col items-end gap-1">
            <span className="text-[10px] text-muted-foreground">pass rate</span>
            <HealthBar share={Math.min(1, n.share * (id === "trend" ? 1 : 3))} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── Frames: an `if` as labelled branches, an `all` as parallel lanes marked "race" ──────────────

type FrameData = { kind: "if" | "all"; id: BlockId; w: number; h: number; mode: Mode };

function FrameNode({ data }: NodeProps<Node<FrameData>>) {
  const { search } = useNav();
  const calmPct = useBuilder((s) => s.params.calmPct);
  const eachEnabled = useBuilder((s) => s.params.eachEnabled);
  const set = useBuilder((s) => s.set);
  const sel = search.block === data.id;
  const b = BLOCKS[data.id];
  return (
    <div
      data-testid={`frame-${data.id}`}
      style={{ width: data.w, height: data.h }}
      className={cn(
        "relative rounded-[22px] border-2 border-dashed transition-colors duration-150",
        data.kind === "if" ? "border-violet-400/40 bg-violet-500/[0.04]" : "border-sky-400/40 bg-sky-500/[0.04]",
        sel && "border-primary/70",
      )}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <div className="absolute -top-3 left-5 flex items-center gap-2 rounded-full border bg-background px-2.5 py-0.5 text-[11px] font-semibold shadow-sm">
        <span className="font-mono text-[10px] text-muted-foreground">{b.number}</span>
        <span className={data.kind === "if" ? "text-violet-500" : "text-sky-500"}>{data.kind === "if" ? "IF" : "ALL"}</span>
        <span>{b.title}</span>
        {eachEnabled ? <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] text-primary">each: bars (3)</span> : null}
        {data.mode === "live" ? <StateBadge state={b.live} /> : null}
      </div>
      {data.kind === "if" ? (
        <>
          <div className="absolute top-7 left-4 flex items-center gap-1.5 text-[11px] font-semibold text-violet-500">
            <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5">1.4a calm</span>
            <span className="font-normal text-muted-foreground">ATR under</span>
            <Stepper value={calmPct} step={0.5} min={1} max={8} format={(v) => `${v}%`} onChange={(v) => set("calmPct", v)} />
            <span className="font-normal text-muted-foreground">of price</span>
          </div>
          <div className="absolute top-[248px] left-4 flex items-center gap-1.5 text-[11px] font-semibold text-violet-500">
            <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5">1.4b wild</span>
            <span className="font-normal text-muted-foreground">fallback branch</span>
          </div>
          <div className="absolute right-4 bottom-3 text-[10.5px] text-muted-foreground">no_return on orders · buys once per mission</div>
        </>
      ) : (
        <>
          <div className="absolute top-3 right-5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-sky-500 uppercase">
            <span aria-hidden="true">⇉</span>
            race · first to pass sets .exits active = false
          </div>
          {[1, 2, 3].map((i) => (
            <div key={i} className="absolute top-12 bottom-4 w-px bg-sky-400/25" style={{ left: 18 + i * 306 }} />
          ))}
        </>
      )}
    </div>
  );
}

// ── The mission token, moving along the flow in Live ────────────────────────────────────────────

function TokenNode() {
  const pts = TOKEN_PATH.map(centre);
  return (
    <motion.div
      className="pointer-events-none relative"
      initial={{ x: pts[0]!.x, y: pts[0]!.y }}
      animate={{ x: pts.map((p) => p.x), y: pts.map((p) => p.y) }}
      transition={{ duration: 9, repeat: Infinity, ease: "easeInOut", times: pts.map((_, i) => i / (pts.length - 1)) }}
    >
      <span className="absolute inset-0 -m-2 rounded-full bg-primary/30 motion-safe:animate-ping" />
      <span className="relative grid h-8 w-14 place-items-center rounded-full bg-primary font-outfit text-xs font-bold text-primary-foreground shadow-lg ring-4 ring-primary/25">
        #42
      </span>
    </motion.div>
  );
}

const nodeTypes = { card: CardNode, frame: FrameNode, token: TokenNode };

export function Flow({ mode }: { mode: Mode }) {
  const { go, search } = useNav();
  const insight = useBuilder((s) => s.insight);
  const wrap = React.useRef<HTMLDivElement>(null);
  const rf = React.useRef<ReactFlowInstance | null>(null);

  const fitOptions = React.useMemo(
    () => ({
      padding: { top: "44px" as const, left: "16px" as const, right: (insight === "open" ? "244px" : "24px") as `${number}px`, bottom: (mode === "live" ? "20px" : "52px") as `${number}px` },
      duration: 200,
    }),
    [insight, mode],
  );

  const fit = React.useCallback(() => void rf.current?.fitView(fitOptions), [fitOptions]);

  // Refit when canvas resizes or InsightCard is dismissed/reopened.
  React.useEffect(() => {
    fit();
  }, [fit]);

  React.useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  const nodes = React.useMemo<Node[]>(() => {
    const out: Node[] = [
      { id: "f-buy", type: "frame", position: { x: BUY_FRAME.x, y: BUY_FRAME.y }, data: { kind: "if", id: "buy", w: BUY_FRAME.w, h: BUY_FRAME.h, mode }, zIndex: -1, selectable: false },
      { id: "f-manage", type: "frame", position: { x: MANAGE_FRAME.x, y: MANAGE_FRAME.y }, data: { kind: "all", id: "manage", w: MANAGE_FRAME.w, h: MANAGE_FRAME.h, mode }, zIndex: -1, selectable: false },
    ];
    for (const [id, pos] of Object.entries(POS)) out.push({ id, type: "card", position: pos, data: { id, mode } });
    if (mode === "live") out.push({ id: "token", type: "token", position: { x: 0, y: 0 }, data: {}, draggable: false, selectable: false, zIndex: 10 });
    return out;
  }, [mode]);

  const edges = React.useMemo<Edge[]>(() => {
    const arrow = { type: MarkerType.ArrowClosed, width: 16, height: 16 };
    const style = { strokeWidth: 2 };
    const live = mode === "live";
    return [
      { id: "e1", source: "trend", target: "dip", markerEnd: arrow, style, animated: live },
      { id: "e2", source: "dip", target: "size", markerEnd: arrow, style, animated: live },
      { id: "e3", source: "size", target: "f-buy", markerEnd: arrow, style, animated: live },
      { id: "e4", source: "buy_full", sourceHandle: "bottom", target: "f-manage", targetHandle: "top", markerEnd: arrow, style, type: "smoothstep", animated: live },
    ];
  }, [mode]);

  return (
    <div ref={wrap} className="size-full">
      <ReactFlow
        onInit={(i) => {
          rf.current = i;
        }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={fitOptions}
        minZoom={0.3}
        maxZoom={1.6}
        nodesConnectable={false}
        nodesDraggable={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => {
          const id = n.type === "frame" ? (n.data as FrameData).id : n.type === "card" ? (n.data as CardData).id : undefined;
          if (id) go({ block: id, source: undefined, mission: undefined, tab: search.tab ?? "details" });
        }}
        onPaneClick={() => go({ block: undefined, source: undefined, mission: undefined })}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} className="!bg-transparent" />
        <Controls showInteractive={false} position="bottom-right" className="!rounded-xl !border !shadow-sm" />
      </ReactFlow>
    </div>
  );
}
