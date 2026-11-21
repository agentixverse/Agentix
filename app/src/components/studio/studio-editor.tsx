/**
 * The strategy studio editor (9.2e M1).
 *
 * The file renders as a tree (React Flow, positions from `layoutStrategy`),
 * click a block and its strings are editable; every edit re-checks the file
 * against the host's surface and each refusal lands on its block's number.
 * Beside price/size fields: the pair's tick and lot step from the thread's
 * instruments (entry.instruments, asked by the host at list time), and the
 * snap-to-the-tick helper writes a plain CEL modifier for trade connections
 * that have none (decision 42). Without instruments the helper just does not
 * appear — the tick is never guessed.
 */
import * as React from "react";
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertTriangle, Check } from "lucide-react";

import { checkTemplate, namesOf, type CheckAnswer, type TemplateFile } from "@/api/hooks/use-templates";
import { journalPage, type JournalRow } from "@/api/hooks/use-tests";
import { sidePaneData } from "./side-pane";
import { TestRunPanel } from "./test-run-panel";
import { ProposalsPanel, TemplateChatPanel } from "./proposals-panel";
import { layoutStrategy, type LayoutNode } from "./layout";

// One object for the whole session: an inline `{ strategy: ... }` remounts
// every node on every keystroke (React Flow warning #002).
const NODE_TYPES = { strategy: StrategyNodeCard };
import { setAtPath, snapPriceFormula, stringLeaves, tradeConnectionsOf, withSnapModifier } from "./fns";

interface Props {
  initialText: string;
  instruments: TemplateFile["instruments"];
  name?: string;
  /** The sector whose journal carries the file's block events; drafts have none. */
  sectorId?: number;
  /** The templates.id the chat route addresses; drafts have none. */
  templateId?: number;
}

export function StudioEditor({ initialText, instruments, name, sectorId, templateId }: Props) {
  const [text, setText] = React.useState(initialText);
  const [answer, setAnswer] = React.useState<CheckAnswer | null>(null);
  const [checkError, setCheckError] = React.useState<string | null>(null);
  const [retryTick, setRetryTick] = React.useState(0);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [journal, setJournal] = React.useState<JournalRow[]>([]);
  const [journalError, setJournalError] = React.useState<string | null>(null);
  const [journalTruncated, setJournalTruncated] = React.useState(false);
  // The journal is the runtime's durable account of a block (transient trace lines
  // are never persisted). Pages of 500 to the last (newest) page. Cap 50 pages
  // so a huge sector can't stall the editor; reaching it is labelled, never silent.
  React.useEffect(() => {
    if (sectorId == null) return;
    let alive = true;
    setJournal([]);
    setJournalError(null);
    setJournalTruncated(false);
    (async () => {
      const all: JournalRow[] = [];
      let after = 0;
      let truncated = false;
      for (let page = 0; page < 50; page++) {
        const rows = await journalPage(sectorId, after);
        if (!rows.length) break;
        all.push(...rows);
        after = rows[rows.length - 1]!.seq;
        if (rows.length < 500) break;
      }
      if (after !== 0 && all.length >= 50 * 500) truncated = true;
      if (!alive) return;
      setJournal(all);
      setJournalTruncated(truncated);
    })().catch((err) => {
      if (!alive) return;
      setJournalError(err instanceof Error ? err.message : "block events could not be read");
    });
    return () => { alive = false; };
  }, [sectorId]);

  // Every edit re-checks, debounced. The check is never held up by anything else.
  React.useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const a = await checkTemplate(text);
        if (!alive) return;
        setAnswer(a);
        setCheckError(null);
      } catch (err) {
        if (!alive) return;
        setAnswer(null);
        setCheckError(err instanceof Error ? err.message : "the check failed");
      }
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [text, retryTick]);

  const parsed = React.useMemo(() => {
    try {
      const f = JSON.parse(text) as { tree?: unknown; connections?: Record<string, unknown> };
      return f;
    } catch {
      return null;
    }
  }, [text]);

  const layout = React.useMemo(() => (parsed ? layoutStrategy({ tree: parsed.tree }) : { nodes: [], edges: [] }), [parsed]);
  const refusalsByBlock = React.useMemo(() => {
    const m = new Map<string, { code: string; reason: string }[]>();
    for (const r of answer?.refusals ?? []) {
      if (!r.block) continue;
      const list = m.get(r.block) ?? [];
      list.push({ code: r.code, reason: r.reason });
      m.set(r.block, list);
    }
    return m;
  }, [answer]);

  const latestByNumber = React.useMemo(() => {
    const m = new Map<string, { type: string; at: number }>();
    for (const row of journal)
      if (row.type.startsWith("block.") && row.content.block) m.set(row.content.block, { type: row.type, at: row.at });
    return m;
  }, [journal]);
  const nodes: Node[] = React.useMemo(
    () =>
      layout.nodes.map((n) => ({
        id: n.id,
        type: "strategy",
        position: n.position,
        data: {
          latest: (() => {
            const hit = latestByNumber.get(n.data.number);
            return hit ? hit.type.replace(/^block\./, "") : undefined;
          })(),
          number: n.data.number,
          label: n.data.label,
          kind: n.data.kind,
          isGroup: n.data.isGroup,
          refused: refusalsByBlock.get(n.data.number)?.length ? true : false,
        },
        selected: selected === n.id,
      })),
    [layout, refusalsByBlock, selected, latestByNumber],
  );
  const edges: Edge[] = layout.edges;

  const selectedNode = selected ? layout.nodes.find((n) => n.id === selected) : undefined;
  const connections = React.useMemo(() => (parsed?.connections ? tradeConnectionsOf({ connections: parsed.connections as Record<string, unknown> }) : []), [parsed]);

  const applyEdit = (path: (string | number)[], value: string) => {
    const id = selected;
    if (!id) return;
    // find the node's own path in the file by id
    const find = (node: any, prefix: (string | number)[]): (string | number)[] | null => {
      if (node?.id === id) return prefix;
      if (Array.isArray(node?.children)) {
        for (let i = 0; i < node.children.length; i++) {
          const hit = find(node.children[i], [...prefix, "children", i]);
          if (hit) return hit;
        }
      }
      return null;
    };
    const base = parsed ? find(parsed.tree, ["tree"]) : null;
    if (!base) return;
    setText(JSON.stringify(setAtPath(parsed, [...base, ...path], value)));
  };

  return (
    <div className="flex flex-col gap-4" data-testid="strategy-editor">
      {name ? <p className="text-sm font-medium">{name}</p> : null}
      <div className="flex h-[480px] flex-col overflow-hidden rounded-lg border lg:h-[560px]" data-testid="strategy-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodeClick={(_, node) => setSelected(node.id)}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          minZoom={0.4}
        >
          <Background />
          <Controls />
        </ReactFlow>
      </div>

      <RefusalStrip answer={answer} checkError={checkError} onRetry={() => setRetryTick((t) => t + 1)} />
      {selectedNode ? (
        <BlockPanel
          node={selectedNode}
          refusals={refusalsByBlock.get(selectedNode.data.number) ?? []}
          onEdit={applyEdit}
          pane={sidePaneData(selectedNode.data.raw, selectedNode.data.number, namesOf(answer), journal)}
          journalError={journalError}
          journalTruncated={journalTruncated}
        />
      ) : null}

      <SnapRows connections={connections} instruments={instruments} onWrite={(via, tick) => setText((t) => withSnapModifier(t, via, snapPriceFormula(tick)))} />
      <TestRunPanel />
      {sectorId != null ? <ProposalsPanel journal={journal} /> : null}
      {sectorId != null && templateId != null && templateId > 0 ? <TemplateChatPanel sectorId={sectorId} templateId={templateId} /> : null}
    </div>
  );
}

function StrategyNodeCard({ data, selected }: NodeProps<Node>) {
  const d = data as { number: string; label: string; kind: string; isGroup: boolean; refused: boolean; latest?: string };
  return (
    <div
      className={`relative w-48 rounded-md border px-3 py-2 shadow-sm ${
        d.refused ? "border-red-500 bg-red-50 dark:bg-red-950/30" : selected ? "border-primary bg-background" : "border-border bg-background"
      }`}
    >
      <Handle type="target" position={Position.Top} />
      <div className="flex items-center gap-2">
        <span className={`rounded px-1 font-mono text-[11px] ${d.refused ? "bg-red-100 text-red-800 dark:bg-red-900" : "bg-muted text-muted-foreground"}`}>
          {d.number}
        </span>
        <span className="truncate text-sm font-medium">{d.label}</span>
        {d.refused ? <AlertTriangle className="ml-auto size-3.5 shrink-0 text-red-600" /> : null}
      </div>
      <div className="text-muted-foreground mt-0.5 flex items-center gap-1 text-[11px] uppercase">
        <span>{d.kind}</span>
        {d.latest ? <span data-testid={`block-state-${d.number}`}>· {d.latest}</span> : null}
      </div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

function RefusalStrip({ answer, checkError, onRetry }: { answer: CheckAnswer | null; checkError: string | null; onRetry: () => void }) {
  if (checkError)
    return (
      <div className="flex flex-col gap-1" data-testid="strategy-check-error">
        <p className="text-sm font-medium text-red-700 dark:text-red-400">The check could not run: {checkError}</p>
        <button type="button" className="w-fit rounded border px-2 py-1 text-xs" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  if (!answer) return <p className="text-muted-foreground text-sm" data-testid="strategy-check">Checking…</p>;
  if (answer.passed)
    return (
      <p className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400" data-testid="strategy-check">
        <Check className="size-4" /> This file passes its check against the installed surface.
      </p>
    );
  const general = (answer.refusals ?? []).filter((r) => !r.block);
  return (
    <div className="flex flex-col gap-1" data-testid="strategy-refusals">
      <p className="text-sm font-medium text-red-700 dark:text-red-400" data-testid="strategy-check">
        {answer.refusals?.length ?? 0} refusal{(answer.refusals?.length ?? 0) === 1 ? "" : "s"} — each lands on its block's number.
      </p>
      {general.map((r, i) => (
        <p key={i} className="text-xs text-muted-foreground">
          <code className="font-mono">{r.code}</code> {r.reason}
        </p>
      ))}
    </div>
  );
}

function BlockPanel({
  node,
  refusals,
  onEdit,
  pane,
  journalError,
  journalTruncated,
}: {
  node: LayoutNode;
  refusals: { code: string; reason: string }[];
  onEdit: (path: (string | number)[], value: string) => void;
  pane: ReturnType<typeof sidePaneData>;
  journalError: string | null;
  journalTruncated: boolean;
}) {
  // The node's own strings, not its children's (those get their own panel).
  const leaves = React.useMemo(
    () => stringLeaves(node.data.raw).filter((l) => !l.path.includes("children") && l.path[0] !== "id"),
    [node],
  );
  return (
    <section className="rounded-lg border p-3" data-testid="block-panel">
      <header className="mb-2 flex items-baseline gap-2">
        <code className="font-mono text-xs">{node.data.number}</code>
        <span className="text-sm font-medium">{node.data.label}</span>
        <span className="text-muted-foreground text-[11px] uppercase">{node.data.kind}</span>
      </header>
      {refusals.map((r, i) => (
        <p key={i} className="mb-2 text-xs text-red-600">
          <code className="font-mono">{r.code}</code> {r.reason}
        </p>
      ))}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {leaves.map((leaf) => (
          <label key={leaf.path.join(".")} className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground font-mono">{leaf.path.join(".")}</span>
            <input
              className="rounded border bg-background px-2 py-1 text-sm"
              value={leaf.value}
              onChange={(e) => onEdit(leaf.path, e.target.value)}
              data-testid={`leaf-${leaf.path.join("-")}`}
            />
          </label>
        ))}
      </div>

      {Object.keys(pane.properties).length ? (
        <dl className="mt-2 grid grid-cols-1 gap-1 text-xs sm:grid-cols-2" data-testid="block-properties">
          {Object.entries(pane.properties).map(([k, v]) => (
            <div key={k} className="flex items-baseline gap-2">
              <dt className="text-muted-foreground font-mono">{k}</dt>
              <dd className="font-mono">{JSON.stringify(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {pane.directions ? (
        <p className="mt-2 text-xs italic" data-testid="block-directions">
          {pane.directions}
        </p>
      ) : null}

      {pane.store.length ? (
        <p className="mt-2 text-xs" data-testid="block-store">
          <span className="text-muted-foreground mr-1">store</span>
          <code className="font-mono">{pane.store.join(", ")}</code>
        </p>
      ) : null}

      <div className="mt-2" data-testid="block-trace">
        <p className="text-muted-foreground mb-1 text-[11px] uppercase">last trace lines</p>
        {journalError ? (
          <p className="text-xs text-red-600" data-testid="block-trace-error">{journalError}</p>
        ) : null}
        {journalTruncated ? (
          <p className="text-xs italic" data-testid="block-trace-truncated">showing the earliest 25,000 journal rows; the newest may be missing</p>
        ) : null}
        {pane.trace.length === 0 && !journalError ? (
          <p className="text-muted-foreground text-xs">
            No block events recorded yet. Deploy to record runtime block events.
          </p>
        ) : (
          <ul className="flex max-h-40 flex-col gap-1 overflow-auto text-xs">
            {pane.trace.map((t, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="shrink-0 font-mono">{t.type}</span>
                <span className="text-muted-foreground truncate">{t.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function SnapRows({
  connections,
  instruments,
  onWrite,
}: {
  connections: ReturnType<typeof tradeConnectionsOf>;
  instruments: TemplateFile["instruments"];
  onWrite: (via: string, tick: string) => void;
}) {
  if (!connections.length) return null;
  return (
    <section className="flex flex-col gap-2" data-testid="snap-rows">
      {connections.map((c) => {
        const inst = instruments.find((i) => i.via === c.via);
        return (
          <div key={c.via} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
            <div className="flex flex-col">
              <span className="text-sm font-medium">{c.via}</span>
              <span className="text-muted-foreground text-xs">
                {inst ? (
                  <>
                    tick <code className="font-mono">{inst.tick_size}</code> · lot step <code className="font-mono">{inst.lot_step}</code> · min qty{" "}
                    <code className="font-mono">{inst.min_qty}</code>
                  </>
                ) : (
                  "tick and lot step unknown — not every venue has them"
                )}
              </span>
            </div>
            {c.hasSnap ? (
              <span className="ml-auto flex items-center gap-1 text-xs text-green-700 dark:text-green-400">
                <Check className="size-3.5" /> has an out modifier
              </span>
            ) : (
              <button
                type="button"
                className="ml-auto rounded border px-2 py-1 text-xs disabled:opacity-40"
                disabled={!inst}
                onClick={() => inst && onWrite(c.via, inst.tick_size)}
                data-testid={`snap-${c.via}`}
              >
                Snap to the tick
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
