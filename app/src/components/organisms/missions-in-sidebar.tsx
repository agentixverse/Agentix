import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  ChevronRight,
  CircleHelp,
  Map,
  Snowflake,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";

import { ApiError, client } from "@/api/client";
import { sign, type MissionRow as SignRow } from "@/journal/sign";
import { useSectorStore } from "@/stores/sector-store";
import { cn } from "@/utils";

export type MissionRow = SignRow & {
  by: string | null;
  asks_user?: boolean;
  strategy_name?: string | null;
  pair?: string | null;
  interval?: string | null;
};

const GLYPH: Record<ReturnType<typeof sign>, { Icon: LucideIcon; label: string; className: string }> = {
  up: { Icon: TrendingUp, label: "Won", className: "text-emerald-500" },
  down: { Icon: TrendingDown, label: "Lost", className: "text-red-500" },
  working: { Icon: Map, label: "Working", className: "text-muted-foreground" },
};

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

function baseSymbol(pair?: string | null): string | null {
  if (!pair) return null;
  const first = pair.split("/")[0]?.trim();
  return first || null;
}

function Row({ row }: { row: MissionRow }) {
  const s = sign(row);
  const { Icon, label, className } = GLYPH[s];
  const [showWhy, setShowWhy] = useState(false);
  const symbol = baseSymbol(row.pair);

  return (
    <li>
      <Link
        to="/actions/$actionId"
        params={{ actionId: String(row.id) }}
        className="group flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-foreground/85 transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
      >
        <Icon className={cn("h-4 w-4 shrink-0", className)} aria-label={label} />
        <span className="tabular-nums">#{row.id}</span>

        <span className="ml-auto flex items-center gap-1">
          {symbol ? (
            <span className="rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground opacity-70 transition-opacity duration-150 group-hover:opacity-100">
              {symbol}
            </span>
          ) : null}
          {row.interval ? (
            <span className="rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground opacity-70 transition-opacity duration-150 group-hover:opacity-100">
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
      {row.frozen_why && showWhy && (
        <p className="px-3 pb-1 text-xs text-muted-foreground">{row.frozen_why}</p>
      )}
    </li>
  );
}

/**
 * Active sector missions (non-closed) + collapsible Settled drawer for closed missions.
 * Preserves the exact spec MissionIcon (`Map` / `TrendingUp` / `TrendingDown` + frozen mark).
 */
export default function MissionList() {
  const activeId = useSectorStore((s) => s.activeSectorId);
  const [settledOpen, setSettledOpen] = useState(false);

  const missions = useQuery({
    queryKey: ["missions", activeId],
    queryFn: async () => {
      return ((await client.request(`/sectors/${activeId}/missions`)) as MissionRow[]) ?? [];
    },
    enabled: activeId !== null,
  });

  if (activeId === null) return null;

  const rows = missions.data ?? [];
  const activeRows = rows.filter((r) => r.state !== "closed");
  const settledRows = rows.filter((r) => r.state === "closed");

  return (
    <div className="flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
      <section className="flex-1 px-2 pt-2 pb-1">
        <h2 className="px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          Missions
        </h2>
        {missions.isLoading ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading missions…</p>
        ) : missions.error ? (
          <p className="px-2 py-1.5 text-xs text-destructive">
            {missions.error instanceof ApiError
              ? (missions.error.detail ?? missions.error.message)
              : "The mission read failed."}
          </p>
        ) : activeRows.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground/80">No active missions.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {activeRows.map((r) => (
              <Row key={r.id} row={r} />
            ))}
          </ul>
        )}
      </section>

      {/* Collapsible Settled <N> › drawer pinned above bottom Space Switcher Rail */}
      {settledRows.length > 0 && (
        <section className="mt-auto border-t border-sidebar-border/70 px-2 py-1.5">
          <button
            type="button"
            onClick={() => setSettledOpen((v) => !v)}
            aria-expanded={settledOpen}
            data-testid="settled-missions-toggle"
            className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:scale-[0.98]"
          >
            <span>Settled</span>
            <span className="flex items-center gap-1 tabular-nums">
              <span>{settledRows.length}</span>
              <ChevronRight
                className={cn(
                  "size-3.5 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  settledOpen && "rotate-90",
                )}
              />
            </span>
          </button>

          <AnimatePresence initial={false}>
            {settledOpen && (
              <motion.div
                key="settled-list"
                initial={{ opacity: 0, translateY: -4 }}
                animate={{ opacity: 1, translateY: 0 }}
                exit={{ opacity: 0, translateY: -4 }}
                transition={{ duration: 0.16, ease: EASE_OUT }}
                className="mt-1 max-h-[180px] overflow-y-auto"
              >
                <ul className="flex flex-col gap-0.5">
                  {settledRows.map((r) => (
                    <Row key={r.id} row={r} />
                  ))}
                </ul>
                <Link
                  to="/history"
                  className="mt-1 flex items-center justify-between rounded-md px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                >
                  <span>View all in History</span>
                  <ArrowRight className="size-3" />
                </Link>
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      )}
    </div>
  );
}
