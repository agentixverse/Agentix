/**
 * What is trading in this sector, right now.
 *
 * Joins two live endpoints per strategy — the folder list (`GET /api/strategies
 * ?sectorId=`) and its deployment (`GET /api/strategies/:id/deployment`) —
 * because neither alone answers the question the card asks.
 *
 * The folder row carries `status` and `deployed_compilation_id`. It does NOT
 * carry `current_folder_hash`, and without that there is no way to tell a
 * deployed strategy that matches its artifact from one whose author has edited
 * it since. That distinction is the one un-collapsed in R8: `dirty` means the
 * LIVE ARTIFACT is behind the folder, and it is the difference between "this is
 * what is trading" and "this is not what is trading any more". A card that
 * skipped it would be the calm-looking lie again.
 *
 * ── SECTOR FILTERING IS REAL — I CHECKED ──────────────────────────────────
 * `?sectorId=` is honoured by the controller. `?sector_id=` is silently ignored
 * and returns every strategy the user owns, which is the sort of thing that
 * would have put another sector's strategies on this dashboard. The adapter
 * uses the camelCase spelling the host actually reads.
 */

import { useQueries } from "@tanstack/react-query";

import api from "@/api/client";
import { useStrategies } from "@/api/adapters/strategy-studio";
import { type QueryState } from "@/api/query-state";
import type { Deployment } from "@/types/strategy-compile";
import type { StrategyFolder } from "@/types/strategy-studio";

export interface DeployedStrategy {
  strategy: StrategyFolder;
  deployment: Deployment;
}

export interface SectorDeployments {
  rows: DeployedStrategy[];
  /**
   * Strategies whose deployment could not be read.
   *
   * Carried alongside the rows rather than thrown, because one unreadable
   * strategy does not make the other three unknowable — but a silently shorter
   * list is how "something is trading that I cannot see" happens.
   */
  unreadable: number;
}

/**
 * Strategies in this sector that are LIVE or READY — everything past authoring.
 *
 * Drafts are excluded on purpose: this widget answers "what is trading", and a
 * draft has never traded. The strategies list page is where drafts belong.
 */
export function useSectorDeployments(
  sectorId: number | null,
  options?: { refetchInterval?: number | false }
): QueryState<SectorDeployments> {
  const strategies = useStrategies(sectorId, options);

  const candidates =
    strategies.status === "ready"
      ? strategies.data.filter((folder) => folder.status !== "draft")
      : [];

  const deployments = useQueries({
    queries: candidates.map((folder) => ({
      queryKey: ["strategy", folder.id, "deployment"],
      queryFn: async (): Promise<Deployment> => {
        const { data } = await api.get<{ deployment: Deployment }>(
          `/strategies/${folder.id}/deployment`
        );
        return data.deployment;
      },
      refetchInterval: options?.refetchInterval,
    })),
  });

  if (strategies.status !== "ready") return strategies;

  /*
    One failed deployment read must not blank the whole widget — the other
    strategies in the sector are still knowable and still trading. But it must
    not silently vanish either, so a strategy whose deployment cannot be read is
    dropped from the list and counted, and the widget says how many it could not
    read. Partial knowledge, stated.
  */
  const rows: DeployedStrategy[] = [];
  candidates.forEach((strategy, index) => {
    const result = deployments[index];
    if (result?.data) rows.push({ strategy, deployment: result.data });
  });

  if (deployments.some((result) => result.isPending)) {
    return { status: "loading" };
  }

  return {
    status: "ready",
    data: { rows, unreadable: candidates.length - rows.length },
  };
}
