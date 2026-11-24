/**
 * Thin host API wrappers complementing `app/src/api/hooks/use-*.ts`,
 * matched verbatim to `host-old/src/api/server.ts`.
 */
import api from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";

export type KillScope =
  | { kind: "sector" }
  | { kind: "orb"; id: number }
  | { kind: "deployment"; id: number }
  | { kind: "mission"; id: number };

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

/** `POST /missions/:id/answer { answer }` */
export async function answerMissionRequest(missionId: number, answer: string): Promise<unknown> {
  const { data } = await api.post(`/missions/${missionId}/answer`, { answer });
  return data;
}
