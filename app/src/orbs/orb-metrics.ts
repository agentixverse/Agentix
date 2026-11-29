import type { MissionState } from "@/api/types";
import { holdsPosition } from "@/utils/mission-state";

export interface OrbMissionLike {
  id: number;
  sector_id?: number;
  orb_id?: number | null;
  orb_ids?: number[];
  mission_state: MissionState;
  status?: string;
  realized?: number | null;
  created_at?: string | number;
  summary?: string | null;
  trading_pair?: string | null;
  strategy_name?: string | null;
}

export interface OrbDeploymentLike {
  id: number;
  orb_id?: number | null;
  state: string;
  version_id?: number;
  template_id?: number | null;
  file?: string | null;
  lanes?: Record<string, { orb_id: number }> | Array<{ orb_id: number }> | null;
}

export interface OrbMetrics {
  activeTrades: number;
  totalTrades: number;
  gradedTrades: number;
  totalPnl: number | null;
  winRate: number | null;
}

export interface OrbBadgeMeta {
  connection: "connected" | "created" | "archived" | "other";
  connectionLabel: string;
  mode: "paper" | "simulated" | "live";
  modeLabel: string;
}

export interface OrbBadgeReleaseLike {
  hash: string;
  name: string;
  state: string;
  capabilities?: Record<string, unknown>;
}

/**
 * Resolve honest connection-state and execution-mode badges for an orb.
 * Never conflates network name with connection state and never labels simulated/paper orbs as live.
 */
export function resolveOrbBadges(
  orb: { network: string; state: string; threads?: Array<{ name: string; release_hash?: string }> },
  opts?: { sectorMode?: string | null; releases?: OrbBadgeReleaseLike[] },
): OrbBadgeMeta {
  let connection: OrbBadgeMeta["connection"];
  let connectionLabel: string;
  if (orb.state === "connected") {
    connection = "connected";
    connectionLabel = "Connected";
  } else if (orb.state === "created") {
    connection = "created";
    connectionLabel = "Not connected";
  } else if (orb.state === "archived") {
    connection = "archived";
    connectionLabel = "Archived";
  } else {
    connection = "other";
    connectionLabel = orb.state
      ? orb.state.charAt(0).toUpperCase() + orb.state.slice(1)
      : "Unknown";
  }

  let mode: OrbBadgeMeta["mode"];
  let modeLabel: string;
  if (opts?.sectorMode === "paper" || orb.network.startsWith("paper")) {
    mode = "paper";
    modeLabel = "Paper Trading";
  } else {
    const releases = opts?.releases ?? [];
    const matchedReleases: OrbBadgeReleaseLike[] = [];
    for (const t of orb.threads ?? []) {
      const rel =
        (t.release_hash ? releases.find((r) => r.hash === t.release_hash) : undefined) ??
        releases.find((r) => r.name === t.name && r.state === "installed");
      if (rel) matchedReleases.push(rel);
    }
    const netRel = releases.find((r) => r.name === orb.network && r.state === "installed");
    if (netRel) matchedReleases.push(netRel);

    const isSimulated = matchedReleases.some((r) => r.capabilities?.simulated === true);
    if (isSimulated) {
      mode = "simulated";
      modeLabel = "Simulated";
    } else {
      mode = "live";
      modeLabel = "Live";
    }
  }

  return { connection, connectionLabel, mode, modeLabel };
}

/** True iff the mission is explicitly attributed to `orbId` (via `orb_ids` or `orb_id`). */
export function missionBelongsToOrb(mission: OrbMissionLike, orbId: number): boolean {
  if (Array.isArray(mission.orb_ids) && mission.orb_ids.length > 0) {
    return mission.orb_ids.includes(orbId);
  }
  if (typeof mission.orb_id === "number" && mission.orb_id > 0) {
    return mission.orb_id === orbId;
  }
  return false;
}

/** Filter sector missions strictly to those belonging to `orbId`, ordered newest-first (`id DESC`). */
export function filterOrbMissions<T extends OrbMissionLike>(missions: T[], orbId: number): T[] {
  return missions.filter((m) => missionBelongsToOrb(m, orbId)).sort((a, b) => b.id - a.id);
}

/** True iff the deployment is bound to `orbId` via `orb_id` or any lane. */
export function deploymentBelongsToOrb(deployment: OrbDeploymentLike, orbId: number): boolean {
  if (deployment.orb_id === orbId) return true;
  if (Array.isArray(deployment.lanes)) {
    return deployment.lanes.some((l) => l && l.orb_id === orbId);
  }
  if (deployment.lanes && typeof deployment.lanes === "object") {
    return Object.values(deployment.lanes).some((l) => l && l.orb_id === orbId);
  }
  return false;
}

const ACTIVE_DEPLOYMENT_STATES = new Set(["deployed", "winding_down", "paused", "awaiting_approval", "fitting"]);

/** Filter deployments strictly to those bound to `orbId` (excluding `stopped` when `activeOnly` is true). */
export function filterOrbDeployments<T extends OrbDeploymentLike>(
  deployments: T[],
  orbId: number,
  activeOnly = true,
): T[] {
  return deployments.filter((d) => {
    if (!deploymentBelongsToOrb(d, orbId)) return false;
    if (activeOnly && !ACTIVE_DEPLOYMENT_STATES.has(d.state)) return false;
    return true;
  });
}

/** Extract a human-readable strategy name from a deployment's `file` JSON, falling back to `Deployment #id`. */
export function deploymentDisplayName(deployment: OrbDeploymentLike): string {
  if (deployment.file) {
    try {
      const parsed = JSON.parse(deployment.file) as { name?: unknown };
      if (typeof parsed?.name === "string" && parsed.name.trim()) {
        return parsed.name.trim();
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return `Deployment #${deployment.id}`;
}

/** Compute strict per-orb KPIs from sector missions. Never leaks another orb's numbers. */
export function computeOrbMetrics<T extends OrbMissionLike>(
  missions: T[],
  orbId: number,
): OrbMetrics & { orbMissions: T[] } {
  const orbMissions = filterOrbMissions(missions, orbId);
  const activeTrades = orbMissions.filter((m) => holdsPosition(m.mission_state)).length;
  const totalTrades = orbMissions.length;
  const graded = orbMissions.filter(
    (m) => m.mission_state === "closed" && typeof m.realized === "number" && Number.isFinite(m.realized),
  );
  const totalPnl =
    graded.length > 0 ? graded.reduce((sum, m) => sum + (m.realized as number), 0) : null;
  const wins = graded.filter((m) => (m.realized as number) > 0).length;
  const winRate = graded.length > 0 ? (wins / graded.length) * 100 : null;

  return {
    orbMissions,
    activeTrades,
    totalTrades,
    gradedTrades: graded.length,
    totalPnl,
    winRate,
  };
}

/**
 * Whether an installed network thread release can be used in a sector with `sectorMode`.
 * - `live`: real threads only (`capabilities.simulated !== true`).
 * - `paper`: simulated threads (`capabilities.simulated === true`) or real threads with fork mode (`capabilities.fork === true`).
 * - unknown / unset `sectorMode`: allow all installed network threads.
 */
export function isNetworkAllowedInSector(
  release: { capabilities?: Record<string, unknown> },
  sectorMode?: string | null,
): boolean {
  if (sectorMode === "live") {
    return release.capabilities?.simulated !== true;
  }
  if (sectorMode === "paper") {
    return release.capabilities?.simulated === true || release.capabilities?.fork === true;
  }
  return true;
}

/** Default extension thread names to auto-attach when creating an orb on `networkName`. */
export function defaultExtensionsForNetwork(
  networkName: string,
  allThreads: ReadonlyArray<{ name: string; kind?: string; state?: string }>,
): string[] {
  if (networkName !== "paper-net") return [];
  const hasInstalledPaperDex = allThreads.some(
    (t) => t.name === "paper-dex" && (t.state === undefined || t.state === "installed"),
  );
  return hasInstalledPaperDex ? ["paper-dex"] : [];
}

/** Format a concise, non-duplicative venue subtitle for an orb card (never appends "Network"). */
export function formatOrbVenueSubtitle(
  orb: { network: string },
  badges: OrbBadgeMeta,
): { network: string; modeLabel: string } {
  return {
    network: orb.network,
    modeLabel: badges.modeLabel,
  };
}

export interface SectorOrbsSummary {
  activeOrbsCount: number;
  archivedOrbsCount: number;
  connectedCount: number;
  pendingCount: number;
  activeDeploymentsCount: number;
  deployedCount: number;
  pausedCount: number;
  totalOpenPositions: number;
  totalClosedTrades: number;
  totalRealizedPnl: number | null;
}

/** Aggregate operational telemetry across a sector's active orbs for the `/observatory/orbs` summary strip. */
export function summarizeSectorOrbs(
  orbs: Array<{ id: number; state: string }>,
  missions: OrbMissionLike[],
  deployments: OrbDeploymentLike[],
): SectorOrbsSummary {
  const activeOrbs = orbs.filter((o) => o.state !== "archived");
  const archivedOrbsCount = orbs.length - activeOrbs.length;
  const connectedCount = activeOrbs.filter((o) => o.state === "connected").length;
  const pendingCount = activeOrbs.filter((o) => o.state === "created").length;

  const activeOrbIds = new Set(activeOrbs.map((o) => o.id));
  const seenDeploymentIds = new Set<number>();
  let deployedCount = 0;
  let pausedCount = 0;
  for (const orbId of activeOrbIds) {
    for (const d of filterOrbDeployments(deployments, orbId, true)) {
      if (seenDeploymentIds.has(d.id)) continue;
      seenDeploymentIds.add(d.id);
      if (d.state === "deployed" || d.state === "winding_down") deployedCount += 1;
      else if (d.state === "paused") pausedCount += 1;
    }
  }

  let totalOpenPositions = 0;
  let totalClosedTrades = 0;
  let realizedSum = 0;
  for (const orb of activeOrbs) {
    const m = computeOrbMetrics(missions, orb.id);
    totalOpenPositions += m.activeTrades;
    totalClosedTrades += m.gradedTrades;
    if (m.totalPnl !== null) realizedSum += m.totalPnl;
  }

  return {
    activeOrbsCount: activeOrbs.length,
    archivedOrbsCount,
    connectedCount,
    pendingCount,
    activeDeploymentsCount: seenDeploymentIds.size,
    deployedCount,
    pausedCount,
    totalOpenPositions,
    totalClosedTrades,
    totalRealizedPnl: totalClosedTrades > 0 ? realizedSum : null,
  };
}
