import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { controlsStyle, type Frame } from "../lib/frame";
import { AutoFit, useViewOwner } from "./AutoFit";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Braces,
  Clock,
  GitBranch,
  Layers,
  MessageSquare,
  NotebookPen,
  PenLine,
  Radio,
  ShieldAlert,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  Wrench,
  XCircle,
} from "lucide-react";
import type { AgentixNode, AgentixStrategyFile, BacktestResponse, PaperOrb } from "../types";
import { Plug } from "lucide-react";

/** Step kinds in plain words. */
const KIND_WORDS: Record<string, string> = { call: "action", let: "value", set: "update", wait: "wait", if: "if", line: "steps", race: "first wins", all: "all at once", watch: "watch" };

/*
 * The whole strategy tree, block by block — the same layout as the agentix-full builder
 * (agentix-full/app/src/components/strategy-builder/live-flow.tsx, layoutStrategyTree):
 * a top-level `line` runs left to right and wide groups drop to a second row; `if` shows THEN/ELSE frames;
 * `race`/`all` lay children side by side (squarest grid from 4); `watch` and stateful `line` are frames.
 */

const CARD_W = 236;
const CARD_H = 112;
const GAP_X = 34;
const GAP_Y = 30;
const GRID_GAP_X = 22;
const GRID_GAP_Y = 24;

type CardData = { node: AgentixNode; number: string; fired?: number; sel?: boolean };
type FrameData = { node?: AgentixNode; number?: string; branch?: "THEN" | "ELSE"; w: number; h: number; sel?: boolean };

function gridColumns(count: number): number {
  if (count < 4) return Math.max(1, count);
  return Math.ceil(Math.sqrt(count));
}

function iconFor(n: AgentixNode) {
  if (n.kind === "call") {
    const tool = n.tool ?? "";
    if (tool.endsWith(".trade")) {
      const t = String((n.input as { spot?: { type?: string } })?.spot?.type ?? "market");
      return t.startsWith("stop_loss") || t === "oco" ? ShieldAlert : ShoppingCart;
    }
    if (tool.endsWith(".amend")) return SlidersHorizontal;
    if (tool.endsWith(".cancel") || tool.endsWith(".close")) return XCircle;
    if (tool.startsWith("sys.scout.")) return Sparkles;
    if (tool.startsWith("sys.journal.")) return NotebookPen;
    if (tool.startsWith("sys.user.")) return UserRound;
    if (/\.(send|ask|notify)$/.test(tool)) return MessageSquare;
    return Wrench;
  }
  if (n.kind === "wait") return Clock;
  if (n.kind === "let") return Braces;
  if (n.kind === "set") return PenLine;
  if (n.kind === "watch") return Radio;
  if (n.kind === "if") return GitBranch;
  return Layers;
}

/** One plain sentence for a block. Titles written in the strategy win; otherwise say what the block does. */
function describe(n: AgentixNode): string {
  switch (n.kind) {
    case "wait":
      return `Wait until ${shorten(n.if)}`;
    case "let":
      return `Name ${Object.keys(n.values).join(", ")}`;
    case "set":
      return `Update ${Object.keys(n.values).join(", ")}`;
    case "call": {
      const tool = n.tool;
      if (tool.endsWith(".trade")) {
        const spot = (n.input as { spot?: { side?: string; type?: string } })?.spot;
        const type = String(spot?.type ?? "market").replace(/_/g, " ");
        return `${spot?.side === "sell" ? "Sell" : "Buy"} at ${type}`;
      }
      if (tool.endsWith(".close")) return "Close the whole position";
      if (tool.endsWith(".cancel")) return "Cancel the open order";
      if (tool.endsWith(".amend")) return "Change the open order";
      if (tool.startsWith("sys.scout.")) return "Ask the Scout";
      if (tool.startsWith("sys.journal.")) return "Note it in the Journal";
      if (tool.startsWith("sys.user.")) return "Ask you";
      return `Call ${tool}`;
    }
    case "if":
      return `If ${shorten(n.if)}`;
    case "race":
      return "First one to finish wins";
    case "all":
      return "All run together";
    case "watch":
      return `On every ${shorten(n.on)}`;
    default:
      return "Steps in order";
  }
}

function footer(n: AgentixNode): string {
  if (n.kind === "call") return [n.tool.split(".").pop() ?? n.tool, n.deadline ? `within ${n.deadline}` : "", n.retries ? `up to ${n.retries} tries` : ""].filter(Boolean).join(" · ");
  if (n.kind === "let" || n.kind === "set") return `${Object.keys(n.values).length} ${n.kind === "set" ? "update" : "value"}${Object.keys(n.values).length === 1 ? "" : "s"}`;
  if (n.kind === "wait") return n.commit ? "wait · commits" : "wait condition";
  return n.kind;
}

function isMoney(n: AgentixNode): boolean {
  return n.kind === "call" && /\.(trade|close|cancel|amend)$/.test(n.tool);
}

function shorten(expr: string, max = 70): string {
  const s = expr.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const TreeCard = memo(function TreeCard({ data }: NodeProps<Node<CardData>>) {
  const n = data.node;
  const Icon = iconFor(n);
  const money = isMoney(n);
  return (
    <div
      className={`flex cursor-pointer flex-col rounded-[14px] border bg-[rgba(250,249,249,0.94)] shadow-[0_1px_2px_rgba(25,23,24,0.05),0_10px_24px_-18px_rgba(25,23,24,0.3)] transition-[border-color,box-shadow] duration-150 ${data.sel ? "border-[var(--agx-ink)] ring-1 ring-[var(--agx-ink)]" : "border-white/80 hover:border-black/15"}`}
      style={{ width: CARD_W, height: CARD_H }}
    >
      <Handle type="target" position={Position.Left} id="left" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Top} id="top" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 px-3 pt-2.5 text-[11px]">
        <span className="font-mono-code text-[10px] text-[var(--agx-ink-3)]">{data.number}</span>
        <Icon className="h-3 w-3 shrink-0 text-[var(--agx-ink-2)]" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate font-medium text-[var(--agx-ink)]">{n.title || n.id.replace(/[_-]+/g, " ")}</span>
        <span className={`shrink-0 rounded-[5px] px-1.5 py-px text-[10px] ${money ? "bg-[var(--agx-ink)] text-white" : "bg-black/[0.06] text-[var(--agx-ink-2)]"}`}>
          {money ? "order" : (KIND_WORDS[n.kind] ?? n.kind)}
        </span>
      </div>
      <p className="line-clamp-2 px-3 pt-1.5 text-[12px] leading-snug text-[var(--agx-ink-2)]" title={n.kind === "wait" ? n.if : undefined}>
        {describe(n)}
      </p>
      <div className="mt-auto flex items-center justify-between border-t border-[var(--agx-hairline)] px-3 py-1.5 text-[10.5px] text-[var(--agx-ink-3)]">
        <span className="truncate font-mono-code">{footer(n)}</span>
        {data.fired !== undefined && <span className="shrink-0 tabular-nums">{data.fired === 0 ? "never in replay" : `${data.fired}× in replay`}</span>}
      </div>
      <Handle type="source" position={Position.Right} id="right" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
    </div>
  );
});

const FRAME_TONE: Record<string, { border: string; bg: string; label: string }> = {
  THEN: { border: "rgba(25,23,24,0.22)", bg: "rgba(255,255,255,0.22)", label: "Then" },
  ELSE: { border: "rgba(25,23,24,0.14)", bg: "rgba(25,23,24,0.025)", label: "Else" },
  race: { border: "rgba(164,97,19,0.42)", bg: "rgba(164,97,19,0.045)", label: "First to happen wins" },
  all: { border: "rgba(63,111,216,0.38)", bg: "rgba(63,111,216,0.04)", label: "All at once" },
  watch: { border: "rgba(29,122,88,0.4)", bg: "rgba(29,122,88,0.045)", label: "Watch" },
  if: { border: "rgba(25,23,24,0.18)", bg: "transparent", label: "If" },
  line: { border: "rgba(25,23,24,0.14)", bg: "rgba(255,255,255,0.18)", label: "Sequence" },
};

const TreeFrame = memo(function TreeFrame({ data }: NodeProps<Node<FrameData>>) {
  const key = data.branch ?? data.node?.kind ?? "line";
  const tone = FRAME_TONE[key] ?? FRAME_TONE.line!;
  const n = data.node;
  const state = n && "state" in n && n.state ? Object.keys(n.state) : [];
  return (
    <div className={`rounded-[16px] border ${data.sel ? "border-solid" : "border-dashed"} ${n ? "cursor-pointer" : ""}`} style={{ width: data.w, height: data.h, borderColor: data.sel ? "var(--agx-ink)" : tone.border, background: tone.bg }}>
      <Handle type="target" position={Position.Left} id="left" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Top} id="top" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 px-3 pt-2 text-[11px]">
        {data.number && <span className="font-mono-code text-[10px] text-[var(--agx-ink-3)]">{data.number}</span>}
        <span className="shrink-0 whitespace-nowrap rounded-[5px] bg-white/80 px-1.5 py-px text-[10px] font-medium text-[var(--agx-ink-2)]">{tone.label}</span>
        {n && <span className="min-w-0 truncate font-medium text-[var(--agx-ink)]">{n.title || n.id.replace(/[_-]+/g, " ")}</span>}
        {n && (n.kind === "if" || n.kind === "watch") && (
          <span className="min-w-0 truncate text-[var(--agx-ink-3)]" title={n.kind === "if" ? n.if : n.on}>
            · {describe(n)}
          </span>
        )}
        {state.length > 0 && <span className="shrink-0 font-mono-code text-[10px] text-[var(--agx-ink-3)]">Tracks {state.join(", ")}</span>}
      </div>
      <Handle type="source" position={Position.Right} id="right" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
    </div>
  );
});

/*
 * The Setup card sits above the first step: what the strategy is connected to, the values it reads and the
 * streams it listens to (the file's uses, inputs, rooms). The tree reads these by name (`bars`, `main.trade`),
 * so the card shows where each comes from. Click it to edit them; click one item to go straight to it.
 */
const SETUP_W = CARD_W * 2 + GAP_X;
const SETUP_H = 122;
export const SETUP_ID = "@setup";

type SetupItem = { key: string; name: string; says: string };
type SetupData = { rows: { label: string; items: SetupItem[] }[]; sel?: boolean; onPick?: (key: string) => void };

/** A short, plain reading of an input's default: pairs as BASE/QUOTE, numbers as they are. */
function shortValue(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x).split(":").pop()!.toUpperCase()).join("/");
  if (v === undefined) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
}

function setupRows(file: AgentixStrategyFile, orbs: PaperOrb[]): SetupData["rows"] {
  const uses = Object.entries(file.uses ?? {}).map(([h, c]) => {
    if ("orb" in c) {
      const on = orbs.filter((o) => o.thread === c.orb);
      return { key: `uses/${h}`, name: h, says: on.length === 1 ? on[0]!.name : on.length ? `${on.length} orbs on ${c.orb}` : `${c.orb} (no orb yet)` };
    }
    return { key: `uses/${h}`, name: h, says: c.thread };
  });
  const inputs = Object.entries(file.inputs ?? {}).map(([k, spec]) => ({
    key: `inputs/${k}`,
    name: k,
    says: spec.default !== undefined ? shortValue(spec.default) : spec.by === "deploy" ? "set at deploy" : "",
  }));
  const rooms = Object.entries(file.rooms ?? {}).map(([k, r]) => {
    const bar = /bar\.(\w+)$/.exec(r.room);
    const what = bar ? `${bar[1]} bars` : r.room;
    const of = r.assets?.length ? ` of ${r.assets.map((a) => (typeof a === "string" ? a : shortValue(a))).join("/")}` : "";
    return { key: `rooms/${k}`, name: k, says: `${what}${of} from ${r.from}` };
  });
  return [
    { label: "Uses", items: uses },
    { label: "Inputs", items: inputs },
    { label: "Rooms", items: rooms },
  ];
}

const SetupCard = memo(function SetupCard({ data }: NodeProps<Node<SetupData>>) {
  return (
    <div
      className={`flex cursor-pointer flex-col rounded-[14px] border bg-[rgba(250,249,249,0.94)] shadow-[0_1px_2px_rgba(25,23,24,0.05),0_10px_24px_-18px_rgba(25,23,24,0.3)] transition-[border-color,box-shadow] duration-150 ${data.sel ? "border-[var(--agx-ink)] ring-1 ring-[var(--agx-ink)]" : "border-white/80 hover:border-black/15"}`}
      style={{ width: SETUP_W, height: SETUP_H }}
    >
      <div className="flex items-center gap-1.5 px-3 pt-2.5 text-[11px]">
        <Plug className="h-3 w-3 shrink-0 text-[var(--agx-ink-2)]" strokeWidth={1.8} />
        <span className="flex-1 font-medium text-[var(--agx-ink)]">Setup</span>
        <span className="shrink-0 rounded-[5px] bg-black/[0.06] px-1.5 py-px text-[10px] text-[var(--agx-ink-2)]">setup</span>
      </div>
      <div className="mt-1.5 space-y-1 px-3">
        {data.rows.map((row) => (
          <div key={row.label} className="flex min-w-0 items-center gap-2 text-[11.5px]">
            <span className="w-[46px] shrink-0 text-[var(--agx-ink-3)]">{row.label}</span>
            <span className="flex min-w-0 flex-1 gap-1 overflow-hidden">
              {row.items.length === 0 ? (
                <span className="text-[var(--agx-ink-3)]">none</span>
              ) : (
                row.items.slice(0, row.items.length > 3 ? 2 : 3).map((it) => (
                  <button
                    key={it.key}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onPick?.(it.key);
                    }}
                    title={`${it.name} · ${it.says}`}
                    className="min-w-0 max-w-[220px] shrink truncate rounded-[6px] bg-black/[0.045] px-1.5 py-px text-left text-[var(--agx-ink-2)] hover:bg-black/[0.09] hover:text-[var(--agx-ink)]"
                  >
                    <span className="font-mono-code text-[10.5px] text-[var(--agx-ink)]">{it.name}</span>
                    {it.says ? <span> · {it.says}</span> : null}
                  </button>
                ))
              )}
              {row.items.length > 3 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    data.onPick?.(row.items[2]!.key);
                  }}
                  className="shrink-0 rounded-[6px] px-1.5 py-px text-[var(--agx-ink-3)] hover:bg-black/[0.06] hover:text-[var(--agx-ink)]"
                >
                  +{row.items.length - 2} more
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
      <Handle type="source" position={Position.Bottom} id="bottom" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" style={{ left: CARD_W / 2 }} />
    </div>
  );
});

/** Where the first step goes, while there is none: holds the "Add a first step" menu. */
const FirstSlot = memo(function FirstSlot({ data }: NodeProps<Node<{ content: React.ReactNode }>>) {
  return (
    <div className="flex items-center justify-center rounded-[14px] border border-dashed border-black/20 bg-white/30" style={{ width: CARD_W, height: CARD_H }}>
      <Handle type="target" position={Position.Top} id="top" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      {data.content}
    </div>
  );
});

const nodeTypes = { card: TreeCard, frame: TreeFrame, setup: SetupCard, first: FirstSlot };

function layout(tree: AgentixNode, fills: BacktestResponse["fills"] | undefined): { nodes: Node[]; edges: Edge[]; first: string | null } {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  let frameZ = 0;
  const stroke = "rgba(25,23,24,0.42)";
  const arrow = { type: MarkerType.ArrowClosed, width: 11, height: 11, color: stroke };
  const style = { stroke, strokeWidth: 1.4 };
  const firedBy = new Map<string, number>();
  for (const f of fills ?? []) if (f.blockId) firedBy.set(f.blockId, (firedBy.get(f.blockId) ?? 0) + 1);

  const link = (a: string, b: string, vertical: boolean, step = false) =>
    edges.push({
      id: `e-${a}-${b}`,
      source: a,
      sourceHandle: vertical ? "bottom" : "right",
      target: b,
      targetHandle: vertical ? "top" : "left",
      type: step ? "smoothstep" : "default",
      markerEnd: arrow,
      style,
    });

  const frame = (id: string, x: number, y: number, data: FrameData) =>
    nodes.push({ id, type: "frame", position: { x, y }, data, zIndex: --frameZ, selectable: false, draggable: false });

  const seq = (kids: AgentixNode[], x: number, y: number, num: (i: number) => string) => {
    let cy = y;
    let w = CARD_W;
    let first: string | null = null;
    let last: string | null = null;
    kids.forEach((k, i) => {
      const box = place(k, x, cy, num(i));
      if (i === 0) first = box.entry;
      if (last) link(last, box.entry, true);
      last = box.exit;
      cy += box.h + GAP_Y;
      w = Math.max(w, box.w);
    });
    return { w, h: Math.max(CARD_H, cy - y - GAP_Y), entry: first, exit: last };
  };

  function place(n: AgentixNode, x: number, y: number, number: string): { w: number; h: number; entry: string; exit: string } {
    const padX = 20;
    const padTop = 34;
    const padBottom = 16;
    const fid = `frame-${n.id}`;

    if (n.kind === "all" || n.kind === "race") {
      const kids = n.children;
      const cols = gridColumns(kids.length);
      const boxes = kids.map((k, i) => {
        const from = nodes.length;
        const b = place(k, 0, 0, `${number}·${i + 1}`);
        return { ...b, from, to: nodes.length };
      });
      const colW = Array.from({ length: cols }, (_, c) => Math.max(CARD_W, ...boxes.filter((_, i) => i % cols === c).map((b) => b.w)));
      const rows = Math.max(1, Math.ceil(boxes.length / cols));
      const rowH = Array.from({ length: rows }, (_, r) => Math.max(CARD_H, ...boxes.filter((_, i) => Math.floor(i / cols) === r).map((b) => b.h)));
      boxes.forEach((b, i) => {
        const dx = x + padX + colW.slice(0, i % cols).reduce((a, w) => a + w + GRID_GAP_X, 0);
        const dy = y + padTop + rowH.slice(0, Math.floor(i / cols)).reduce((a, h) => a + h + GRID_GAP_Y, 0);
        for (let k = b.from; k < b.to; k++) {
          const p = nodes[k]!.position;
          nodes[k]!.position = { x: p.x + dx, y: p.y + dy };
        }
      });
      const w = Math.max(CARD_W + padX * 2, colW.reduce((a, c) => a + c, 0) + GRID_GAP_X * (cols - 1) + padX * 2);
      const h = padTop + rowH.reduce((a, c) => a + c, 0) + GRID_GAP_Y * (rows - 1) + padBottom;
      frame(fid, x, y, { node: n, number, w, h });
      return { w, h, entry: fid, exit: fid };
    }

    if (n.kind === "watch" || (n.kind === "line" && ((n.state && Object.keys(n.state).length > 0) || n.each))) {
      const s = seq(n.children, x + padX, y + padTop, (i) => `${number}.${i + 1}`);
      const w = Math.max(CARD_W + padX * 2, s.w + padX * 2);
      const h = padTop + s.h + padBottom;
      frame(fid, x, y, { node: n, number, w, h });
      return { w, h, entry: fid, exit: fid };
    }

    if (n.kind === "if") {
      let cy = y + padTop + 4;
      let maxW = CARD_W + 28;
      const branches: { label: "THEN" | "ELSE"; kids: AgentixNode[]; tag: string }[] = [{ label: "THEN", kids: n.then, tag: "a" }];
      if (n.else && n.else.length > 0) branches.push({ label: "ELSE", kids: n.else, tag: "b" });
      for (const b of branches) {
        const s = seq(b.kids, x + padX + 14, cy + 30, (i) => `${number}${b.tag}.${i + 1}`);
        const bw = Math.max(CARD_W + 28, s.w + 28);
        const bh = 30 + s.h + 14;
        frame(`${fid}-${b.tag}`, x + padX, cy, { branch: b.label, w: bw, h: bh });
        maxW = Math.max(maxW, bw);
        cy += bh + 18;
      }
      const w = maxW + padX * 2;
      const h = cy - y - 18 + padBottom;
      frame(fid, x, y, { node: n, number, w, h });
      return { w, h, entry: fid, exit: fid };
    }

    if (n.kind === "line") {
      const s = seq(n.children, x, y, (i) => `${number}.${i + 1}`);
      return { w: s.w, h: s.h, entry: s.entry ?? n.id, exit: s.exit ?? n.id };
    }

    const fired = n.kind === "call" && isMoney(n) && fills ? firedBy.get(n.id) ?? 0 : undefined;
    nodes.push({
      id: n.id,
      type: "card",
      position: { x, y },
      zIndex: 1,
      draggable: false,
      selectable: false,
      data: { node: n, number, ...(fired !== undefined ? { fired } : {}) },
    });
    return { w: CARD_W, h: CARD_H, entry: n.id, exit: n.id };
  }

  // Top level: a `line` runs left to right; wide groups after the second step drop to a row below.
  let firstEntry: string | null = null;
  if (tree.kind === "line") {
    let cx = 0;
    let row1H = CARD_H;
    let prev: string | null = null;
    let row2Y: number | null = null;
    tree.children.forEach((child, i) => {
      const wide = child.kind === "if" || child.kind === "all" || child.kind === "race" || child.kind === "watch" || (child.kind === "line" && child.children.length > 2);
      const drop = wide && i >= 2;
      if (drop && row2Y === null) row2Y = row1H + 70;
      const box = place(child, drop ? 0 : cx, drop ? row2Y! : 0, `1.${i + 1}`);
      if (i === 0) firstEntry = box.entry;
      if (prev) link(prev, box.entry, drop, drop);
      prev = box.exit;
      if (drop) row2Y = row2Y! + box.h + 50;
      else {
        cx += box.w + GAP_X;
        row1H = Math.max(row1H, box.h);
      }
    });
  } else {
    firstEntry = place(tree, 0, 0, "1").entry;
  }
  return { nodes, edges, first: firstEntry };
}


export function TreeCanvas({
  strategy,
  backtest,
  frame,
  selected,
  onSelect,
  empty,
  orbs = [],
}: {
  strategy: AgentixStrategyFile;
  /** this sector's orbs, to name what the Setup card's orb handles trade through */
  orbs?: PaperOrb[];
  backtest: BacktestResponse | null;
  frame?: Frame | null;
  /** the block being edited in the side panel, outlined on the canvas */
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** shown in the middle when the tree has no steps yet */
  empty?: React.ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [inited, setInited] = useState(false);
  const [placed, setPlaced] = useState(false);
  const placeOnce = useCallback(() => setPlaced(true), []);
  const view = useViewOwner();
  const stepless = "children" in strategy.tree && strategy.tree.children.length === 0;
  const laid = useMemo(() => {
    const out = layout(strategy.tree, backtest?.fills);
    const nodes = [...out.nodes];
    const edges = [...out.edges];
    const style = { stroke: "rgba(25,23,24,0.42)", strokeWidth: 1.4 };
    const arrow = { type: MarkerType.ArrowClosed, width: 11, height: 11, color: style.stroke };
    nodes.push({ id: SETUP_ID, type: "setup", position: { x: 0, y: -SETUP_H - 46 }, draggable: false, selectable: false, zIndex: 1, data: { rows: setupRows(strategy, orbs) } });
    const first = stepless ? "@first" : out.first;
    if (stepless) nodes.push({ id: "@first", type: "first", position: { x: 0, y: 0 }, draggable: false, selectable: false, zIndex: 2, data: { content: empty } });
    if (first) edges.push({ id: "e-setup", source: SETUP_ID, sourceHandle: "bottom", target: first, targetHandle: "top", type: "default", markerEnd: arrow, style: { ...style, strokeDasharray: "3 4" } });
    return { nodes, edges };
  }, [strategy, backtest, orbs, stepless, empty]);
  const onPickRef = useRef(onSelect);
  onPickRef.current = onSelect;
  const nodes = useMemo(
    () =>
      laid.nodes.map((x) => {
        if (x.id === SETUP_ID) return { ...x, data: { ...x.data, sel: Boolean(selected?.startsWith(SETUP_ID)), onPick: (k: string) => onPickRef.current?.(`${SETUP_ID}/${k}`) } };
        return (x.data as CardData | FrameData).node?.id === selected && selected ? { ...x, data: { ...x.data, sel: true } } : x;
      }),
    [laid.nodes, selected],
  );
  const edges = laid.edges;
  return (
    <div ref={boxRef} className={`relative h-full w-full transition-opacity duration-200 ${placed ? "opacity-100" : "opacity-0"}`}>
      <ReactFlow
        key={strategy.name}
        style={{ background: "transparent" }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView={!frame}
        onInit={() => setInited(true)}
        onMoveStart={view.onMoveStart}
        fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
        minZoom={0.2}
        maxZoom={1.6}
        nodesConnectable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        panOnScroll
        zoomOnScroll={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, x) => {
          if (x.id === "@first") return;
          if (x.id === SETUP_ID) {
            onSelect?.(selected === SETUP_ID ? null : SETUP_ID);
            return;
          }
          const id = (x.data as CardData | FrameData).node?.id;
          if (id && onSelect) onSelect(id === selected ? null : id);
        }}
        onPaneClick={() => onSelect?.(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="rgba(25,23,24,0.14)" />
        <Controls showInteractive={false} position="bottom-left" style={controlsStyle(frame)} onZoomIn={view.onZoom} onZoomOut={view.onZoom} onFitView={view.onFit} />
        <AutoFit box={boxRef} frame={frame} inited={inited} onPlaced={placeOnce} gap={24} touched={view.touched} />
      </ReactFlow>
    </div>
  );
}
