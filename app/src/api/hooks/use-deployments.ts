/**
 * Deployments against the live host (9.2-master-r1 F1): deploy, approval by
 * values_hash, pause, resume and undeploy — the routes in host-old server.ts
 * (`POST /deployments`, `GET /deployments/:id`, `.../approve|pause|resume|undeploy`).
 *
 * Deployment state machine (laws/state-machine.mdx#deployment): `awaiting_approval`
 * → approve → `deployed` ⇄ `paused` → undeploy → `winding_down` → `stopped`
 * (or decline → `stopped`). The studio's approve screen shows exactly what is
 * approved: values, sources and the values_hash the approve call must send back
 * (deployments.mdx rules 2 and 4).
 *
 * Undeploy is a conversation, not a button (9.2e): with positions open the
 * route refuses 409 carrying `open_missions` and `choices` beside its own
 * sentence, and the question is rendered from that refusal, verbatim — never
 * written in the app (strategies.mdx, "Deploying").
 */
import { useQuery } from "@tanstack/react-query";

import api, { ApiError } from "@/api/client";
import type { WiringDiff, WiringView } from "@/api/hooks/use-wiring";
import { toQueryState, type QueryState } from "@/api/query-state";
import type { UndeployChoice, UndeployRefusal, UndeployResult } from "@/types/deployment";

/** One deployment as `readDeployment` writes it (reflex/commands.ts): `sources` is each value's origin
 * (`you`, `template`, or `scout` with its reason — deployments.mdx Fields), `values_hash` rides on
 * the read. The host never sends a `from`. */
export interface HostDeployment {
  id: number;
  sector_id: number;
  orb_id: number;
  version_id: number;
  template_id?: number | null;
  lanes?: Record<string, { orb_id: number; source: string }>;
  /** Every concrete instance binding on this deployment (orbs + data threads), hashed into `values_hash`. */
  bindings?: Record<string, { instance_id: number; thread: string; orb_id: number | null; source: string }>;
  trade: unknown;
  interval: string;
  state: string;
  last_bar: number | null;
  sources: Record<string, { source: "you" | "template" | "scout"; reason?: string }>;
  fitted: string | null;
  file: string | null;
  surface_hash: string | null;
  assets: string[];
  values_hash: string;
  /** Canonical wiring projection resolved by the host for this deployment. */
  wiring?: WiringView;
  /** Immutable approval hash accepted when this deployment was approved. */
  approved_hash?: string | null;
  /** A newer template version than the one running (deployments.mdx rule 6); absent when on the newest. */
  upgrade?: { version: string; hash: string };
  /** The held upgrade's hash, once `POST .../upgrade` has run; the approve call sends it back. */
  pending_upgrade?: { version: string; hash: string; wiring?: WiringView; diff?: WiringDiff };
  created_at?: number;
}

const get = <T>(path: string, params?: Record<string, unknown>) => api.get<T>(path, params ? { params } : undefined).then(({ data }) => data);
const post = <T>(path: string, body?: unknown) => api.post<T>(path, body).then(({ data }) => data);

/** `GET /deployments/:id` — the read the approval screen approves against. */
export async function deploymentQueryFn(id: number): Promise<HostDeployment> {
  return get<HostDeployment>(`/deployments/${id}`);
}

/** `GET /deployments/:id` — fetch one deployment by id (e.g. for mission strategy/chart context). */
export function useDeployment(deploymentId: number | null | undefined) {
  return useQuery({
    queryKey: ["deployment", deploymentId ?? null],
    queryFn: () => deploymentQueryFn(deploymentId!),
    enabled: typeof deploymentId === "number" && deploymentId > 0,
    staleTime: 60_000,
    retry: false,
  });
}

/** `GET /deployments?sector_id=` — what is trading in a sector (dashboard cards, archive list). */
export async function deploymentsQueryFn(sectorId?: number): Promise<HostDeployment[]> {
  return get<HostDeployment[]>("/deployments", sectorId === undefined ? {} : { sector_id: sectorId });
}

/** The sector's deployments, one live read per screen that needs them. */
export function useDeployments(sectorId: number | undefined): QueryState<HostDeployment[]> {
  const query = useQuery({
    queryKey: ["deployments", sectorId],
    queryFn: () => deploymentsQueryFn(sectorId),
    enabled: sectorId !== undefined,
  });
  return toQueryState(query, "Could not load this sector's deployments.");
}

/** `POST /deployments` — deploy a strategy file (lanes, orb_id, trade, interval, values, file). */
export function createDeploymentRequest(input: {
  command_id: string;
  version_id: number;
  sector_id?: number;
  orb_id?: number;
  lanes?: Record<string, number>;
  trade?: unknown;
  interval?: string;
  values?: Record<string, number>;
  file?: string;
}): Promise<HostDeployment> {
  return post<HostDeployment>("/deployments", input);
}

/** `POST /deployments/:id/approve { values_hash }` — approves exactly what was shown. */
export function approveDeploymentRequest(id: number, valuesHash: string): Promise<HostDeployment> {
  return post<HostDeployment>(`/deployments/${id}/approve`, { values_hash: valuesHash });
}

/** `POST /deployments/:id/upgrade { version? }` — holds the offered version (rule 6). */
export function holdUpgradeRequest(id: number, version?: string): Promise<HostDeployment> {
  return post<HostDeployment>(`/deployments/${id}/upgrade`, version === undefined ? {} : { version });
}

/** `POST /deployments/:id/upgrade/approve { values_hash }` — approves the held upgrade by its hash. */
export function approveUpgradeRequest(id: number, valuesHash: string): Promise<HostDeployment> {
  return post<HostDeployment>(`/deployments/${id}/upgrade/approve`, { values_hash: valuesHash });
}

/** `POST /deployments/:id/decline` — the approval refused, ends stopped. */
export function declineDeploymentRequest(id: number): Promise<HostDeployment> {
  return post<HostDeployment>(`/deployments/${id}/decline`);
}

/** `POST /deployments/:id/pause` / `.../resume` — no new entries, or back to trading. */
export function pauseDeploymentRequest(id: number): Promise<HostDeployment> {
  return post<HostDeployment>(`/deployments/${id}/pause`);
}
export function resumeDeploymentRequest(id: number): Promise<HostDeployment> {
  return post<HostDeployment>(`/deployments/${id}/resume`);
}

/** `POST /deployments/:id/chat { text }` — talk to the fitting scout for a deployment. */
export function deploymentChatRequest(id: number, text: string): Promise<{ seq: number }> {
  return post<{ seq: number }>(`/deployments/${id}/chat`, { text });
}

/** `POST /deployments/:id/compare` — run a scout-vs-pass comparison replay on a deployment (`Compare = z.strictObject({ from, to })`). */
export function compareDeploymentRequest(
  id: number,
  input: { from: number; to: number },
): Promise<unknown> {
  return post(`/deployments/${id}/compare`, {
    from: input.from,
    to: input.to,
  });
}

/** The deployment state after undeploy answers: stopped or winding down. */
const toOutcome = (d: HostDeployment): UndeployResult => ({
  status: d.state === "stopped" ? "undeployed" : "winding_down",
  closing: [],
  still_open: [],
});

/** `POST /deployments/:id/undeploy { close? }` — or the 409 question as a value. */
export async function undeployDeploymentRequest(id: number, close?: boolean): Promise<UndeployResult> {
  const d = await post<HostDeployment>(`/deployments/${id}/undeploy`, close === undefined ? {} : { close });
  return toOutcome(d);
}

/**
 * The route's own refusal question, verbatim. 409 carries `open_missions`
 * (`{ id, orb_id, state }`) and `choices` (`[{ close: true }, { close: false }]`);
 * the dialog renders the sentence + positions as given — the host already
 * named them, so nothing here hardcodes a question of our own. `null` when the
 * error isn't that refusal (a real fault stays an error). */
export function asUndeployQuestion(error: unknown): UndeployRefusal | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as { error?: string; open_missions?: Array<{ id: number; orb_id: number; state: string }>; choices?: Array<{ close?: boolean }> } | null;
  if (!body || typeof body.error !== "string" || !Array.isArray(body.open_missions)) return null;
  const choices = Array.isArray(body.choices) ? body.choices : [{ close: true }, { close: false }];
  const mapped: UndeployChoice[] = [];
  for (const c of choices) {
    if (c.close === true) mapped.push("close_now");
    else if (c.close === false) mapped.push("keep_managed");
  }
  return {
    message: body.error,
    open_positions: body.open_missions.map((m) => ({ mission_id: m.id, trading_pair: null, orb_id: m.orb_id })),
    choices: mapped.length ? mapped : ["close_now", "keep_managed"],
  };
}
