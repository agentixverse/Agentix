import * as React from "react";
import { ArrowLeft, ArrowRight, Plus } from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import { compareDeploymentRequest, type HostDeployment } from "@/api/hooks/use-deployments";
import type { TestView } from "@/api/hooks/use-tests";
import { Button } from "@/components/atoms/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockLine } from "@/components/atoms/code-block";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { cn } from "@/utils";

import { LiveChatTab } from "./live-details";
import { encodeSourceRef, walkStrategyTree, type BuilderNav, type PanePage, type StrategyDoc } from "./types";
import { formatPairDisplay } from "@/utils/asset-display";

/**
 * Pages over the strategy's right pane. Each one takes the whole pane under its top bar and has a back bar, the
 * way a sidebar drills into a list: Chat with the agent, the tool surface, Compare scout, Parameter sweep and the
 * developer view. The page lives in the URL (`?page=`), so a link opens it and Back leaves it.
 */
const TITLES: Record<PanePage, string> = {
  chat: "Chat with the agent",
  tools: "Tool surface",
  compare: "Compare scout",
  sweep: "Parameter sweep",
  dev: "Developer view",
};

export function PanePageView({
  page,
  nav,
  doc,
  onChangeDoc,
  testView,
  deployment,
  sectorId,
  templateId,
}: {
  page: PanePage;
  nav: BuilderNav;
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  testView: TestView | null;
  deployment: HostDeployment | null;
  sectorId?: number;
  templateId?: number;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-[13px]" data-testid={`pane-page-${page}`}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-sidebar-border px-2">
        <button
          type="button"
          onClick={() => nav.go({ page: undefined })}
          aria-label="Back"
          className="relative grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-[background-color,color,scale] after:absolute after:-inset-1.5 hover:bg-sidebar-accent/60 hover:text-foreground active:scale-[0.96]"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <span className="truncate text-[13px] font-medium text-foreground">{TITLES[page]}</span>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        {page === "chat" ? (
          <div className="h-full px-4 py-3.5">
            <LiveChatTab sectorId={sectorId} templateId={templateId} deploymentId={deployment?.id} label={doc.name} />
          </div>
        ) : page === "tools" ? (
          <ToolsPage doc={doc} onChangeDoc={onChangeDoc} nav={nav} />
        ) : page === "compare" ? (
          <ComparePage deployment={deployment} />
        ) : page === "sweep" ? (
          <SweepPage testView={testView} />
        ) : (
          <DevPage doc={doc} nav={nav} />
        )}
      </div>
    </div>
  );
}

const SYSTEM_ROWS = [
  { name: "sys.now", is: "the cycle's time" },
  { name: "sys.mode", is: "test, paper or live" },
  { name: "sys.mission", is: "the mission it runs in" },
  { name: "sys.orbs", is: "each orb handle's orb" },
  { name: "sys.scout.ask", is: "ask the Scout" },
  { name: "sys.user.ask", is: "ask you" },
  { name: "sys.journal.note", is: "write a note" },
] as const;

function ToolsPage({ doc, onChangeDoc, nav }: { doc: StrategyDoc; onChangeDoc: (next: StrategyDoc) => void; nav: BuilderNav }) {
  const usesEntries = Object.entries(doc.uses);
  const roomEntries = Object.entries(doc.rooms ?? {});
  const inputEntries = Object.entries(doc.inputs ?? {});
  return (
    <div className="py-2">
      {/* The system: always there, never declared (docs/reference/composer/system.mdx). Read-only. */}
      <div className="pb-2" data-testid="tool-surface-system">
        <div className="flex h-7 items-center px-4 text-xs font-medium text-muted-foreground">System</div>
        {SYSTEM_ROWS.map((r) => (
          <div key={r.name} className="flex min-h-8 items-center gap-2 px-4 py-1">
            <span className="size-1.5 shrink-0 rounded-full bg-primary/70" />
            <span className="font-mono text-xs text-foreground">{r.name}</span>
            <span className="ml-auto truncate text-xs text-muted-foreground">{r.is}</span>
          </div>
        ))}
      </div>
        <div className="pb-2">
          <div className="flex items-center justify-between px-4 pb-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Capabilities ({usesEntries.length})
            </span>
            <button
              type="button"
              onClick={() => {
                let k = "tool";
                let n = 2;
                while (doc.uses[k]) k = `tool_${n++}`;
                onChangeDoc({ ...doc, uses: { ...doc.uses, [k]: { thread: "indicators" } } });
                nav.go({ page: undefined, source: encodeSourceRef("uses", k), block: undefined, mission: undefined });
              }}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Plus className="size-3" /> Add
            </button>
          </div>
          {usesEntries.length === 0 ? (
            <p className="px-4 py-1 text-xs text-muted-foreground">None declared.</p>
          ) : (
            usesEntries.map(([k, u]) => (
              <button
                key={`u-${k}`}
                type="button"
                onClick={() => nav.go({ page: undefined, source: encodeSourceRef("uses", k), block: undefined, mission: undefined })}
                className="flex h-8 w-full cursor-pointer items-center gap-2 px-4 text-left transition-colors hover:bg-sidebar-accent/50"
              >
                <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span className="text-[13px] text-foreground">{k}</span>
                <span className="ml-auto truncate text-xs text-muted-foreground">
                  {"orb" in u ? (typeof u.orb === "number" ? `orb #${u.orb}` : u.orb) : u.thread}
                </span>
                <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" />
              </button>
            ))
          )}
        </div>
    
        <div className="pb-2">
          <div className="flex items-center justify-between px-4 pb-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Rooms ({roomEntries.length})
            </span>
            <button
              type="button"
              onClick={() => {
                let k = "feed";
                let n = 2;
                while (doc.rooms?.[k]) k = `feed_${n++}`;
                const fromHandle = Object.keys(doc.uses)[0] ?? "main";
                onChangeDoc({
                  ...doc,
                  rooms: {
                    ...(doc.rooms ?? {}),
                    [k]: { from: fromHandle, room: "market.{pair}.bar.5m", last: 50, wake: "each" },
                  },
                });
                nav.go({ page: undefined, source: encodeSourceRef("rooms", k), block: undefined, mission: undefined });
              }}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Plus className="size-3" /> Add
            </button>
          </div>
          {roomEntries.length === 0 ? (
            <p className="px-4 py-1 text-xs text-muted-foreground">None declared.</p>
          ) : (
            roomEntries.map(([k, r]) => (
              <button
                key={`r-${k}`}
                type="button"
                onClick={() => nav.go({ page: undefined, source: encodeSourceRef("rooms", k), block: undefined, mission: undefined })}
                className="flex h-8 w-full cursor-pointer items-center gap-2 px-4 text-left transition-colors hover:bg-sidebar-accent/50"
              >
                <span className="size-1.5 shrink-0 rounded-full bg-sky-500" />
                <span className="text-[13px] text-foreground">{k}</span>
                <span className="ml-auto truncate text-xs text-muted-foreground">
                  {r.from} · last {r.last}
                </span>
                <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" />
              </button>
            ))
          )}
        </div>
    
        <div className="pb-2">
          <div className="flex items-center justify-between px-4 pb-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Inputs ({inputEntries.length})
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  let k = "pair";
                  let n = 2;
                  while (doc.inputs?.[k]) k = `pair_${n++}`;
                  onChangeDoc({
                    ...doc,
                    inputs: {
                      ...(doc.inputs ?? {}),
                      [k]: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: [] },
                    },
                  });
                  nav.go({ page: undefined, source: encodeSourceRef("inputs", k), block: undefined, mission: undefined });
                }}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Plus className="size-3" /> Pair
              </button>
              <button
                type="button"
                onClick={() => {
                  let k = "param";
                  let n = 2;
                  while (doc.inputs?.[k]) k = `param_${n++}`;
                  onChangeDoc({
                    ...doc,
                    inputs: {
                      ...(doc.inputs ?? {}),
                      [k]: { schema: { type: "number" }, by: "fixed", default: 1 },
                    },
                  });
                  nav.go({ page: undefined, source: encodeSourceRef("inputs", k), block: undefined, mission: undefined });
                }}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Plus className="size-3" /> Add
              </button>
            </div>
          </div>
          {inputEntries.length === 0 ? (
            <p className="px-4 py-1 text-xs text-muted-foreground">None declared.</p>
          ) : (
            inputEntries.map(([k, inp]) => {
              const summary = Array.isArray(inp.default)
                ? formatPairDisplay(inp.default.map(String)) || (inp.default.length ? `${inp.default.length} assets` : "unset")
                : inp.default !== undefined
                  ? String(inp.default)
                  : inp.by;
              return (
                <button
                  key={`i-${k}`}
                  type="button"
                  onClick={() => nav.go({ page: undefined, source: encodeSourceRef("inputs", k), block: undefined, mission: undefined })}
                  className="flex h-8 w-full cursor-pointer items-center gap-2 px-4 text-left transition-colors hover:bg-sidebar-accent/50"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
                  <span className="text-[13px] text-foreground">{k}</span>
                  <span className="ml-auto truncate text-xs text-muted-foreground">{summary}</span>
                  <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" />
                </button>
              );
            })
          )}
        </div>
      </div>
  );
}

function ComparePage({ deployment }: { deployment: HostDeployment | null }) {
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<unknown>(null);
  const [error, setError] = React.useState<string | null>(null);

  const run = async () => {
    if (!deployment) return;
    setBusy(true);
    setError(null);
    try {
      const to = Date.now();
      setResult(await compareDeploymentRequest(deployment.id, { from: to - 7 * 24 * 3_600_000, to }));
    } catch (err) {
      setError(getApiErrorMessage(err, "The comparison didn't run."));
    } finally {
      setBusy(false);
    }
  };

  if (!deployment) {
    return (
      <p className="px-4 py-3 text-xs leading-relaxed text-pretty text-muted-foreground">
        Compare scout replays a deployment's last week twice: once with the Scout's recorded answers and once saying
        yes to every entry, so you can see what the Scout changed. Deploy this strategy first.
      </p>
    );
  }
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
    <div className="flex flex-col gap-3 px-4 py-3">
      <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
        Replays deployment #{deployment.id}'s last 7 days with the Scout's recorded answers, then with yes to every
        entry, and sets the two side by side.
      </p>
      <Button size="sm" onClick={run} disabled={busy} className="self-start">
        {busy ? "Comparing…" : "Run comparison"}
      </Button>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
      {result ? (
        <JsonCode value={JSON.stringify(result, null, 2)} className="min-h-0 flex-1 border-t border-sidebar-border" />
      ) : null}
    </div>
  );
}

function SweepPage({ testView }: { testView: TestView | null }) {
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const ranked = Array.isArray(report?.ranked) ? (report.ranked as Record<string, unknown>[]) : [];
  if (ranked.length === 0) {
    return (
      <p className="px-4 py-3 text-xs leading-relaxed text-pretty text-muted-foreground">
        A parameter sweep runs the same backtest over a range of input values and ranks the runs. The selected test
        has no sweep in it; one started with sweep ranges shows its ranking here.
      </p>
    );
  }
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      <p className="px-4 pt-3 text-xs text-muted-foreground">
        Top {Math.min(20, ranked.length)} of {ranked.length} runs
      </p>
      <JsonCode value={JSON.stringify(ranked.slice(0, 20), null, 2)} className="min-h-0 flex-1" />
    </div>
  );
}

function DevPage({ doc, nav }: { doc: StrategyDoc; nav: BuilderNav }) {
  const block = React.useMemo(
    () => (nav.search.block ? walkStrategyTree(doc.tree).find((p) => p.id === nav.search.block) : undefined),
    [doc.tree, nav.search.block],
  );
  const [scope, setScope] = React.useState<"block" | "strategy">(block ? "block" : "strategy");
  const showBlock = scope === "block" && block;
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      {block ? (
        <Tabs value={showBlock ? "block" : "strategy"} onValueChange={(v) => setScope(v as "block" | "strategy")} className="shrink-0 px-4">
          <TabsList variant="line" className="h-9" aria-label="JSON scope">
            <TabsTrigger value="block" className="text-xs">
              Block {block.number}
            </TabsTrigger>
            <TabsTrigger value="strategy" className="text-xs">
              Strategy
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      <JsonCode value={JSON.stringify(showBlock ? block.node : doc, null, 2)} className={cn("min-h-0 flex-1", block && "border-t border-sidebar-border")} />
      <p className="shrink-0 border-t border-sidebar-border px-4 py-2 text-[11px] text-muted-foreground">
        While this page is open the cards show their raw CEL.
      </p>
    </div>
  );
}

/** JSON as the panel's own content: shadcn's Code Block, plain (no frame), line numbers, copy on hover. */
function JsonCode({ value, className }: { value: string; className?: string }) {
  const lines = useHighlightedCode(value, "json");
  return (
    <CodeBlock variant="plain" size="sm" className={cn("min-h-0", className)}>
      <CodeBlockActions>
        <CodeBlockCopyButton value={value} />
      </CodeBlockActions>
      <CodeBlockContent lineNumbers className="h-full px-4 group-data-[size=sm]/code-block:px-4">
        {lines.map((line, i) => (
          <CodeBlockLine key={i} className="-mx-4 px-4 group-data-[size=sm]/code-block:-mx-4 group-data-[size=sm]/code-block:px-4">
            {line}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}
