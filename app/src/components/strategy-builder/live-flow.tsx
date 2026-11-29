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
import {
  AlertTriangle,
  Braces,
  Clock,
  GitBranch,
  Layers,
  MessageSquare,
  PenLine,
  Plus,
  Radio,
  ShieldAlert,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";

import type { CheckAnswer } from "@/api/hooks/use-templates";
import type { TestView } from "@/api/hooks/use-tests";
import type { MissionRow } from "@/api/hooks/use-trades";
import { cn } from "@/utils";

import {
  appendNodeToDoc,
  createBlankNode,
  describeNode,
  extractSpotInput,
  isMoneyTool,
  walkStrategyTree,
  type BuilderMode,
  type BuilderNav,
  type NodeKind,
  type ParsedNode,
  type StrategyDoc,
  type StrategyNode,
} from "./types";

const CARD_W = 240;
const CARD_H = 136;
const GAP_X = 34;
const GAP_Y = 24;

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
  parsed?: ParsedNode;
  branchLabel?: "THEN" | "ELSE";
  title: string;
  number?: string;
  dev: boolean;
  w: number;
  h: number;
  selected: boolean;
};

function iconFor(n: StrategyNode) {
  if (n.kind === "call") {
    const tool = n.tool ?? "";
    if (tool.endsWith(".trade")) {
      const spot = extractSpotInput(n);
      const t = String(spot?.type ?? "market");
      return t === "stop_loss" || t === "stop_loss_limit" || t === "oco" ? ShieldAlert : ShoppingCart;
    }
    if (tool.endsWith(".amend")) return SlidersHorizontal;
    if (tool.endsWith(".cancel") || tool.endsWith(".close")) return XCircle;
    if (tool.startsWith("scout.")) return Sparkles;
    if (tool.endsWith(".send") || tool.endsWith(".ask") || tool.endsWith(".notify")) return MessageSquare;
    return Wrench;
  }
  if (n.kind === "wait") return Clock;
  if (n.kind === "let") return Braces;
  if (n.kind === "set") return PenLine;
  if (n.kind === "watch") return Radio;
  if (n.kind === "if") return GitBranch;
  if (n.kind === "all" || n.kind === "race") return Layers;
  return Layers;
}

function CardNode({ data }: NodeProps<Node<CardNodeData>>) {
  const { parsed, mode, dev, selected, refusals, missions } = data;
  const n = parsed.node;
  const Icon = iconFor(n);
  const hasError = refusals.length > 0;
  const isCall = n.kind === "call";
  const moneyCall = isCall && isMoneyTool(n.tool);
  const spot = isCall && n.tool?.endsWith(".trade") ? extractSpotInput(n) : null;
  const isStopCall = Boolean(
    spot && (spot.type === "stop_loss" || spot.type === "stop_loss_limit" || spot.type === "oco"),
  );
  const isExitCall = Boolean(isCall && (n.tool?.endsWith(".close") || n.tool?.endsWith(".cancel")));
  const letKeys = n.kind === "let" && n.values ? Object.keys(n.values) : [];
  const setKeys = n.kind === "set" && n.values ? Object.keys(n.values) : [];

  const accentDot = hasError
    ? "bg-destructive"
    : isStopCall
      ? "bg-amber-500"
      : isExitCall
        ? "bg-muted-foreground"
        : moneyCall
          ? "bg-emerald-500"
          : null;

  return (
    <div
      data-testid={`live-card-${parsed.id}`}
      className={cn(
        "group relative w-[240px] cursor-pointer rounded-xl bg-card text-card-foreground ring-1 ring-inset shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-[box-shadow,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        hasError
          ? "ring-destructive/70 shadow-[0_0_0_3px_hsl(var(--destructive)/0.12)]"
          : selected
            ? "bg-primary/[0.03] ring-2 ring-primary/75 shadow-[0_6px_18px_-8px_rgba(0,0,0,0.2)]"
            : "ring-border hover:ring-foreground/25 hover:shadow-[0_4px_12px_-6px_rgba(0,0,0,0.12)]",
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-1.5 !border-0 !bg-muted-foreground/45"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!size-1.5 !border-0 !bg-muted-foreground/45"
      />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!opacity-0" />

      {/* Header */}
      <div className="flex items-center gap-1.5 px-3.5 pt-3 text-[11px] text-muted-foreground">
        <span className="font-mono text-[10px] font-semibold text-muted-foreground/80 tabular-nums">
          {parsed.number}
        </span>
        {accentDot ? <span className={cn("size-1.5 shrink-0 rounded-full", accentDot)} /> : null}
        <Icon
          className={cn(
            "size-3.5 shrink-0",
            hasError
              ? "text-destructive"
              : isStopCall
                ? "text-amber-500"
                : moneyCall
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground",
          )}
        />
        <span className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-foreground">
          {n.title || parsed.id}
        </span>
        <span className="ml-auto shrink-0 font-mono text-[9.5px] tracking-[0.1em] text-muted-foreground/70 uppercase">
          {n.kind}
        </span>
        {hasError ? (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-destructive/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-destructive tabular-nums"
            title={refusals[0]?.reason}
          >
            <AlertTriangle className="size-2.5" /> {refusals.length}
          </span>
        ) : null}
      </div>

      {/* Restrained monospace metadata tokens */}
      {n.tags?.length || isCall || n.commit || letKeys.length > 0 || setKeys.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1 px-3.5 font-mono text-[10px] text-muted-foreground">
          {isCall && moneyCall ? (
            <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-400">
              {isStopCall ? "venue stop" : isExitCall ? "exit" : "money"}
            </span>
          ) : null}
          {n.try ? (
            <span className="rounded bg-muted/80 px-1.5 py-0.5 text-foreground/80">try</span>
          ) : null}
          {n.as ? (
            <span className="rounded bg-muted/80 px-1.5 py-0.5 text-foreground/80">
              as {n.as}
            </span>
          ) : null}
          {n.deadline ? (
            <span className="rounded bg-muted/60 px-1.5 py-0.5">{n.deadline}</span>
          ) : null}
          {typeof n.retries === "number" && n.retries > 0 ? (
            <span className="rounded bg-muted/60 px-1.5 py-0.5 tabular-nums">×{n.retries}</span>
          ) : null}
          {n.commit ? (
            <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
              commit
            </span>
          ) : null}
          {letKeys.length > 0 ? (
            <span className="rounded bg-muted/60 px-1.5 py-0.5">
              {letKeys.slice(0, 3).join(", ")}
              {letKeys.length > 3 ? ` +${letKeys.length - 3}` : ""}
            </span>
          ) : null}
          {setKeys.length > 0 ? (
            <span className="rounded bg-muted/60 px-1.5 py-0.5">
              {setKeys.map((k) => `state.${k}`).join(", ")}
            </span>
          ) : null}
          {n.tags?.map((t) => (
            <span key={t} className="rounded bg-muted/60 px-1.5 py-0.5">
              .{t}
            </span>
          ))}
        </div>
      ) : null}

      <div className="line-clamp-2 px-3.5 pt-2 text-[12px] leading-snug text-foreground/80">
        {describeNode(n, dev)}
      </div>

      {/* Recessed footer */}
      <div className="mt-2.5 flex items-center justify-between rounded-b-xl border-t border-border/60 bg-muted/30 px-3.5 py-1.5 text-[10.5px] text-muted-foreground dark:bg-black/20">
        {mode === "live" ? (
          missions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {missions.slice(0, 3).map((m) => (
                <span
                  key={m.id}
                  className="rounded-md bg-primary/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary tabular-nums"
                >
                  #{m.id} · {m.state}
                </span>
              ))}
            </div>
          ) : (
            <span className="font-mono text-[10px]">waiting for signal</span>
          )
        ) : mode === "test" ? (
          <span className="font-mono text-[10px] tabular-nums">
            {data.testSummary
              ? `${data.testSummary.trades} trades · ${data.testSummary.wins} wins`
              : "ready to simulate"}
          </span>
        ) : (
          <span className="truncate font-mono text-[10px]">
            {isCall
              ? n.tool ?? "call"
              : n.kind === "wait"
                ? dev
                  ? n.if ?? "wait"
                  : "wait condition"
                : n.kind === "let"
                  ? `${letKeys.length} binding${letKeys.length === 1 ? "" : "s"}`
                  : n.kind === "set"
                    ? `${setKeys.length} state write${setKeys.length === 1 ? "" : "s"}`
                    : n.kind}
          </span>
        )}
      </div>
    </div>
  );
}

function FrameNode({ data }: NodeProps<Node<FrameNodeData>>) {
  const { parsed, branchLabel, title, number, dev, w, h, selected } = data;
  const n = parsed?.node;
  const isIf = n?.kind === "if";
  const isAll = n?.kind === "all";
  const isRace = n?.kind === "race";
  const isWatch = n?.kind === "watch";
  const isBranch = Boolean(branchLabel);
  const stateKeys = n?.state ? Object.keys(n.state) : [];

  const badgeText = branchLabel ?? (n?.kind ?? "group").toUpperCase();
  const headerSub =
    isIf && n?.if
      ? dev
        ? `if ${n.if}`
        : describeNode(n, false)
      : isWatch
        ? `on: ${n?.on ?? "room"}${n?.if ? (dev ? ` · if ${n.if}` : " · guarded") : ""}`
        : null;

  const dotClass = isWatch
    ? "bg-emerald-500"
    : isRace
      ? "bg-amber-500"
      : isIf || isBranch
        ? "bg-primary/70"
        : "bg-muted-foreground/50";

  return (
    <div
      data-testid={`live-frame-${parsed?.id ?? branchLabel?.toLowerCase() ?? "group"}`}
      style={{ width: w, height: h }}
      className={cn(
        "relative rounded-2xl border transition-colors duration-150",
        isBranch
          ? "border-border/70 bg-muted/15 dark:bg-white/[0.015]"
          : "cursor-pointer border-border/80 bg-muted/25 dark:bg-white/[0.02]",
        selected && "border-primary/75 bg-primary/[0.025]",
      )}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <Handle id="top" type="target" position={Position.Top} className="!opacity-0" />
      <Handle type="source" position={Position.Right} className="!opacity-0" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!opacity-0" />

      <div className="absolute -top-3 left-3.5 flex max-w-[calc(100%-28px)] items-center gap-1.5 rounded-lg bg-card px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ring-border shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
        {number ? (
          <span className="font-mono text-[10px] text-muted-foreground tabular-nums">{number}</span>
        ) : null}
        <span className="font-mono text-[10px] font-semibold tracking-[0.1em] text-foreground/85 uppercase">
          {badgeText}
        </span>
        {title ? <span className="truncate font-semibold text-foreground">{title}</span> : null}
        {headerSub ? (
          <span className={cn("truncate text-[10px] text-muted-foreground", dev && "font-mono")}>
            · {headerSub}
          </span>
        ) : null}
        {n?.each ? (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/80">
            each: {n.each}
          </span>
        ) : null}
        {stateKeys.length > 0 ? (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/80">
            state: {stateKeys.join(", ")}
          </span>
        ) : null}
      </div>

      {isRace ? (
        <div className="absolute top-2.5 right-3.5 font-mono text-[9.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          race · first wins
        </div>
      ) : isAll ? (
        <div className="absolute top-2.5 right-3.5 font-mono text-[9.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          parallel all
        </div>
      ) : isWatch ? (
        <div className="absolute top-2.5 right-3.5 font-mono text-[9.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          reactive watch
        </div>
      ) : null}
    </div>
  );
}

const nodeTypes = { card: CardNode, frame: FrameNode };

/** Auto-layout any `agentix: 2` StrategyDoc tree into ReactFlow nodes & edges. */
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
      .filter((r) => r.block === p.number || r.block === p.id || r.pointer === p.pointer || r.pointer.startsWith(`${p.pointer}/`))
      .map((r) => ({ code: r.code, reason: r.reason }));

  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const trades =
    typeof report?.trades === "number"
      ? report.trades
      : Array.isArray(report?.fills)
        ? report.fills.length
        : null;
  const wins = typeof report?.wins === "number" ? report.wins : 0;
  const testSummary = trades !== null ? { trades, wins } : null;

  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const edgeStroke = "var(--muted-foreground)";
  const arrow = { type: MarkerType.ArrowClosed, width: 11, height: 11, color: edgeStroke };
  const edgeStyle = { stroke: edgeStroke, strokeOpacity: 0.48, strokeWidth: 1.5 };
  const liveAnim = mode === "live";

  const placeSequence = (
    kids: StrategyNode[],
    x: number,
    y: number,
    direction: "vertical" | "horizontal",
  ): { w: number; h: number; entryId: string | null; exitId: string | null } => {
    let cx = x;
    let cy = y;
    let maxW = CARD_W;
    let maxH = CARD_H;
    let firstId: string | null = null;
    let lastId: string | null = null;
    let prev: string | null = null;

    for (let i = 0; i < kids.length; i++) {
      const box = placeSubtree(kids[i]!, cx, cy);
      if (i === 0) firstId = box.entryId;
      lastId = box.exitId;
      if (prev) {
        edges.push({
          id: `e-${prev}-${box.entryId}`,
          source: prev,
          sourceHandle: direction === "vertical" ? "bottom" : undefined,
          target: box.entryId,
          targetHandle: direction === "vertical" ? "top" : undefined,
          markerEnd: arrow,
          style: edgeStyle,
          animated: liveAnim,
        });
      }
      prev = box.exitId;
      if (direction === "vertical") {
        cy += box.h + GAP_Y;
        maxW = Math.max(maxW, box.w);
      } else {
        cx += box.w + 26;
        maxH = Math.max(maxH, box.h);
      }
    }

    const totalW = direction === "horizontal" ? Math.max(CARD_W, cx - x - 26) : maxW;
    const totalH = direction === "vertical" ? Math.max(CARD_H, cy - y - GAP_Y) : maxH;
    return { w: totalW, h: totalH, entryId: firstId, exitId: lastId };
  };

  const placeSubtree = (
    node: StrategyNode,
    x: number,
    y: number,
  ): { w: number; h: number; entryId: string; exitId: string } => {
    const parsed = byId.get(node.id) ?? flat[0]!;
    const padX = 22;
    const padTop = 36;
    const padBottom = 18;

    if (node.kind === "all" || node.kind === "race") {
      const kids = node.children ?? [];
      let cx = x + padX;
      let maxH = CARD_H;
      for (const kid of kids) {
        const box = placeSubtree(kid, cx, y + padTop);
        cx += box.w + 26;
        maxH = Math.max(maxH, box.h);
      }
      const totalW = Math.max(CARD_W + padX * 2, cx - x - 26 + padX);
      const totalH = padTop + maxH + padBottom;
      const frameId = `frame-${parsed.id}`;
      nodes.push({
        id: frameId,
        type: "frame",
        position: { x, y },
        data: {
          parsed,
          title: node.title || parsed.id,
          number: parsed.number,
          dev,
          w: totalW,
          h: totalH,
          selected: selectedBlock === parsed.id,
        },
        zIndex: -1,
        selectable: false,
      });
      return { w: totalW, h: totalH, entryId: frameId, exitId: frameId };
    }

    if (node.kind === "watch") {
      const kids = node.children ?? [];
      const seq = placeSequence(kids, x + padX, y + padTop, "vertical");
      const totalW = Math.max(CARD_W + padX * 2, seq.w + padX * 2);
      const totalH = padTop + seq.h + padBottom;
      const frameId = `frame-${parsed.id}`;
      nodes.push({
        id: frameId,
        type: "frame",
        position: { x, y },
        data: {
          parsed,
          title: node.title || parsed.id,
          number: parsed.number,
          dev,
          w: totalW,
          h: totalH,
          selected: selectedBlock === parsed.id,
        },
        zIndex: -1,
        selectable: false,
      });
      return { w: totalW, h: totalH, entryId: frameId, exitId: frameId };
    }

    if (node.kind === "if") {
      const bPadX = 14;
      const bPadTop = 26;
      const bPadBottom = 14;
      let cy = y + padTop + 6;
      let maxW = CARD_W + 28;

      const branches: Array<{ label: "THEN" | "ELSE"; kids: StrategyNode[] }> = [
        { label: "THEN", kids: node.then ?? [] },
      ];
      if (node.else && node.else.length > 0) {
        branches.push({ label: "ELSE", kids: node.else });
      }

      for (const b of branches) {
        const seq = placeSequence(b.kids, x + padX + bPadX, cy + bPadTop, "vertical");
        const branchW = Math.max(CARD_W + bPadX * 2, seq.w + bPadX * 2);
        const branchH = bPadTop + seq.h + bPadBottom;
        nodes.push({
          id: `frame-${parsed.id}-${b.label.toLowerCase()}`,
          type: "frame",
          position: { x: x + padX, y: cy },
          data: {
            branchLabel: b.label,
            title: "",
            dev,
            w: branchW,
            h: branchH,
            selected: false,
          },
          zIndex: 0,
          selectable: false,
        });
        maxW = Math.max(maxW, branchW);
        cy += branchH + 20;
      }

      const totalW = Math.max(CARD_W + padX * 2 + 28, maxW + padX * 2);
      const totalH = Math.max(CARD_H + padTop + padBottom, cy - y - 20 + padBottom);
      const frameId = `frame-${parsed.id}`;
      nodes.push({
        id: frameId,
        type: "frame",
        position: { x, y },
        data: {
          parsed,
          title: node.title || parsed.id,
          number: parsed.number,
          dev,
          w: totalW,
          h: totalH,
          selected: selectedBlock === parsed.id,
        },
        zIndex: -1,
        selectable: false,
      });
      return { w: totalW, h: totalH, entryId: frameId, exitId: frameId };
    }

    if (node.kind === "line") {
      const kids = node.children ?? [];
      const hasFrame = Boolean(node.state && Object.keys(node.state).length > 0) || Boolean(node.each);
      if (hasFrame) {
        const seq = placeSequence(kids, x + padX, y + padTop, "vertical");
        const totalW = Math.max(CARD_W + padX * 2, seq.w + padX * 2);
        const totalH = padTop + seq.h + padBottom;
        const frameId = `frame-${parsed.id}`;
        nodes.push({
          id: frameId,
          type: "frame",
          position: { x, y },
          data: {
            parsed,
            title: node.title || parsed.id,
            number: parsed.number,
            dev,
            w: totalW,
            h: totalH,
            selected: selectedBlock === parsed.id,
          },
          zIndex: -2,
          selectable: false,
        });
        return { w: totalW, h: totalH, entryId: frameId, exitId: frameId };
      }
      const seq = placeSequence(kids, x, y, "vertical");
      return {
        w: seq.w,
        h: seq.h,
        entryId: seq.entryId ?? parsed.id,
        exitId: seq.exitId ?? parsed.id,
      };
    }

    // Leaf node (`wait`, `let`, `set`, `call`)
    const isTradeOrClose =
      node.kind === "call" && Boolean(node.tool?.endsWith(".trade") || node.tool?.endsWith(".close"));
    const cardMissions = isTradeOrClose
      ? missions.filter((m) => m.state === "live" || m.state === "closing")
      : [];
    nodes.push({
      id: parsed.id,
      type: "card",
      position: { x, y },
      data: {
        parsed,
        mode,
        dev,
        selected: selectedBlock === parsed.id,
        refusals: refusalsFor(parsed),
        missions: cardMissions,
        testSummary,
      },
    });
    return { w: CARD_W, h: CARD_H, entryId: parsed.id, exitId: parsed.id };
  };

  // Top-level layout: if root is a `line`, lay out steps left-to-right, dropping wide combinators to row 2.
  const root = doc.tree;
  if (root.kind === "line") {
    const topChildren = root.children ?? [];
    let cursorX = 0;
    let prevTopId: string | null = null;
    let row1MaxH = CARD_H;

    for (let i = 0; i < topChildren.length; i++) {
      const child = topChildren[i]!;
      const isWide =
        child.kind === "if" ||
        child.kind === "all" ||
        child.kind === "race" ||
        child.kind === "watch" ||
        (child.kind === "line" && (child.children ?? []).length > 2);
      const dropToRow2 = isWide && i >= 2;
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
          style: edgeStyle,
          animated: liveAnim,
        });
      }
      prevTopId = box.exitId;
      if (!dropToRow2) {
        cursorX += box.w + GAP_X;
        row1MaxH = Math.max(row1MaxH, by + box.h);
      } else {
        row1MaxH = Math.max(row1MaxH, by + box.h);
      }
    }
  } else {
    placeSubtree(root, 0, 24);
  }

  return { nodes, edges };
}

const ADDABLE_STEPS: Array<{ kind: NodeKind; label: string; hint: string }> = [
  { kind: "wait", label: "Wait", hint: "Hold until condition" },
  { kind: "let", label: "Let", hint: "Bind pure values" },
  { kind: "call", label: "Call", hint: "Order, Scout, or tool" },
  { kind: "set", label: "Set", hint: "Mutate scope state" },
  { kind: "if", label: "If branch", hint: "Then / else fork" },
  { kind: "race", label: "Race", hint: "First child wins" },
  { kind: "watch", label: "Watch", hint: "React on room event" },
];

export function LiveFlow({
  doc,
  onChangeDoc,
  mode,
  nav,
  check,
  missions,
  testView,
}: {
  doc: StrategyDoc;
  onChangeDoc?: (next: StrategyDoc) => void;
  mode: BuilderMode;
  nav: BuilderNav;
  check: CheckAnswer | null;
  missions: MissionRow[];
  testView: TestView | null;
}) {
  const wrap = React.useRef<HTMLDivElement>(null);
  const rf = React.useRef<ReactFlowInstance | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  const addRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!addOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addRef.current && !addRef.current.contains(e.target as HTMLElement)) setAddOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAddOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [addOpen]);

  const dev = Boolean(nav.search.dev);
  const { nodes, edges } = React.useMemo(
    () => layoutStrategyTree(doc, mode, dev, nav.search.block, check, missions, testView),
    [doc, mode, dev, nav.search.block, check, missions, testView],
  );

  // Fit nicely once per strategy/mode switch with a readable minimum zoom so cards never shrink into tiny illegible dots.
  const fitReadable = React.useCallback(() => {
    const inst = rf.current;
    if (!inst) return;
    const minReadable = mode === "build" ? 0.62 : 0.48;
    void inst.fitView({ padding: 0.14, minZoom: minReadable, maxZoom: 1.05, duration: 180 });
    // Ensure top row never clips past y = 24px
    window.setTimeout(() => {
      const vp = inst.getViewport();
      if (vp.y < 16) {
        void inst.setViewport({ x: Math.max(24, vp.x), y: 28, zoom: vp.zoom }, { duration: 120 });
      }
    }, 200);
  }, [mode]);

  React.useEffect(() => {
    const t = window.setTimeout(() => fitReadable(), 60);
    return () => window.clearTimeout(t);
  }, [fitReadable, doc.name, mode]);

  const handleAddStep = (kind: NodeKind) => {
    if (!onChangeDoc) return;
    const nextNode = createBlankNode(kind, doc);
    const nextDoc = appendNodeToDoc(doc, nav.search.block, nextNode);
    onChangeDoc(nextDoc);
    setAddOpen(false);
    nav.go({ block: nextNode.id, source: undefined, mission: undefined, tab: "details" });
  };

  return (
    <div ref={wrap} className="relative size-full">
      {mode === "build" && onChangeDoc ? (
        <div ref={addRef} className="absolute top-3 left-3 z-10">
          <button
            type="button"
            onClick={() => setAddOpen((o) => !o)}
            data-testid="add-step-button"
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-card/90 px-2.5 text-xs font-medium text-foreground shadow-sm backdrop-blur-sm ring-1 ring-inset ring-border transition-colors hover:bg-muted/80 active:scale-[0.97]"
          >
            <Plus className="size-3.5 text-primary" />
            Add step
          </button>
          {addOpen ? (
            <div className="mt-1.5 w-52 overflow-hidden rounded-xl bg-popover p-1 text-xs text-popover-foreground shadow-xl ring-1 ring-inset ring-border">
              {ADDABLE_STEPS.map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  onClick={() => handleAddStep(item.kind)}
                  className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-muted/70"
                >
                  <span className="font-medium text-foreground">{item.label}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">{item.hint}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <ReactFlow
        onInit={(i) => {
          rf.current = i;
        }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        minZoom={0.3}
        maxZoom={1.6}
        panOnDrag
        zoomOnScroll
        zoomOnPinch
        nodesConnectable={false}
        nodesDraggable={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => {
          const id =
            n.type === "frame"
              ? (n.data as FrameNodeData).parsed?.id
              : n.type === "card"
                ? (n.data as CardNodeData).parsed.id
                : undefined;
          if (id) {
            nav.go({
              block: id,
              source: undefined,
              mission: undefined,
              tab: nav.search.block === id ? (nav.search.tab ?? "details") : "details",
            });
          }
        }}
        onPaneClick={() => nav.go({ block: undefined, source: undefined, mission: undefined })}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} className="!bg-transparent opacity-50" />
        <Controls
          showInteractive={false}
          position="bottom-left"
          className="!overflow-hidden !rounded-lg !border-0 !ring-1 !ring-inset !ring-border/80 !shadow-sm"
        />
      </ReactFlow>
    </div>
  );
}
