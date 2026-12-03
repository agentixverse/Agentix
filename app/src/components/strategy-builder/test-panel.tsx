import * as React from "react";
import { motion } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Check, ChevronDown, ChevronLeft, ChevronRight, GitCompare, History, Info, Loader2, Rocket, SlidersHorizontal } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/atoms/alert";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/atoms/accordion";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { type ColumnDef, flexRender, getCoreRowModel, getPaginationRowModel, useReactTable } from "@tanstack/react-table";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/atoms/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import { listTests, type TestView } from "@/api/hooks/use-tests";
import { cn } from "@/utils";
import { friendlyVenueError } from "@/utils/venue-errors";

/**
 * The Test-mode right panel: one question, "how did this strategy do?". Its settings, its one run button,
 * its results and its past runs sit together, so the chart stays a chart (context/design/strategy-page-inventory.md).
 */
/** The check before a run for one period: does the venue answer, and does its history reach that far back? */
export type RangeCheck =
  | { state: "unknown" | "checking" | "ok" | "empty"; bars: number }
  | { state: "error"; bars: number; reason: string };

export interface TestKpis {
  hasRun: boolean;
  fills: number;
  closedCount: number;
  winRate: string;
  netPnl: string;
  netPnlPositive: boolean | null;
  maxDd: string;
}

export interface TestPanelProps {
  testView: TestView | null;
  running: boolean;
  launching: boolean;
  launchError: string | null;
  rangeDays: number;
  rangeOptions: readonly { days: number; label: string }[];
  onRangeDays: (days: number) => void;
  scoutPass: boolean;
  onScoutPass: (pass: boolean) => void;
  kpis: TestKpis;
  barsReplayed: number | null;
  fidelityGaps: readonly string[];
  versionId: number | undefined;
  venue: string;
  interval: string;
  onRun: () => void;
  onCancel: () => void;
  onOpenModal: (modal: "fidelity") => void;
  /** Opens a page over the right pane (Compare scout, Parameter sweep), like Chat with the agent. */
  onOpenPage: (page: "compare" | "sweep") => void;
  onPickTest: (test: TestView) => void;
  /** Opens the deploy dialog; offered once a run finished and the strategy isn't running. */
  onDeploy: () => void;
  deployed: boolean;
  /** The pair being tested ("ETH/USDC"), for the settings sentence. */
  pair: string | null;
  /** What the check before a run found, per period (in days). */
  rangeChecks: Record<number, RangeCheck>;
  onRecheck: () => void;
  /** Recorded Scout answers in the period: null when the strategy isn't deployed (nothing can be recorded). */
  recordedScout: number | null;
  /** A finished run's net P&L in dollars, read from its report (null when it has no closed trades). */
  netOf: (test: TestView) => number | null;
}

function Stat({ label, value, tone, index = 0, wide = false }: { label: string; value: string; tone?: "up" | "down" | null; index?: number; wide?: boolean }) {
  return (
    <motion.div
      initial={{ opacity: 0, transform: "translateY(4px)" }}
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      transition={{ duration: 0.16, delay: index * 0.04, ease: [0.23, 1, 0.32, 1] }}
      className={cn("rounded-xl bg-background/40 px-3 py-2.5 shadow-xs ring-1 ring-border/50", wide && "col-span-2")}
    >
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div
        className={cn(
          "mt-0.5 font-outfit font-semibold tabular-nums tracking-tight", wide ? "text-2xl" : "text-lg",
          tone === "up" ? "text-emerald-500" : tone === "down" ? "text-destructive" : "text-foreground",
        )}
      >
        {value}
      </div>
    </motion.div>
  );
}

function RunOutcome({ test, net }: { test: TestView; net: number | null }) {
  if (test.state === "done") {
    if (net === null) return <span className="text-[11px] text-muted-foreground">no trades</span>;
    return (
      <span className={cn("font-medium tabular-nums", net > 0 ? "text-emerald-500" : net < 0 ? "text-destructive" : "text-muted-foreground")}>
        {net >= 0 ? "+" : "−"}${Math.abs(net).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </span>
    );
  }
  if (test.state === "failed") return <span className="text-[11px] text-destructive/80">failed</span>;
  return <Badge variant="outline">{test.state}</Badge>;
}

export const CHOICE =
  // The same highlight as a selected item in the sidebar (bg-sidebar-accent), so "this is a choice" looks one way app-wide.
  "-mx-2 inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[13px] text-foreground outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground";

function rangeName(days: number, options: readonly { days: number; label: string }[]) {
  if (days === 1) return "24 hours";
  return options.some((o) => o.days === days) ? `${days} days` : `${days}d`;
}

/** A settings row, the same shape as Build's property sheet: label left, control right. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-3 px-4">
      <dt className="w-[76px] shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 truncate text-[13px]">{children}</dd>
    </div>
  );
}

function RangeCheckLine({ check, venue, onRecheck }: { check: RangeCheck | undefined; venue: string; onRecheck: () => void }) {
  if (!check || check.state === "unknown") return null;
  if (check.state === "checking") {
    return (
      <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground" data-testid="range-check">
        <Loader2 className="size-3 animate-spin" /> Checking {venue} has these bars…
      </p>
    );
  }
  if (check.state === "ok") {
    return (
      <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground tabular-nums" data-testid="range-check">
        <Check className="size-3 text-emerald-500" /> {check.bars.toLocaleString()} bars available
      </p>
    );
  }
  return (
    <div className="flex items-start gap-1.5 text-[11.5px] leading-snug text-pretty text-amber-500" data-testid="range-check">
      <AlertCircle className="mt-0.5 size-3 shrink-0" />
      <span className="flex-1">
        {check.state === "error"
          ? friendlyVenueError(check.reason, venue)
          : `${venue} has no bars that far back. Pick a shorter period.`}{" "}
        <button type="button" onClick={onRecheck} className="cursor-pointer font-medium underline underline-offset-2 hover:text-amber-400">
          Check again
        </button>
      </span>
    </div>
  );
}

const RUNS_PER_PAGE = 6;
const RUN_ROW_H = "h-8 border-sidebar-border/60";

/**
 * Past runs as shadcn's data table (ui.shadcn.com/docs/components/data-table, as organisms/data-table.tsx):
 * TanStack Table's pagination row model with the same "Page x of y" footer and first/prev/next/last buttons.
 * Columns have fixed widths and a short last page is padded with blank rows, so turning pages never shifts
 * the layout.
 */
function PastRuns({
  runs,
  selectedId,
  onPick,
  netOf,
}: {
  runs: readonly TestView[];
  selectedId: number | undefined;
  onPick: (t: TestView) => void;
  netOf: (t: TestView) => number | null;
}) {
  const columns = React.useMemo<ColumnDef<TestView>[]>(
    () => [
      {
        id: "run",
        header: "Run",
        meta: { className: "w-14 px-3" },
        cell: ({ row }) => {
          const t = row.original;
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPick(t);
              }}
              className={cn(
                "cursor-pointer rounded-sm font-medium tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring",
                t.state === "done" ? "text-foreground" : "text-muted-foreground",
              )}
              aria-label={`Show test ${t.id}`}
            >
              #{t.id}
            </button>
          );
        },
      },
      {
        id: "when",
        header: "When",
        meta: { className: "px-2" },
        cell: ({ row }) => <span className="text-muted-foreground tabular-nums">{runWhen(row.original)}</span>,
      },
      {
        id: "result",
        header: () => <div className="text-right">Result</div>,
        meta: { className: "w-24 px-3 text-right" },
        cell: ({ row }) => {
          const t = row.original;
          return <RunOutcome test={t} net={t.state === "done" ? netOf(t) : null} />;
        },
      },
    ],
    [netOf, onPick],
  );
  const table = useReactTable({
    data: runs as TestView[],
    columns,
    getRowId: (t) => String(t.id),
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: RUNS_PER_PAGE } },
    autoResetPageIndex: false,
  });
  const rows = table.getRowModel().rows;
  const pageCount = table.getPageCount();
  const blanks = pageCount > 1 ? RUNS_PER_PAGE - rows.length : 0;
  const cls = (c: { columnDef: ColumnDef<TestView> }) => (c.columnDef.meta as { className?: string } | undefined)?.className;

  return (
    <section className="space-y-1.5">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
        <History className="size-3.5 text-muted-foreground" /> Past runs
        <span className="font-normal text-muted-foreground tabular-nums">{runs.length}</span>
      </h3>
      <div className="-mx-1">
        <Table className="table-fixed text-xs" data-testid="past-runs-table">
          <TableHeader className="[&_tr]:border-sidebar-border">
            {table.getHeaderGroups().map((hg) => (
              <TableRow key={hg.id} className="hover:bg-transparent">
                {hg.headers.map((h) => (
                  <TableHead key={h.id} className={cn("h-8 text-[11px] text-muted-foreground", cls(h.column))}>
                    {h.isPlaceholder ? null : flexRender(h.column.columnDef.header, h.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.id}
                data-state={selectedId === row.original.id ? "selected" : undefined}
                onClick={() => onPick(row.original)}
                className={cn("cursor-pointer", RUN_ROW_H)}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id} className={cn("py-0", cls(cell.column))}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {Array.from({ length: blanks }, (_, i) => (
              <TableRow key={`blank-${i}`} aria-hidden className={cn("hover:bg-transparent", RUN_ROW_H)}>
                <TableCell colSpan={columns.length} className="py-0" />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pageCount > 1 ? (
        <div className="flex items-center justify-end gap-1 pt-0.5">
          <Button variant="ghost" size="icon" className="size-7" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}>
            <span className="sr-only">Go to previous page</span>
            <ChevronLeft className="size-3.5" />
          </Button>
          <span className="min-w-12 text-center text-[11px] text-muted-foreground tabular-nums">
            {table.getState().pagination.pageIndex + 1} / {pageCount}
          </span>
          <Button variant="ghost" size="icon" className="size-7" onClick={() => table.nextPage()} disabled={!table.getCanNextPage()}>
            <span className="sr-only">Go to next page</span>
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function runWhen(t: TestView) {
  return t.created_at
    ? new Date(t.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";
}

export function TestPanel(p: TestPanelProps) {
  const history = useQuery({
    queryKey: ["tests", "version", p.versionId],
    queryFn: () => listTests({ version_id: p.versionId!, limit: 100 }),
    enabled: p.versionId !== undefined,
    refetchInterval: p.running ? 3_000 : false,
  });
  const check = p.rangeChecks[p.rangeDays];
  const failed = p.testView?.state === "failed";
  const done = p.testView?.state === "done";

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4 text-sm" data-testid="test-panel">
      {/* 1. Settings and the one run button */}
      <section className="space-y-3">

        {/* The settings as one sentence: each bold part is a choice. */}
        <dl className="-mx-4" data-testid="backtest-settings">
          <Row label="Replays">
            <span className="text-foreground">{p.pair ?? "its pair"}</span> <span className="text-muted-foreground">{p.interval} bars</span>
          </Row>
          <Row label="Period">
          <DropdownMenu>
            <DropdownMenuTrigger className={CHOICE} aria-label="Backtest period" data-testid="backtest-period">
              Last {rangeName(p.rangeDays, p.rangeOptions)}
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuRadioGroup value={String(p.rangeDays)} onValueChange={(v) => p.onRangeDays(Number(v))}>
                {p.rangeOptions.map((r) => {
                  const c = p.rangeChecks[r.days];
                  return (
                    <DropdownMenuRadioItem key={r.days} value={String(r.days)} className="text-xs" disabled={c?.state === "empty"}>
                      <span className="flex-1">{rangeName(r.days, p.rangeOptions)}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {c?.state === "empty" ? "no data" : c ? `${c.bars.toLocaleString()} bars` : ""}
                      </span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          </Row>
          <Row label="Scout">
          <DropdownMenu>
            <DropdownMenuTrigger className={CHOICE} aria-label="Scout in this test" data-testid="backtest-scout">
              {p.scoutPass ? "Yes to every entry" : "Its recorded answers"}
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuRadioGroup value={p.scoutPass ? "pass" : "recorded"} onValueChange={(v) => p.onScoutPass(v === "pass")}>
                <DropdownMenuRadioItem value="pass" data-testid="scout-mode-pass" className="items-start text-xs">
                  <span>
                    <span className="block font-medium">Saying yes to every entry</span>
                    <span className="block text-[11px] text-muted-foreground">Shows what the rules alone would do.</span>
                  </span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  value="recorded"
                  data-testid="scout-mode-recorded"
                  className="items-start text-xs"
                  disabled={!p.recordedScout}
                >
                  <span>
                    <span className="block font-medium">Replaying its recorded answers</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {p.recordedScout === null
                        ? "Nothing recorded yet: answers are recorded while the strategy runs live."
                        : p.recordedScout === 0
                          ? "Its deployment recorded no answers in this period."
                          : `${p.recordedScout.toLocaleString()} answers recorded live in this period.`}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-xs" onSelect={() => p.onOpenPage("compare")}>
                <GitCompare className="size-3.5" /> Compare both side by side…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </Row>
        </dl>

        <RangeCheckLine check={check} venue={p.venue} onRecheck={p.onRecheck} />

      </section>

      {/* 2. What happened: running, failed, or the results */}
      {p.running ? (
        <div className="flex items-center gap-2 rounded-xl bg-muted/30 ring-1 ring-border/50 px-3 py-2.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin text-primary" />
          Replaying the last {p.rangeOptions.find((r) => r.days === p.rangeDays)?.label ?? `${p.rangeDays}d`} of {p.interval} bars…
        </div>
      ) : null}

      {!p.running && (failed || p.launchError) && check?.state !== "error" ? (
        <Alert variant="destructive" className="py-2.5">
          <AlertCircle />
          <AlertTitle className="text-xs">{failed ? `Test #${p.testView!.id} didn't finish` : "The test didn't start"}</AlertTitle>
          <AlertDescription className="text-xs text-pretty">
            <p>{friendlyVenueError(failed ? p.testView!.reason ?? "" : p.launchError ?? "", p.venue)}</p>
            <details className="text-[11px] opacity-75">
              <summary className="cursor-pointer select-none">Details</summary>
              <p className="mt-1 font-mono break-all">{failed ? p.testView!.reason : p.launchError}</p>
            </details>
          </AlertDescription>
        </Alert>
      ) : null}

      {!p.running && done ? (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-foreground">Results · test #{p.testView!.id}</h3>
            {p.barsReplayed !== null ? (
              <span className="font-mono text-[11px] text-muted-foreground">{p.barsReplayed.toLocaleString()} bars</span>
            ) : null}
          </div>
          <div key={p.testView!.id} className="grid grid-cols-2 gap-2">
            <Stat wide label="Net P&L" value={p.kpis.closedCount ? p.kpis.netPnl : "$0.00"} tone={p.kpis.netPnlPositive === true ? "up" : p.kpis.netPnlPositive === false ? "down" : null} />
            <Stat index={1} label="Closed trades" value={String(p.kpis.closedCount)} />
            <Stat index={2} label="Win rate" value={p.kpis.winRate} />
            <Stat index={3} label="Fills" value={String(p.kpis.fills)} />
            <Stat index={4} label="Max drawdown" value={p.kpis.maxDd} />
          </div>
          {p.kpis.fills === 0 ? (
            <p className="flex gap-1.5 text-[11.5px] leading-snug text-pretty text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              Its entry condition never held in this period. Try a longer period, or loosen the entry in Build.
            </p>
          ) : null}

          {!p.deployed ? (
            <button
              type="button"
              onClick={p.onDeploy}
              className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-sidebar-accent-foreground hover:underline"
            >
              <Rocket className="size-3.5" /> Happy with it? Deploy this version
            </button>
          ) : null}

          {p.fidelityGaps.length ? (
            <Accordion type="single" collapsible>
              <AccordionItem value="gaps" className="rounded-xl px-3 shadow-xs ring-1 ring-border/50">
                <AccordionTrigger className="py-2.5 text-xs">What this test can't tell you ({p.fidelityGaps.length})</AccordionTrigger>
                <AccordionContent>
                  <ul className="space-y-1.5 text-[11.5px] leading-snug text-pretty text-muted-foreground">
                    {p.fidelityGaps.map((g) => (
                      <li key={g} className="flex gap-1.5">
                        <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                        {g}
                      </li>
                    ))}
                  </ul>
                  <Button size="sm" variant="link" className="px-0" onClick={() => p.onOpenModal("fidelity")}>
                    Gaps and cost sources in full
                  </Button>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          ) : null}
        </section>
      ) : null}

      {!p.running && !p.testView && !p.launchError ? (
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
          Replays this strategy over the venue's price history, through the same engine that runs it live, and
          marks every fill on the chart.
        </p>
      ) : null}

      {/* 3. Past runs of this version, a page at a time */}
      {history.data && history.data.length ? (
        <PastRuns
          runs={history.data}
          selectedId={p.testView?.id}
          onPick={p.onPickTest}
          netOf={p.netOf}
        />
      ) : null}

      {/* 4. Other ways to look at it: pages over the pane, as rows like the sidebar's */}
      <nav className="-mx-4 mt-auto -mb-4 border-t border-sidebar-border">
        {(
          [
            { page: "compare", icon: GitCompare, label: "Compare scout" },
            { page: "sweep", icon: SlidersHorizontal, label: "Parameter sweep" },
          ] as const
        ).map((r) => (
          <button
            key={r.page}
            type="button"
            onClick={() => p.onOpenPage(r.page)}
            data-testid={`open-page-${r.page}`}
            className="flex h-10 w-full cursor-pointer items-center gap-2 border-b border-sidebar-border px-4 text-left text-[13px] transition-colors last:border-b-0 hover:bg-sidebar-accent/50"
          >
            <r.icon className="size-3.5 text-muted-foreground" />
            {r.label}
            <ChevronRight className="ml-auto size-3.5 text-muted-foreground" />
          </button>
        ))}
      </nav>
    </div>
  );
}

