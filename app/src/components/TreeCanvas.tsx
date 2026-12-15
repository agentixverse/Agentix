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
import { Plug, Plus } from "lucide-react";
import { SECTION_WORDS, setupItems, type Section, type SetupItem } from "../lib/setup";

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

function describeFull(n: AgentixNode): string {
  switch (n.kind) {
    case "wait":
      return `Wait until ${n.if.replace(/\s+/g, " ").trim()}`;
    case "let":
      return `Name ${Object.entries(n.values).map(([k, v]) => `${k} = ${v}`).join("; ")}`;
    case "set":
      return `Update ${Object.entries(n.values).map(([k, v]) => `${k} = ${v}`).join("; ")}`;
    case "if":
      return `If ${n.if.replace(/\s+/g, " ").trim()}`;
    case "watch":
      return `On every ${n.on.replace(/\s+/g, " ").trim()}${n.if ? ` when ${n.if.replace(/\s+/g, " ").trim()}` : ""}`;
    default:
      return describe(n);
  }
}

const TreeCard = memo(function TreeCard({ data }: NodeProps<Node<CardData>>) {
  const n = data.node;
  const Icon = iconFor(n);
  const money = isMoney(n);
  const cardTitle = n.title || n.id.replace(/[_-]+/g, " ");
  const desc = describe(n);
  const fullDesc = describeFull(n);
  const foot = footer(n);
  return (
    <div
      className={`flex cursor-pointer flex-col rounded-[14px] border transition-[background-color,border-color,box-shadow] duration-150 ${
        data.sel
          ? "border-black/20 bg-white shadow-[0_0_0_3px_rgba(25,23,24,0.08),0_12px_28px_-14px_rgba(25,23,24,0.28)]"
          : "border-white/85 bg-[rgba(250,249,249,0.94)] shadow-[0_1px_2px_rgba(25,23,24,0.05),0_10px_24px_-18px_rgba(25,23,24,0.3)] hover:border-black/15 hover:bg-white/95 hover:shadow-[0_2px_6px_rgba(25,23,24,0.06),0_12px_26px_-16px_rgba(25,23,24,0.26)]"
      }`}
      style={{ width: CARD_W, height: CARD_H }}
    >
      <Handle type="target" position={Position.Left} id="left" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Top} id="top" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 px-3 pt-2.5 text-[11px]">
        <span className={`font-mono-code text-[10px] ${data.sel ? "font-medium text-[var(--agx-ink)]" : "text-[var(--agx-ink-3)]"}`}>{data.number}</span>
        <Icon className={`h-3 w-3 shrink-0 ${data.sel ? "text-[var(--agx-ink)]" : "text-[var(--agx-ink-2)]"}`} strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate font-medium text-[var(--agx-ink)]" title={cardTitle}>
          {cardTitle}
        </span>
        <span className={`shrink-0 rounded-[5px] px-1.5 py-px text-[10px] ${money ? "bg-[var(--agx-ink)] text-white" : "bg-black/[0.06] text-[var(--agx-ink-2)]"}`}>
          {money ? "order" : (KIND_WORDS[n.kind] ?? n.kind)}
        </span>
      </div>
      <p className="line-clamp-2 px-3 pt-1.5 text-[12px] leading-snug text-[var(--agx-ink-2)]" title={fullDesc}>
        {desc}
      </p>
      <div className="mt-auto flex items-center justify-between border-t border-[var(--agx-hairline)] px-3 py-1.5 text-[10.5px] text-[var(--agx-ink-3)]">
        <span className="truncate font-mono-code" title={foot}>
          {foot}
        </span>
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
    <div
      className={`rounded-[16px] border transition-[border-color,box-shadow,background-color] duration-150 ${data.sel ? "border-solid" : "border-dashed"} ${n ? "cursor-pointer" : ""}`}
      style={{
        width: data.w,
        height: data.h,
        borderColor: data.sel ? "rgba(25,23,24,0.28)" : tone.border,
        background: data.sel ? "rgba(255,255,255,0.44)" : tone.bg,
        boxShadow: data.sel ? "0 0 0 3px rgba(25,23,24,0.07)" : undefined,
      }}
    >
      <Handle type="target" position={Position.Left} id="left" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Top} id="top" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
      <div className="flex items-center gap-1.5 px-3 pt-2 text-[11px]">
        {data.number && <span className={`font-mono-code text-[10px] ${data.sel ? "font-medium text-[var(--agx-ink)]" : "text-[var(--agx-ink-3)]"}`}>{data.number}</span>}
        <span className={`shrink-0 whitespace-nowrap rounded-[5px] px-1.5 py-px text-[10px] font-medium transition-colors ${data.sel ? "bg-[var(--agx-ink)] text-white" : "bg-white/80 text-[var(--agx-ink-2)]"}`}>
          {tone.label}
        </span>
        {n && (
          <span className="min-w-0 truncate font-medium text-[var(--agx-ink)]" title={n.title || n.id.replace(/[_-]+/g, " ")}>
            {n.title || n.id.replace(/[_-]+/g, " ")}
          </span>
        )}
        {n && (n.kind === "if" || n.kind === "watch") && (
          <span className="min-w-0 truncate text-[var(--agx-ink-3)]" title={describeFull(n)}>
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
 * The Setup card sits left of the first step, so it can grow downward without pushing the tree: what the strategy is connected to, the values it reads and the
 * streams it listens to (the file's uses, inputs, rooms). The tree reads these by name (`bars`, `main.trade`),
 * so the card shows where each comes from, every item of it. Click an item to open it on its own page in the
 * Details tab; "+" on a row adds one there.
 */
const SETUP_W = 280;
const SETUP_GAP = 64;
export const SETUP_ID = "@setup";

type SetupRow = { section: Section; label: string; items: SetupItem[] };
type SetupData = { rows: SetupRow[]; h: number; sel?: boolean; activeItem?: string | null; onPick?: (key: string) => void; onAdd?: (section: Section) => void };

const LINE_H = 22;
/** How tall the card has to be to show every item: chips packed into lines at their estimated widths. */
function setupHeight(rows: SetupRow[]): number {
  const room = SETUP_W - 24;
  let h = 36;
  for (const row of rows) {
    let lines = 1;
    let x = 0;
    const widths = [...row.items.map((it) => 14 + it.name.length * 6.4 + (it.says ? 10 + it.says.length * 6.1 : 0)), 22];
    for (const w of widths) {
      const cw = Math.min(w, room);
      if (x > 0 && x + cw > room) {
        lines += 1;
        x = 0;
      }
      x += cw + 4;
    }
    h += 17 + lines * LINE_H + 6;
  }
  return Math.ceil(h + 10);
}

const SetupCard = memo(function SetupCard({ data }: NodeProps<Node<SetupData>>) {
  const cardOnly = Boolean(data.sel && !data.activeItem);
  const hasItem = Boolean(data.activeItem);
  return (
    <div
      className={`flex cursor-pointer flex-col rounded-[14px] border transition-[background-color,border-color,box-shadow] duration-150 ${
        cardOnly
          ? "border-black/20 bg-white shadow-[0_0_0_3px_rgba(25,23,24,0.08),0_12px_28px_-14px_rgba(25,23,24,0.28)]"
          : hasItem
            ? "border-black/15 bg-white/95 shadow-[0_0_0_2px_rgba(25,23,24,0.045),0_10px_24px_-16px_rgba(25,23,24,0.22)]"
            : "border-white/85 bg-[rgba(250,249,249,0.94)] shadow-[0_1px_2px_rgba(25,23,24,0.05),0_10px_24px_-18px_rgba(25,23,24,0.3)] hover:border-black/15 hover:bg-white/95 hover:shadow-[0_2px_6px_rgba(25,23,24,0.06),0_12px_26px_-16px_rgba(25,23,24,0.26)]"
      }`}
      style={{ width: SETUP_W, minHeight: data.h }}
    >
      <div className="flex items-center gap-1.5 px-3 pt-2.5 text-[11px]">
        <Plug className={`h-3 w-3 shrink-0 ${data.sel ? "text-[var(--agx-ink)]" : "text-[var(--agx-ink-2)]"}`} strokeWidth={1.8} />
        <span className="flex-1 font-medium text-[var(--agx-ink)]">Setup</span>
        <span className="shrink-0 rounded-[5px] bg-black/[0.06] px-1.5 py-px text-[10px] text-[var(--agx-ink-2)]">setup</span>
      </div>
      <div className="mt-2 px-3 pb-1.5">
        {data.rows.map((row) => (
          <div key={row.label} className="min-w-0 pb-1.5 text-[11.5px]">
            <span className="block pb-0.5 text-[10.5px] text-[var(--agx-ink-3)]">{row.label}</span>
            <span className="flex min-w-0 flex-wrap gap-1">
              {row.items.map((it) => {
                const picked = data.activeItem === it.key;
                return (
                  <button
                    key={it.key}
                    type="button"
                    aria-current={picked ? "true" : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onPick?.(it.key);
                    }}
                    title={`${it.name} · ${it.says}`}
                    className={`nodrag min-w-0 max-w-full truncate rounded-[6px] px-1.5 py-px text-left leading-[18px] transition-[background-color,color,box-shadow] duration-150 ${
                      picked
                        ? "bg-[var(--agx-ink)] text-white shadow-[0_1px_3px_rgba(25,23,24,0.22)]"
                        : "bg-black/[0.045] text-[var(--agx-ink-2)] hover:bg-black/[0.09] hover:text-[var(--agx-ink)]"
                    }`}
                  >
                    <span className={`font-mono-code text-[10.5px] ${picked ? "text-white" : "text-[var(--agx-ink)]"}`}>{it.name}</span>
                    {it.says ? <span className={picked ? "text-white/75" : undefined}> · {it.says}</span> : null}
                  </button>
                );
              })}
              <button
                type="button"
                aria-label={`Add ${/^[aeiou]/.test(SECTION_WORDS[row.section].one) ? "an" : "a"} ${SECTION_WORDS[row.section].one}`}
                title={`Add ${/^[aeiou]/.test(SECTION_WORDS[row.section].one) ? "an" : "a"} ${SECTION_WORDS[row.section].one}`}
                onClick={(e) => {
                  e.stopPropagation();
                  data.onAdd?.(row.section);
                }}
                className="nodrag grid h-[20px] w-[20px] place-items-center rounded-[6px] text-[var(--agx-ink-3)] hover:bg-black/[0.07] hover:text-[var(--agx-ink)]"
              >
                <Plus className="h-3 w-3" />
              </button>
            </span>
          </div>
        ))}
      </div>
      <Handle type="source" position={Position.Right} id="right" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" style={{ top: CARD_H / 2 }} />
    </div>
  );
});

/** Where the first step goes, while there is none: holds the "Add a first step" menu. */
const FirstSlot = memo(function FirstSlot({ data }: NodeProps<Node<{ content: React.ReactNode }>>) {
  return (
    <div className="flex items-center justify-center rounded-[14px] border border-dashed border-black/20 bg-white/30" style={{ width: CARD_W, height: CARD_H }}>
      <Handle type="target" position={Position.Left} id="left" className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" />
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


/** Ordered ids of every selectable card or frame in the tree (matching canvas layout order). */
export function navigableStepIds(tree: AgentixNode): string[] {
  const out: string[] = [];
  const walk = (n: AgentixNode) => {
    if (n.kind === "all" || n.kind === "race") {
      out.push(n.id);
      for (const c of n.children) walk(c);
      return;
    }
    if (n.kind === "watch" || (n.kind === "line" && ((n.state && Object.keys(n.state).length > 0) || n.each))) {
      out.push(n.id);
      for (const c of n.children) walk(c);
      return;
    }
    if (n.kind === "if") {
      out.push(n.id);
      for (const c of n.then) walk(c);
      for (const c of n.else ?? []) walk(c);
      return;
    }
    if (n.kind === "line") {
      for (const c of n.children) walk(c);
      return;
    }
    out.push(n.id);
  };
  if (tree.kind === "line") {
    for (const c of tree.children) walk(c);
  } else {
    walk(tree);
  }
  return out;
}

/** Gently pan the selected card into the visible lane when navigating off-screen; never changes zoom. */
function FocusSelected({ selected, frame, placed }: { selected?: string | null; frame?: Frame | null; placed: boolean }) {
  const rf = useReactFlow();
  const prev = useRef<string | null | undefined>(selected);
  useEffect(() => {
    if (!placed || !selected) {
      prev.current = selected;
      return;
    }
    const targetId = selected.startsWith(SETUP_ID) ? SETUP_ID : selected;
    const prevTargetId = prev.current?.startsWith(SETUP_ID) ? SETUP_ID : prev.current;
    prev.current = selected;
    if (targetId === prevTargetId) return;
    const node = rf.getNode(targetId) ?? rf.getNode(`frame-${targetId}`);
    if (!node) return;
    const w = node.measured?.width ?? (node.id === SETUP_ID ? SETUP_W : (node.data as FrameData).w ?? CARD_W);
    const h = node.measured?.height ?? (node.id === SETUP_ID ? (node.data as SetupData).h : (node.data as FrameData).h ?? CARD_H);
    const { x: vx, y: vy, zoom } = rf.getViewport();
    const sx = node.position.x * zoom + vx;
    const sy = node.position.y * zoom + vy;
    const sw = w * zoom;
    const sh = h * zoom;
    const left = frame ? frame.left + 24 : 24;
    const top = frame ? frame.top + 56 : 56;
    const right = frame ? frame.width - frame.right - 24 : window.innerWidth - 24;
    const bottom = frame ? frame.height - frame.bottom - 24 : window.innerHeight - 24;
    const visible = sx >= left && sy >= top && sx + sw <= right && sy + sh <= bottom;
    if (visible) return;
    const laneCx = (left + right) / 2;
    const laneCy = (top + bottom) / 2;
    const cx = node.position.x + w / 2;
    const cy = node.position.y + h / 2;
    const nextX = laneCx - cx * zoom;
    const nextY = laneCy - cy * zoom;
    void rf.setViewport({ x: nextX, y: nextY, zoom }, { duration: 220 });
  }, [selected, frame, placed, rf]);
  return null;
}

export function TreeCanvas({
  strategy,
  backtest,
  frame,
  selected,
  onSelect,
  empty,
  orbs = [],
  onAddSetup,
}: {
  /** "+" on a Setup card row: add a handle (uses), input or room */
  onAddSetup?: (section: Section) => void;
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
    const items = setupItems(strategy, orbs);
    const rows: SetupRow[] = [
      { section: "uses", label: "Uses", items: items.uses },
      { section: "inputs", label: "Inputs", items: items.inputs },
      { section: "rooms", label: "Rooms", items: items.rooms },
    ];
    const h = setupHeight(rows);
    nodes.push({ id: SETUP_ID, type: "setup", position: { x: -SETUP_W - SETUP_GAP, y: 0 }, draggable: false, selectable: false, zIndex: 1, data: { rows, h } });
    const first = stepless ? "@first" : out.first;
    if (stepless) nodes.push({ id: "@first", type: "first", position: { x: 0, y: 0 }, draggable: false, selectable: false, zIndex: 2, data: { content: empty } });
    if (first) edges.push({ id: "e-setup", source: SETUP_ID, sourceHandle: "right", target: first, targetHandle: "left", type: "default", markerEnd: arrow, style: { ...style, strokeDasharray: "3 4" } });
    return { nodes, edges };
  }, [strategy, backtest, orbs, stepless, empty]);
  const onPickRef = useRef(onSelect);
  onPickRef.current = onSelect;
  const onAddRef = useRef(onAddSetup);
  onAddRef.current = onAddSetup;
  const activeSetupItem = selected?.startsWith(`${SETUP_ID}/`) ? selected.slice(SETUP_ID.length + 1) : null;
  const nodes = useMemo(
    () =>
      laid.nodes.map((x) => {
        if (x.id === SETUP_ID)
          return {
            ...x,
            data: {
              ...x.data,
              sel: Boolean(selected?.startsWith(SETUP_ID)),
              activeItem: activeSetupItem,
              onPick: (k: string) => onPickRef.current?.(`${SETUP_ID}/${k}`),
              onAdd: (sec: Section) => onAddRef.current?.(sec),
            },
          };
        return (x.data as CardData | FrameData).node?.id === selected && selected ? { ...x, data: { ...x.data, sel: true } } : x;
      }),
    [laid.nodes, selected, activeSetupItem],
  );
  const edges = laid.edges;
  return (
    <div ref={boxRef} className={`relative h-full w-full transition-opacity duration-200 ${placed ? "opacity-100" : "opacity-0"}`}>
      <ReactFlow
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
        nodesFocusable={false}
        edgesFocusable={false}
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
        <FocusSelected selected={selected} frame={frame} placed={placed} />
      </ReactFlow>
    </div>
  );
}
