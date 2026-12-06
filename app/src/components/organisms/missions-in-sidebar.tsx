import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CircleMinus,
  Map,
  Pin,
  PinOff,
  RotateCcw,
  Snowflake,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";

import { ApiError, client } from "@/api/client";
import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import { useOrbs } from "@/api/hooks/use-orbs";
import { prefetchTradeDetail } from "@/api/hooks/use-trades";
import { Skeleton } from "@/components/atoms/skeleton";
import { usePathname } from "@/hooks/navigation";
import { sign, type MissionRow as SignRow } from "@/journal/sign";
import { useSectorSpaceStore } from "@/stores/sector-space-store";
import { cn } from "@/utils";
import { resolveAssetDisplay, type AssetDisplayOptions } from "@/utils/asset-display";

export type MissionRow = SignRow & {
  by: string | null;
  asks_user?: boolean;
  strategy_name?: string | null;
  pair?: string | null;
  assets?: string[];
  interval?: string | null;
};

const GLYPH: Record<
  ReturnType<typeof sign>,
  { Icon: LucideIcon; label: string; className: string }
> = {
  up: { Icon: TrendingUp, label: "Won", className: "text-emerald-500" },
  down: { Icon: TrendingDown, label: "Lost", className: "text-red-500" },
  closed: { Icon: CircleMinus, label: "Closed", className: "text-muted-foreground/60" },
  working: { Icon: Map, label: "Working", className: "text-muted-foreground" },
  working_up: { Icon: Map, label: "Live · in profit", className: "text-emerald-500" },
  working_down: { Icon: Map, label: "Live · in loss", className: "text-red-500" },
};

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

function baseSymbol(row: MissionRow, assetOpts?: AssetDisplayOptions): string | null {
  if (Array.isArray(row.assets) && row.assets[0]) {
    const sym = resolveAssetDisplay(row.assets[0], assetOpts).symbol;
    if (sym) return sym;
  }
  if (!row.pair) return null;
  const first = row.pair.split("/")[0]?.trim();
  if (!first) return null;
  return resolveAssetDisplay(first, assetOpts).symbol || first;
}

function Row({
  row,
  assetOpts,
  mode,
  isActive,
  reducedMotion,
  onTogglePin,
  onSettle,
  onUnsettle,
}: {
  row: MissionRow;
  assetOpts?: AssetDisplayOptions;
  mode: "pinned" | "main" | "settled";
  isActive: boolean;
  reducedMotion: boolean;
  onTogglePin?: () => void;
  onSettle?: () => void;
  onUnsettle?: () => void;
}) {
  const s = sign(row);
  const { Icon, label, className } = GLYPH[s];
  const [showWhy, setShowWhy] = useState(false);
  const symbol = baseSymbol(row, assetOpts);
  const queryClient = useQueryClient();
  const warmMission = () => prefetchTradeDetail(queryClient, row.id);

  return (
    <li>
      <div
        data-active={isActive ? "true" : undefined}
        className={cn(
          "group/row relative flex items-center rounded-md transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
            : "text-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
        )}
      >
        <Link
          to="/missions/$missionId"
          params={{ missionId: String(row.id) }}
          onMouseEnter={warmMission}
          onFocus={warmMission}
          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-sm text-inherit"
        >
          <span className="relative grid size-4 shrink-0 place-items-center">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={s}
                initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
                transition={{ duration: 0.18, ease: EASE_OUT }}
                className={cn("grid place-items-center transition-colors duration-200", className)}
              >
                <Icon className="h-4 w-4 shrink-0" aria-label={label} />
              </motion.span>
            </AnimatePresence>
          </span>
          <span className="tabular-nums">#{row.id}</span>

          <span className="ml-auto flex items-center gap-1 transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover/row:pointer-events-none group-hover/row:scale-95 group-hover/row:opacity-0">
            {symbol ? (
              <span className="max-w-[78px] truncate rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground opacity-70">
                {symbol}
              </span>
            ) : null}
            {row.interval ? (
              <span className="rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground opacity-70">
                {row.interval}
              </span>
            ) : null}
            {row.frozen_why && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  setShowWhy((v) => !v);
                }}
                className="flex items-center gap-1 text-xs text-sky-600 dark:text-sky-400"
              >
                <Snowflake className="h-3.5 w-3.5" aria-label="Frozen" />
              </button>
            )}
            {row.asks_user && (
              <CircleHelp
                className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
                aria-label="A block asks you"
                data-testid="asks-user-mark"
              />
            )}
          </span>
        </Link>

        {/* Quiet per-row hover actions: crossfade smoothly in on row hover */}
        <div className="pointer-events-none absolute right-1.5 flex shrink-0 scale-95 items-center gap-0.5 opacity-0 transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover/row:pointer-events-auto group-hover/row:scale-100 group-hover/row:opacity-100">
          {mode === "pinned" && onTogglePin && (
            <button
              type="button"
              onClick={onTogglePin}
              title="Unpin mission"
              aria-label={`Unpin mission #${row.id}`}
              data-testid={`unpin-mission-${row.id}`}
              className="grid size-6 cursor-pointer place-items-center rounded text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-background/80 hover:text-foreground active:scale-[0.96]"
            >
              <PinOff className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
          {mode === "main" && onTogglePin && (
            <button
              type="button"
              onClick={onTogglePin}
              title="Pin mission"
              aria-label={`Pin mission #${row.id}`}
              data-testid={`pin-mission-${row.id}`}
              className="grid size-6 cursor-pointer place-items-center rounded text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-background/80 hover:text-foreground active:scale-[0.96]"
            >
              <Pin className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
          {mode === "main" && onSettle && (
            <button
              type="button"
              onClick={onSettle}
              title="Settle mission"
              aria-label={`Settle mission #${row.id}`}
              data-testid={`settle-mission-${row.id}`}
              className="grid size-6 cursor-pointer place-items-center rounded text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-background/80 hover:text-emerald-500 active:scale-[0.96]"
            >
              <CheckCheck className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
          {mode === "settled" && onUnsettle && (
            <button
              type="button"
              onClick={onUnsettle}
              title="Move back to Missions"
              aria-label={`Unsettle mission #${row.id}`}
              data-testid={`unsettle-mission-${row.id}`}
              className="grid size-6 cursor-pointer place-items-center rounded text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-background/80 hover:text-foreground active:scale-[0.96]"
            >
              <RotateCcw className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      {row.frozen_why && showWhy && (
        <p className="px-3 pb-1 text-xs text-muted-foreground">
          {row.frozen_why}
        </p>
      )}
    </li>
  );
}

/** One sector's missions, under the query key every reader of them shares (the sidebar pane and its flyout). */
export const missionsQuery = (sectorId: number) => ({
  queryKey: ["missions", sectorId] as const,
  queryFn: async () =>
    ((await client.request(`/sectors/${sectorId}/missions`)) as MissionRow[]) ??
    [],
});

/**
 * One sector's missions in the sidebar (each sector's pane renders its own):
 * - Pinned Missions slot (above MISSIONS, right under PinnedIssues; collapses cleanly when empty).
 * - MISSIONS list: every non-settled mission (active AND finished/closed — NEVER auto-settled!).
 * - Collapsible `Settled <N> ›` drawer: ONLY missions explicitly settled by the user.
 */
export default function MissionList({ sectorId, issues }: { sectorId: number; issues?: React.ReactNode }) {
  const pathname = usePathname();
  const reducedMotion = !!useReducedMotion();
  const {
    pinnedMissionIds,
    settledMissionIds,
    togglePinMission,
    settleMission,
    unsettleMission,
  } = useSectorSpaceStore();
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const [settledOpen, setSettledOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closingSettledRef = useRef(false);
  const [canScrollDown, setCanScrollDown] = useState(false);

  const missions = useQuery(missionsQuery(sectorId));
  const orbsState = useOrbs(sectorId);

  const rows = missions.data ?? [];
  const orbThreads = useMemo(
    () => (orbsState.status === "ready" ? orbsState.data.map((o) => o.network) : []),
    [orbsState],
  );
  const allRowAssets = useMemo(
    () =>
      rows.flatMap((r) => [
        ...(Array.isArray(r.assets) ? r.assets : []),
        ...(r.pair ? [r.pair] : []),
      ]),
    [rows],
  );
  const assetDisplayOpts = useAssetDisplayOptions(orbThreads, allRowAssets);
  const pinnedSet = new Set(pinnedMissionIds[sectorId] ?? []);
  const settledSet = new Set(settledMissionIds[sectorId] ?? []);

  const pinnedRows = rows.filter(
    (r) => pinnedSet.has(r.id) && !settledSet.has(r.id),
  );
  const mainRows = rows.filter(
    (r) => !pinnedSet.has(r.id) && !settledSet.has(r.id),
  );
  const settledRows = rows.filter((r) => settledSet.has(r.id));

  const isRowActive = (id: number) =>
    pathname === `/missions/${id}` || pathname.startsWith(`/missions/${id}/`);

  const updateScrollCue = () => {
    if (closingSettledRef.current) return;
    const scroller = rootRef.current?.parentElement;
    if (!scroller) return;
    const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    setCanScrollDown(remaining > 8);
  };

  // Track whether the parent sector scroll pane has more content below the fold
  useEffect(() => {
    const scroller = rootRef.current?.parentElement;
    if (!scroller) return;

    updateScrollCue();
    scroller.addEventListener("scroll", updateScrollCue, { passive: true });
    const ro = new ResizeObserver(updateScrollCue);
    ro.observe(scroller);
    if (rootRef.current) ro.observe(rootRef.current);

    return () => {
      scroller.removeEventListener("scroll", updateScrollCue);
      ro.disconnect();
    };
  }, [settledOpen, rows.length, settledRows.length]);

  const scrollDown = () => {
    const scroller = rootRef.current?.parentElement;
    if (!scroller) return;
    scroller.scrollBy({
      top: Math.max(120, Math.round(scroller.clientHeight * 0.45)),
      behavior: reducedMotion ? "auto" : "smooth",
    });
  };

  return (
    <div ref={rootRef} className="relative flex flex-1 flex-col group-data-[collapsible=icon]:hidden">
      {/* Top missions area: fills down to the Settled header when short so opening Settled expands downward & scrolls instead of popping upward */}
      <div className={cn("shrink-0", settledRows.length > 0 && "min-h-[calc(100%-2.625rem)]")}>
        {/* Pinned Missions slot — collapses cleanly to nothing when empty */}
        {pinnedRows.length > 0 && (
          <section
            className="border-b border-sidebar-border/60 px-2 py-2"
            data-testid="pinned-missions"
          >
            <button type="button" aria-expanded={pinnedOpen} onClick={() => setPinnedOpen((v) => !v)} className="flex h-7 w-full items-center justify-between px-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase hover:text-foreground">
              <span>Pinned</span><ChevronRight className={cn("size-3 transition-transform", pinnedOpen && "rotate-90")} />
            </button>
            {pinnedOpen && <ul className="flex flex-col gap-0.5">
              {pinnedRows.map((r) => (
                <Row
                  key={r.id}
                  row={r}
                  assetOpts={assetDisplayOpts}
                  mode="pinned"
                  isActive={isRowActive(r.id)}
                  reducedMotion={reducedMotion}
                  onTogglePin={() => togglePinMission(sectorId, r.id)}
                />
              ))}
            </ul>}
          </section>
        )}
        {issues}

        {/* Main MISSIONS list — natural height inside the unified sector scroll pane */}
        <section className="px-2 pt-2 pb-3">
          <h2 className="px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            Missions
          </h2>
          {missions.isLoading ? (
            <div className="flex flex-col gap-1.5 px-2 py-1" aria-label="Loading missions">
              <Skeleton className="h-7 w-full rounded-lg" />
              <Skeleton className="h-7 w-full rounded-lg" />
              <Skeleton className="h-7 w-5/6 rounded-lg" />
            </div>
          ) : missions.error ? (
            <p className="px-2 py-1.5 text-xs text-destructive">
              {missions.error instanceof ApiError
                ? (missions.error.detail ?? missions.error.message)
                : "The mission read failed."}
            </p>
          ) : mainRows.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground/80">
              {pinnedRows.length > 0
                ? "All missions pinned above."
                : "No missions yet."}
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {mainRows.map((r) => (
                <Row
                  key={r.id}
                  row={r}
                  assetOpts={assetDisplayOpts}
                  mode="main"
                  isActive={isRowActive(r.id)}
                  reducedMotion={reducedMotion}
                  onTogglePin={() => togglePinMission(sectorId, r.id)}
                  onSettle={() => settleMission(sectorId, r.id)}
                />
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Settled section — stays under the cursor on click; expands downward & scrolls with the pane */}
      {settledRows.length > 0 && (
        <section className="border-t border-sidebar-border/60 px-2 py-1.5">
          <button
            type="button"
            onClick={() => {
              setSettledOpen((v) => {
                if (v) {
                  closingSettledRef.current = true;
                  setCanScrollDown(false);
                } else {
                  closingSettledRef.current = false;
                }
                return !v;
              });
            }}
            aria-expanded={settledOpen}
            data-testid="settled-missions-toggle"
            className="flex h-7 w-full cursor-pointer items-center justify-between px-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase transition-colors duration-150 hover:text-foreground focus-visible:outline-none"
          >
            <span>Settled</span>
            <span className="flex items-center gap-1 font-normal tabular-nums">
              <span>{settledRows.length}</span>
              <ChevronRight
                className={cn(
                  "size-3 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  settledOpen && "rotate-90",
                )}
              />
            </span>
          </button>

          <AnimatePresence
            initial={false}
            onExitComplete={() => {
              closingSettledRef.current = false;
              updateScrollCue();
            }}
          >
            {settledOpen && (
              <motion.div
                key="settled-list"
                initial={reducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
                className="overflow-hidden pt-1"
              >
                <ul className="flex flex-col gap-0.5">
                  {settledRows.map((r) => (
                    <Row
                      key={r.id}
                      row={r}
                      assetOpts={assetDisplayOpts}
                      mode="settled"
                      isActive={isRowActive(r.id)}
                      reducedMotion={reducedMotion}
                      onUnsettle={() => unsettleMission(sectorId, r.id)}
                    />
                  ))}
                </ul>
                <Link
                  to="/history"
                  className="mt-1 flex items-center justify-between rounded-md px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-sidebar-accent/70 hover:text-foreground"
                >
                  <span>View all in History</span>
                  <ArrowRight className="size-3" />
                </Link>
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      )}

      {/* Quiet scroll-more cue when content extends below the fold */}
      <AnimatePresence initial={false}>
        {canScrollDown && (
          <motion.div
            key="scroll-more-cue"
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, translateY: 4 }}
            animate={{ opacity: 1, translateY: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, translateY: 4 }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
            className="pointer-events-none sticky bottom-1.5 z-10 flex h-0 items-end justify-center"
          >
            <button
              type="button"
              onClick={scrollDown}
              aria-label="Scroll down for more"
              className="pointer-events-auto grid size-6 cursor-pointer place-items-center rounded-full border border-border/70 bg-popover/90 text-muted-foreground shadow-sm backdrop-blur-sm transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-popover hover:text-foreground active:scale-[0.94]"
            >
              <ChevronDown className="size-3.5" strokeWidth={2} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
