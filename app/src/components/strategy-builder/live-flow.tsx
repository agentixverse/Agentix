import * as React from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  PanOnScrollMode,
  Position,
  ReactFlow,
  SelectionMode,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertTriangle, GitBranch, Layers, Newspaper, ShieldAlert, ShoppingCart, Sparkles, UserCheck, Waves } from "lucide-react";

import type { CheckAnswer } from "@/api/hooks/use-templates";
import type { TestView } from "@/api/hooks/use-tests";
import type { MissionRow } from "@/api/hooks/use-trades";
import { cn } from "@/utils";

import { describeNode, walkStrategyTree, type BuilderMode, type BuilderNav, type ParsedNode, type StrategyDoc, type StrategyNode } from "./types";

const CARD_W = 264;
const CARD_H = 152;
const GAP_X = 44;
const GAP_Y = 32;

type CardNodeData = {
  parsed: ParsedNode;
  mode: BuilderMode;
  dev: boolean;
  selected: boolean;
  refusals: { code: string; reason: string }[];
  missions: MissionRow[];
  testSummary?: { trades: number; wins: number } | null;
};

type FrameNodeData = {
  parsed: ParsedNode;
  dev: boolean;
  w: number;
  h: number;
  selected: boolean;
};

function iconFor(n: StrategyNode) {
  if (n.type === "order") {
    const f = n.fields ?? {};
    return f.type === "stop_loss" || f.type === "stop_loss_limit" || f.type === "oco" ? ShieldAlert : ShoppingCart;
  }
  if (n.type === "listen") return Newspaper;
  if (n.type === "if") return GitBranch;
  if (n.type === "all" || n.type === "race") return Layers;
  if (n.asks_scout) return Sparkles;
  if (n.asks_user) return UserCheck;
  return Waves;
}

function CardNode({ data }: NodeProps<Node<CardNodeData>>) {
  const { parsed, mode, dev, selected, refusals, missions } = data;
  const n = parsed.node;
  const Icon = iconFor(n);
  const hasError = refusals.length > 0;
  const kindLabel = n.type ? n.type.charAt(0).toUpperCase() + n.type.slice(1) : "Branch";

  return (
    <div
      data-testid={`live-card-${parsed.id}`}
      className={cn(
        "group relative w-[264px] cursor-pointer rounded-2xl border bg-card text-card-foreground shadow-sm transition-[border-color,box-shadow] duration-150 ease-out",
        hasError
          ? "border-red-500/70 ring-2 ring-red-500/20"
          : selected
            ? "border-primary shadow-lg ring-4 ring-primary/15"
            : "border-border hover:border-primary/40 hover:shadow-md",
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-2 !border-0 !bg-muted-foreground/40" />
      <Handle type="source" position={Position.Right} className="!size-2 !border-0 !bg-muted-foreground/40" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!opacity-0" />

      <div className="flex items-center gap-1.5 px-3.5 pt-3 text-[11px] font-medium text-muted-foreground">
        <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] font-semibold text-foreground/80 tabular-nums">{parsed.number}</span>
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate font-semibold text-foreground">{n.title || parsed.id}</span>
        <span className="shrink-0 text-muted-foreground/60">/ {kindLabel}</span>
        {hasError ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400" title={refusals[0]?.reason}>
            <AlertTriangle className="size-3" /> {refusals.length}
          </span>
        ) : null}
      </div>

      {n.tags?.length || n.bound || n.no_return || n.ask?.deadline || n.notify || n.asks_scout || n.asks_user || (n.keep && Object.keys(n.keep).length > 0) ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1 px-3.5 text-[10px]">
          {n.tags?.map((t) => (
            <span key={t} className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">
              .{t}
            </span>
          ))}
          {n.bound ? <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">bound: {typeof n.bound === "string" ? n.bound : JSON.stringify(n.bound)}</span> : null}
          {n.no_return ? <span className="rounded bg-violet-500/12 px-1.5 py-0.5 font-medium text-violet-600 dark:text-violet-300">no_return</span> : null}
          {n.notify ? <span className="rounded bg-amber-500/12 px-1.5 py-0.5 font-medium text-amber-600 dark:text-amber-300">notify</span> : null}
          {n.asks_scout ? <span className="rounded bg-sky-500/12 px-1.5 py-0.5 font-medium text-sky-600 dark:text-sky-300">scout: {n.asks_scout}</span> : null}
          {n.asks_user ? <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-medium text-emerald-600 dark:text-emerald-300">user: {n.asks_user}</span> : null}
          {n.keep && Object.keys(n.keep).length > 0 ? (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">keep: {Object.keys(n.keep).join(", ")}</span>
          ) : null}
          {n.ask?.deadline ? <span className="rounded bg-muted/80 px-1.5 py-0.5 text-muted-foreground">ask {n.ask.deadline}</span> : null}
        </div>
      ) : null}

      <div className="line-clamp-2 px-3.5 pt-2 text-[12.5px] leading-snug text-foreground/85">{describeNode(n, dev)}</div>

      <div className="mt-2.5 flex items-center justify-between border-t border-dashed border-border/80 px-3.5 py-2 text-[11px] text-muted-foreground">
        {mode === "live" ? (
          missions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {missions.slice(0, 3).map((m) => (
                <span key={m.id} className="rounded-full bg-primary px-2 py-0.5 font-outfit text-[10.5px] font-semibold text-primary-foreground tabular-nums">
                  #{m.id} · {m.state}
                </span>
              ))}
            </div>
          ) : (
            <span>waiting for signal</span>
          )
        ) : mode === "test" ? (
          <span className="tabular-nums">{data.testSummary ? `${data.testSummary.trades} trades · ${data.testSummary.wins} wins` : "run a Studio test"}</span>
        ) : (
          <span className="truncate font-mono text-[10.5px]">
            {dev
              ? n.via
                ? `via ${n.via}`
                : n.on
                  ? `on ${n.on}`
                  : n.pass
                    ? n.pass
                    : "ready"
              : n.via
                ? `venue: ${n.via}`
                : n.on
                  ? `live feed: ${n.on}`
                  : n.asks_scout
                    ? "AI scout"
                    : n.asks_user
                      ? "your confirmation"
                      : "rule"}
          </span>
        )}
      </div>
    </div>
  );
}

function FrameNode({ data }: NodeProps<Node<FrameNodeData>>) {
  const { parsed, dev, w, h, selected } = data;
  const n = parsed.node;
  const isIf = n.type === "if";
  const isAll = n.type === "all";
  const isRace = n.type === "race";
  const isBranch = parsed.isBranch;
  const badgeText = isBranch ? (n.guard ? "WHEN" : "ELSE") : (n.type ?? "group").toUpperCase();
  const branchGuardLabel = isBranch && n.guard ? (dev ? n.guard : describeNode(n, false).replace(/^When\s+/i, "")) : null;
  return (
    <div
      data-testid={`live-frame-${parsed.id}`}
      style={{ width: w, height: h }}
      className={cn(
        "relative rounded-[20px] border-2 border-dashed transition-colors duration-150",
        isBranch
          ? "cursor-pointer rounded-2xl border border-violet-400/35 bg-violet-500/[0.05] hover:border-violet-400/60"
          : isIf
            ? "border-violet-400/40 bg-violet-500/[0.04]"
            : isRace
              ? "border-amber-400/45 bg-amber-500/[0.04]"
              : isAll
                ? "border-sky-400/40 bg-sky-500/[0.04]"
                : "border-border/70 bg-muted/20",
        selected && "border-primary/70",
      )}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <Handle type="source" position={Position.Right} className="!opacity-0" />
      <div className="absolute -top-3 left-4 flex max-w-[calc(100%-32px)] items-center gap-1.5 rounded-full border bg-background px-2.5 py-0.5 text-[11px] font-semibold shadow-sm">
        <span className="font-mono text-[10px] text-muted-foreground">{parsed.number}</span>
        <span className={isIf || isBranch ? "text-violet-500" : isRace ? "text-amber-500" : isAll ? "text-sky-500" : "text-muted-foreground"}>{badgeText}</span>
        <span className="truncate">{n.title || parsed.id}</span>
        {branchGuardLabel ? <span className={cn("truncate text-[10px] font-normal text-muted-foreground", dev && "font-mono")}>· {branchGuardLabel}</span> : null}
        {n.each ? <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] text-primary">each: {n.each}</span> : null}
      </div>
      {isRace ? (
        <div className="absolute top-2.5 right-4 text-[10.5px] font-semibold tracking-wider text-amber-500 uppercase">⇉ parallel race (first wins)</div>
      ) : isAll ? (
        <div className="absolute top-2.5 right-4 text-[10.5px] font-semibold tracking-wider text-sky-500 uppercase">⇉ parallel all</div>
      ) : null}
    </div>
  );
}

const nodeTypes = { card: CardNode, frame: FrameNode };

/** Auto-layout any StrategyDoc tree into ReactFlow nodes & edges. */
function layoutStrategyTree(
  doc: StrategyDoc,
  mode: BuilderMode,
  dev: boolean,
  selectedBlock: string | undefined,
  check: CheckAnswer | null,
  missions: MissionRow[],
  testView: TestView | null,
): { nodes: Node[]; edges: Edge[] } {
  const flat = walkStrategyTree(doc.tree);
  const byId = new Map(flat.map((p) => [p.id, p]));
  const refusals = check?.refusals ?? [];
  const refusalsFor = (p: ParsedNode) =>
    refusals
      .filter((r) => r.block === p.number || r.pointer === p.pointer || r.pointer.startsWith(`${p.pointer}/`))
      .map((r) => ({ code: r.code, reason: r.reason }));

  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const trades = typeof report?.trades === "number" ? report.trades : Array.isArray(report?.fills) ? report.fills.length : null;
  const wins = typeof report?.wins === "number" ? report.wins : 0;
  const testSummary = trades !== null ? { trades, wins } : null;

  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const arrow = { type: MarkerType.ArrowClosed, width: 15, height: 15 };
  const liveAnim = mode === "live";

  // Lay out top-level `line` steps horizontally; nested `all` or `if` groups draw as frames below/inline.
  const root = doc.tree;
  const topChildren = root.children ?? [];
  let cursorX = 0;
  let prevTopId: string | null = null;

  const placeSubtree = (node: StrategyNode, x: number, y: number): { w: number; h: number; entryId: string; exitId: string } => {
    const parsed = byId.get(node.id) ?? flat[0]!;
    if (node.type === "all" || node.type === "race" || node.type === "if") {
      const kids = node.children ?? [];
      const padX = 22;
      const padTop = 34;
      const padBottom = 18;
      if (node.type === "all" || node.type === "race") {
        let cx = x + padX;
        let maxH = CARD_H;
        for (const kid of kids) {
          const box = placeSubtree(kid, cx, y + padTop);
          cx += box.w + 26;
          maxH = Math.max(maxH, box.h);
        }
        const totalW = Math.max(CARD_W + padX * 2, cx - x - 26 + padX);
        const totalH = padTop + maxH + padBottom;
        nodes.push({
          id: `frame-${parsed.id}`,
          type: "frame",
          position: { x, y },
          data: { parsed, dev, w: totalW, h: totalH, selected: selectedBlock === parsed.id },
          zIndex: -1,
          selectable: false,
        });
        return { w: totalW, h: totalH, entryId: `frame-${parsed.id}`, exitId: `frame-${parsed.id}` };
      } else {
        // `if`: stack labeled, clickable branch frames vertically inside the `if` frame
        let cy = y + padTop + 8;
        let maxW = CARD_W + 28;
        const bPadX = 14;
        const bPadTop = 26;
        const bPadBottom = 14;
        for (const branch of kids) {
          const bParsed = byId.get(branch.id) ?? parsed;
          const bKids = branch.children ?? [];
          let bx = x + padX + bPadX;
          let bH = CARD_H;
          let prevB: string | null = null;
          for (const bk of bKids) {
            const box = placeSubtree(bk, bx, cy + bPadTop);
            if (prevB) edges.push({ id: `e-${prevB}-${box.entryId}`, source: prevB, target: box.entryId, markerEnd: arrow, style: { strokeWidth: 2 }, animated: liveAnim });
            prevB = box.exitId;
            bx += box.w + 26;
            bH = Math.max(bH, box.h);
          }
          const branchW = Math.max(CARD_W + bPadX * 2, bx - (x + padX) - 26 + bPadX);
          const branchH = bPadTop + bH + bPadBottom;
          nodes.push({
            id: `frame-${bParsed.id}`,
            type: "frame",
            position: { x: x + padX, y: cy },
            data: { parsed: bParsed, dev, w: branchW, h: branchH, selected: selectedBlock === bParsed.id },
            zIndex: 0,
            selectable: false,
          });
          maxW = Math.max(maxW, branchW);
          cy += branchH + 22;
        }
        const totalW = Math.max(CARD_W + padX * 2 + 28, maxW + padX * 2);
        const totalH = Math.max(CARD_H + padTop + padBottom, cy - y - 22 + padBottom);
        nodes.push({
          id: `frame-${parsed.id}`,
          type: "frame",
          position: { x, y },
          data: { parsed, dev, w: totalW, h: totalH, selected: selectedBlock === parsed.id },
          zIndex: -1,
          selectable: false,
        });
        return { w: totalW, h: totalH, entryId: `frame-${parsed.id}`, exitId: `frame-${parsed.id}` };
      }
    }

    if (node.type === "line") {
      const kids = node.children ?? [];
      let cy = y;
      let maxW = CARD_W;
      let firstId = parsed.id;
      let lastId = parsed.id;
      let prev: string | null = null;
      for (let i = 0; i < kids.length; i++) {
        const box = placeSubtree(kids[i]!, x, cy);
        if (i === 0) firstId = box.entryId;
        lastId = box.exitId;
        if (prev) edges.push({ id: `e-${prev}-${box.entryId}`, source: prev, sourceHandle: "bottom", target: box.entryId, targetHandle: "top", markerEnd: arrow, style: { strokeWidth: 2 }, animated: liveAnim });
        prev = box.exitId;
        cy += box.h + GAP_Y;
        maxW = Math.max(maxW, box.w);
      }
      return { w: maxW, h: Math.max(CARD_H, cy - y - GAP_Y), entryId: firstId, exitId: lastId };
    }

    // Leaf block (`logic`, `listen`, `order`)
    const cardMissions = node.type === "order" ? missions.filter((m) => m.state === "live" || m.state === "closing") : [];
    nodes.push({
      id: parsed.id,
      type: "card",
      position: { x, y },
      data: { parsed, mode, dev, selected: selectedBlock === parsed.id, refusals: refusalsFor(parsed), missions: cardMissions, testSummary },
    });
    return { w: CARD_W, h: CARD_H, entryId: parsed.id, exitId: parsed.id };
  };

  // Place top-level children along a clean left-to-right row, dropping wide `all`/`race` (or `manage` line wrapping them) to row 2 if > 2 blocks already placed.
  let row1MaxH = CARD_H;
  for (let i = 0; i < topChildren.length; i++) {
    const child = topChildren[i]!;
    const hasParallelChild = child.type === "line" && (child.children ?? []).some((c) => c.type === "all" || c.type === "race");
    const dropToRow2 = (child.type === "all" || child.type === "race" || hasParallelChild) && i >= 2;
    const bx = dropToRow2 ? 0 : cursorX;
    const by = dropToRow2 ? row1MaxH + 56 : 24;
    const box = placeSubtree(child, bx, by);
    if (prevTopId) {
      edges.push({
        id: `e-${prevTopId}-${box.entryId}`,
        source: prevTopId,
        sourceHandle: dropToRow2 ? "bottom" : undefined,
        target: box.entryId,
        targetHandle: dropToRow2 ? "top" : undefined,
        markerEnd: arrow,
        type: dropToRow2 ? "smoothstep" : "default",
        style: { strokeWidth: 2 },
        animated: liveAnim,
      });
    }
    prevTopId = box.exitId;
    if (!dropToRow2) {
      cursorX += box.w + GAP_X;
      row1MaxH = Math.max(row1MaxH, by + box.h);
    }
  }

  return { nodes, edges };
}

export function LiveFlow({
  doc,
  mode,
  nav,
  check,
  missions,
  testView,
}: {
  doc: StrategyDoc;
  mode: BuilderMode;
  nav: BuilderNav;
  check: CheckAnswer | null;
  missions: MissionRow[];
  testView: TestView | null;
}) {
  const wrap = React.useRef<HTMLDivElement>(null);
  const rf = React.useRef<ReactFlowInstance | null>(null);

  const fitOptions = React.useMemo(
    () => ({
      padding: { top: "40px" as const, left: "16px" as const, right: "24px" as const, bottom: (mode === "live" ? "20px" : "52px") as `${number}px` },
      duration: 200,
    }),
    [mode],
  );

  const fit = React.useCallback(() => void rf.current?.fitView(fitOptions), [fitOptions]);

  const dev = Boolean(nav.search.dev);
  const { nodes, edges } = React.useMemo(
    () => layoutStrategyTree(doc, mode, dev, nav.search.block, check, missions, testView),
    [doc, mode, dev, nav.search.block, check, missions, testView],
  );

  React.useEffect(() => {
    const t = window.setTimeout(() => fit(), 40);
    return () => window.clearTimeout(t);
  }, [fit, doc.name, nodes.length]);

  React.useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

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
        minZoom={0.25}
        maxZoom={1.6}
        panOnScroll
        panOnScrollMode={PanOnScrollMode.Free}
        zoomOnScroll={false}
        zoomOnPinch
        panOnDrag={[1]}
        panActivationKeyCode="Space"
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        nodesConnectable={false}
        nodesDraggable={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => {
          const id = n.type === "frame" ? (n.data as FrameNodeData).parsed.id : n.type === "card" ? (n.data as CardNodeData).parsed.id : undefined;
          if (id) nav.go({ block: id, source: undefined, mission: undefined, tab: nav.search.tab ?? "details" });
        }}
        onPaneClick={() => nav.go({ block: undefined, source: undefined, mission: undefined })}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} className="!bg-transparent" />
        <Controls showInteractive={false} position="bottom-right" className="!rounded-xl !border !shadow-sm" />
      </ReactFlow>
    </div>
  );
}
