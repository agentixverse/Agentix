/**
 * Thin host API wrappers complementing `app/src/api/hooks/use-*.ts`,
 * matched verbatim to `host-old/src/api/server.ts`.
 */
import api from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";

export type KillScope =
  | { kind: "tradespace" }
  | { kind: "sector"; id: number }
  | { kind: "orb"; id: number }
  | { kind: "strategy"; id: number }
  | { kind: "mission"; id: number };

export type TradeJsonPayload = Record<
  string,
  {
    assets: string[];
    side: "buy" | "sell";
    type: string;
    qty: { asset: string; decimals: number; amount: string };
  }
>;

/** Builds a 1-key `TradeJson` object keyed by mode name (e.g. `{ spot: { ... } }`), matching `host-old/src/modes/index.ts`. */
export function buildTradePayload(tradeConn?: { mode?: string; assets?: string[] } | null): TradeJsonPayload {
  const mode = tradeConn?.mode?.trim() || "spot";
  const assets = tradeConn?.assets?.length ? tradeConn.assets : ["x:ETH", "x:USDC"];
  return {
    [mode]: {
      assets,
      side: "buy",
      type: "market",
      qty: { asset: assets[0] ?? "x:ETH", decimals: 8, amount: "10000000" },
    },
  };
}

/** Builds a schema-valid `KillScope` (`packages/spec/schemas/journal.kill.schema.json`). */
export function buildKillScope(
  scopeKind: "sector" | "orb" | "strategy",
  ids: { sectorId: number; orbId?: number; deploymentId?: number },
): KillScope {
  if (scopeKind === "strategy" && ids.deploymentId !== undefined) {
    return { kind: "strategy", id: ids.deploymentId };
  }
  if (scopeKind === "orb" && ids.orbId !== undefined) {
    return { kind: "orb", id: ids.orbId };
  }
  return { kind: "sector", id: ids.sectorId };
}

/** Builds the strict `POST /missions/:id/answer` payload (`{ block, answer }`). */
export function buildAnswerPayload(block: string, answer: "yes" | "no"): { block: string; answer: "yes" | "no" } {
  return { block, answer };
}

/** `POST /sectors/:id/kill { scope, level, why }` */
export async function raiseSectorKillRequest(
  sectorId: number,
  input: { scope: KillScope; level: "reduce" | "flatten"; why: string },
): Promise<unknown> {
  const { data } = await api.post(`/sectors/${sectorId}/kill`, input);
  return data;
}

/** `POST /sectors/:id/lift { id }` */
export async function liftSectorKillRequest(sectorId: number, killId: string): Promise<unknown> {
  const { data } = await api.post(`/sectors/${sectorId}/lift`, { id: killId });
  return data;
}

/** `POST /deployments/:id/pause` */
export async function pauseDeploymentRequest(id: number): Promise<HostDeployment> {
  const { data } = await api.post<HostDeployment>(`/deployments/${id}/pause`, {});
  return data;
}

/** `POST /deployments/:id/resume` */
export async function resumeDeploymentRequest(id: number): Promise<HostDeployment> {
  const { data } = await api.post<HostDeployment>(`/deployments/${id}/resume`, {});
  return data;
}

/** `POST /deployments/:id/decline` */
export async function declineDeploymentRequest(id: number): Promise<HostDeployment> {
  const { data } = await api.post<HostDeployment>(`/deployments/${id}/decline`, {});
  return data;
}

/** `POST /deployments/:id/chat { text }` */
export async function deploymentChatRequest(id: number, text: string): Promise<unknown> {
  const { data } = await api.post(`/deployments/${id}/chat`, { text });
  return data;
}

/** `POST /missions/:id/answer { block, answer }` */
export async function answerMissionRequest(
  missionId: number,
  block: string,
  answer: "yes" | "no",
): Promise<unknown> {
  const { data } = await api.post(`/missions/${missionId}/answer`, buildAnswerPayload(block, answer));
  return data;
}
