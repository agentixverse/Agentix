import type { SectorKill } from "@/api/hooks/use-orbs";

export type KillScopeOrb = {
  id: number;
  network?: string;
  threads?: Array<{ name: string; state?: string }>;
};

export type KillScopeContext = {
  sectorId?: number;
  deploymentId?: number | null;
  missionId?: number | null;
  /** Known orb IDs bound to the currently viewed deployment, mission, or orb page. */
  orbIds?: number[];
  /** Trade threads declared by an undeployed strategy template (e.g. `["binance-testnet"]`). */
  strategyTradeThreads?: string[];
  /** Sector orbs used to match undeployed template trade threads to orb-scoped kills. */
  orbs?: KillScopeOrb[];
};

/**
 * Filter standing kills strictly to those whose scope applies to the currently viewed context.
 * Prevents an orb-scoped kill (e.g. `orb: 2` on `binance-testnet`) from leaking onto an unrelated
 * strategy, deployment, or orb (e.g. `orb: 1` on `paper-net`).
 */
export function filterRelevantKills(kills: readonly SectorKill[], ctx: KillScopeContext): SectorKill[] {
  return kills.filter((k) => {
    const kind = k.scope?.kind;
    if (kind === "tradespace") return true;
    if (kind === "sector") {
      return ctx.sectorId === undefined || k.scope.id === ctx.sectorId;
    }
    if (kind === "strategy") {
      return ctx.deploymentId != null && k.scope.id === ctx.deploymentId;
    }
    if (kind === "mission") {
      return ctx.missionId != null && k.scope.id === ctx.missionId;
    }
    if (kind === "orb") {
      if (k.scope.id === undefined) return false;
      if (ctx.orbIds && ctx.orbIds.length > 0) {
        return ctx.orbIds.includes(k.scope.id);
      }
      if (ctx.strategyTradeThreads && ctx.strategyTradeThreads.length > 0 && ctx.orbs) {
        const orb = ctx.orbs.find((o) => o.id === k.scope.id);
        if (!orb) return false;
        const orbThreads = new Set<string>([
          ...(orb.network ? [orb.network] : []),
          ...(orb.threads ?? []).filter((t) => !t.state || t.state === "attached").map((t) => t.name),
        ]);
        return ctx.strategyTradeThreads.some((t) => orbThreads.has(t));
      }
      return false;
    }
    return false;
  });
}
