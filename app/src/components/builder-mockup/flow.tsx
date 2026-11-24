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
import { Clock, Flag, GitBranch, Layers, Newspaper, Scale, ShieldAlert, ShoppingCart, TrendingUp, Waves } from "lucide-react";

import { cn } from "@/utils";

import { BLOCKS, MISSIONS, TOKEN_PATH, stopPrice, testStats, type BlockId, type Mode } from "./data";
import { Sentence } from "./sentences";
import { useBuilder, useNav } from "./state";
import { HealthBar, StateBadge } from "./ui";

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
  condition: "Condition",
  value: "Value",
  order: "Order",
  group: "Group",
  listen: "Listen",
};

// ── Where everything sits ───────────────────────────────────────────────────────────────────────

const CARD_W = 268;
const POS: Partial<Record<BlockId, { x: number; y: number }>> = {
  trend: { x: 0, y: 40 },
  dip: { x: 316, y: 40 },
  size: { x: 632, y: 40 },
  buy_full: { x: 980, y: 62 },
  buy_half: { x: 980, y: 262 },
  stop: { x: 24, y: 530 },
  target: { x: 330, y: 530 },
  stalled: { x: 636, y: 530 },
  news: { x: 942, y: 530 },
};
const BUY_FRAME = { x: 948, y: 0, w: 332, h: 462 };
const MANAGE_FRAME = { x: 0, y: 486, w: 1240, h: 256 };

/** The centre of a card, where the moving token stops. */
const centre = (id: BlockId) => {
  const p = POS[id]!;
  return { x: p.x + CARD_W / 2 - 16, y: p.y + 92 };
};

// ── Card ────────────────────────────────────────────────────────────────────────────────────────

type CardData = { id: BlockId; mode: Mode };

function bigNumber(id: BlockId, mode: Mode) {
  const p = useBuilder.getState().params;
  const stats = testStats(p);
  const b = BLOCKS[id];
  if (mode === "build") {
    const value = id === "stop" ? `$${stopPrice(p).toFixed(2)}` : id === "dip" ? (p.rsi > 41 ? "true" : "false") : b.build.value;
    const tone = value === "true" ? "text-emerald-500" : value === "false" ? "text-muted-foreground" : value === "can't say" ? "text-muted-foreground/70 italic" : "text-foreground";
    return { main: value, tone, caption: "now", share: value === "true" ? 1 : value === "false" ? 0.2 : 0.5 };
  }
  // Test: scale the replay's counts with the params so the controls visibly matter.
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
  useBuilder((s) => s.params); // re-render when a control moves
  const n = bigNumber(id, mode);
  const here = mode === "live" ? MISSIONS.filter((m) => (m.state === "in_trade" || m.state === "exploring") && m.at === id) : [];
  const { search } = useNav();
  const isSel = selected || search.block === id;

  return (
    <div
      data-testid={`card-${id}`}
      className={cn(
        "group relative w-[268px] cursor-pointer rounded-2xl border bg-card text-card-foreground shadow-sm transition-all",
        isSel ? "border-primary shadow-lg ring-4 ring-primary/15" : "border-border hover:border-primary/40 hover:shadow-md",
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-2 !border-0 !bg-muted-foreground/40" />
      <Handle type="source" position={Position.Right} className="!size-2 !border-0 !bg-muted-foreground/40" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!opacity-0" />

      <div className="flex items-center gap-2 px-4 pt-3.5 text-[11px] font-medium text-muted-foreground">
        {b.step ? <span className="grid size-4 place-items-center rounded bg-foreground/80 text-[10px] font-bold text-background">{b.step}</span> : null}
        <Icon className="size-3.5" />
        <span className="font-semibold text-foreground">{b.title}</span>
        <span className="text-muted-foreground/60">/ {KIND_LABEL[b.kind]}</span>
        {mode === "live" ? <StateBadge state={b.live} className="ml-auto" /> : null}
      </div>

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
            <div className={cn("font-outfit text-[30px] leading-none font-light tracking-tight tabular-nums", n.tone)}>{n.main}</div>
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
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const sel = search.block === data.id;
  const b = BLOCKS[data.id];
  return (
    <div
      data-testid={`frame-${data.id}`}
      style={{ width: data.w, height: data.h }}
      className={cn(
        "relative rounded-[22px] border-2 border-dashed transition-colors",
        data.kind === "if" ? "border-violet-400/40 bg-violet-500/[0.04]" : "border-sky-400/40 bg-sky-500/[0.04]",
        sel && "border-primary/70",
      )}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <div className="absolute -top-3 left-5 flex items-center gap-2 rounded-full border bg-background px-2.5 py-0.5 text-[11px] font-semibold shadow-sm">
        {b.step ? <span className="grid size-4 place-items-center rounded bg-foreground/80 text-[10px] font-bold text-background">{b.step}</span> : null}
        <span className={data.kind === "if" ? "text-violet-500" : "text-sky-500"}>{data.kind === "if" ? "IF" : "ALL"}</span>
        <span>{b.title}</span>
        {data.mode === "live" ? <StateBadge state={b.live} /> : null}
      </div>
      {data.kind === "if" ? (
        <>
          <div className="absolute top-8 left-4 flex items-center gap-1.5 text-[11px] font-semibold text-violet-500">
            <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5">calm</span>
            <span className="font-normal text-muted-foreground">ATR under</span>
            <span className="nodrag rounded-md border border-violet-400/40 px-1 tabular-nums">
              <button type="button" className="px-0.5" onClick={(e) => (e.stopPropagation(), set("calmPct", Math.max(1, p.calmPct - 0.5)))}>
                −
              </button>
              {p.calmPct}%
              <button type="button" className="px-0.5" onClick={(e) => (e.stopPropagation(), set("calmPct", Math.min(8, p.calmPct + 0.5)))}>
                +
              </button>
            </span>
            <span className="font-normal text-muted-foreground">of price</span>
          </div>
          <div className="absolute top-[236px] left-4 flex items-center gap-1.5 text-[11px] font-semibold text-violet-500">
            <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5">wild</span>
            <span className="font-normal text-muted-foreground">otherwise</span>
          </div>
          <div className="absolute right-4 bottom-3 text-[10.5px] text-muted-foreground">no return: buys once per mission</div>
        </>
      ) : (
        <>
          <div className="absolute top-3 right-5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-sky-500 uppercase">
            <motion.span animate={{ x: [0, 6, 0] }} transition={{ repeat: Infinity, duration: 1.6 }}>
              ⇉
            </motion.span>
            race · first to pass switches off the rest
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
      <span className="absolute inset-0 -m-2 animate-ping rounded-full bg-primary/30" />
      <span className="relative grid h-8 w-14 place-items-center rounded-full bg-primary font-outfit text-xs font-bold text-primary-foreground shadow-lg ring-4 ring-primary/25">
        #42
      </span>
    </motion.div>
  );
}

const FIT = { padding: { top: "44px", left: "12px", right: "236px", bottom: "52px" } } as const;

const nodeTypes = { card: CardNode, frame: FrameNode, token: TokenNode };

export function Flow({ mode }: { mode: Mode }) {
  const { go, search } = useNav();
  const wrap = React.useRef<HTMLDivElement>(null);
  const rf = React.useRef<ReactFlowInstance | null>(null);
  const fit = React.useCallback(() => void rf.current?.fitView(FIT), []);
  // Refit when the canvas changes size (the app's sidebar folds, the window resizes).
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
      fitViewOptions={FIT}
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
