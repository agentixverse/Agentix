/**
 * "Which strategy did this?" — answered on the trade, at last.
 *
 * ── THE THREE-ROUND HISTORY, BECAUSE IT EXPLAINS THE SHAPE ────────────────
 * R10: I refused to label sector activity as a strategy's, because trades
 * carried no attribution and the one-deployed-strategy-per-sector rule made
 * the inference *look* safe. R12-A began writing `strategy_folder_id` and
 * `compilation_id`. R13 found them written and selected by no read endpoint —
 * present in the database, unreachable over the wire. R15-A added them to all
 * three selects. This component is the consumption.
 *
 * ── WHY THE NAME IS RESOLVED HERE AND NOT ON THE WIRE ─────────────────────
 * The selects carry IDS only; there is no join to `strategy_folders`. Rather
 * than ask for a contract change, the name is looked up against the sector's
 * strategy list — data this app already fetches for the studio. That is a
 * client-side join over already-present data, not an invented field.
 *
 * It can miss, and the misses are rendered distinctly, because collapsing them
 * is the exact bug this codebase keeps paying for:
 *
 *   ids absent          -> "Not attributed"   (genuinely no strategy; old rows)
 *   ids present, no name-> "Strategy #4"      (deleted folder, or list absent)
 *   ids present + name  -> "Momentum v2"      (the answer)
 *
 * The middle case is deliberately not silent. A trade that names a strategy we
 * cannot find is a fact worth seeing — it usually means the folder was deleted
 * out from under a live artifact, which is a thing someone should know.
 */

import { Link } from "@tanstack/react-router";
import { GitCommitHorizontal } from "lucide-react";

import type { Trade } from "@/api/types";
import { cn } from "@/utils";

/*
  `useStrategyName` is GONE — the wire answers this now.

  R15 resolved the name client-side against the sector's strategy list because
  the selects carried ids only. A's R18 adds `folder_name` to the join, which is
  a better answer than mine was: mine reported what the folder is called TODAY,
  the wire reports what it was called WHEN IT ACTED. A trade's history should
  not change because someone renamed a strategy afterwards.

  The three rendered states are unchanged, and the middle one now means
  something sharper: ids present with no name is the host telling us the folder
  is gone, not this component failing to find it.
*/
export function StrategyAttribution({
  trade,
  className,
  showCompilation = false,
}: {
  trade: Trade;
  className?: string;
  /** The artifact id matters on the detail view, not in a dense list. */
  showCompilation?: boolean;
}) {
  const ext = trade as Trade & { strategy_name?: string | null; deployment_id?: number | null };
  const name = trade.folder_name ?? ext.strategy_name ?? undefined;
  const strategyId = trade.strategy_folder_id ?? ext.deployment_id ?? null;
  const hasAttribution = Boolean(name) || strategyId !== null;

  if (!hasAttribution) {
    return (
      <span
        className={cn("text-muted-foreground text-xs", className)}
        data-testid="attribution-none"
        title="This trade action records no strategy — it predates attribution, or no strategy was responsible."
      >
        Not attributed
      </span>
    );
  }

  const targetKey = name ?? (strategyId != null ? String(strategyId) : null);

  if (!targetKey) {
    return (
      <span
        className={cn(
          "text-muted-foreground flex items-center gap-1 text-xs",
          className
        )}
        data-testid="attribution"
        data-strategy-id={strategyId ?? undefined}
      >
        <GitCommitHorizontal className="size-3" />
        {name ?? `Strategy #${strategyId}`}
      </span>
    );
  }

  return (
    <Link
      to="/observatory/strategies/$id"
      params={{ id: targetKey }}
      search={{
        mode: "live",
        ...(ext.deployment_id != null ? { deployment: ext.deployment_id } : {}),
        mission: trade.id,
      }}
      className={cn(
        "text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs transition-colors hover:underline underline-offset-2",
        className
      )}
      data-testid="attribution"
      data-strategy-id={strategyId ?? undefined}
      title={`Open ${name ?? `Strategy #${strategyId}`} strategy`}
    >
      <GitCommitHorizontal className="size-3 shrink-0" />
      {name ?? `Strategy #${strategyId}`}
      {showCompilation && trade.compilation_id != null && (
        <>
          {" · "}
          <span title="The pinned compilation this trade ran against — not necessarily what is deployed now.">
            compilation #{trade.compilation_id}
          </span>
        </>
      )}
      {showCompilation && trade.compilation_id == null && ext.deployment_id != null && (
        <>
          {" · "}
          <span>deployment #{ext.deployment_id}</span>
        </>
      )}
    </Link>
  );
}
