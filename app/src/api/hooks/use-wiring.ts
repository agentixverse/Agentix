/**
 * Wiring Inspector, Approval Diff, and Shared Feed Consumers hooks.
 *
 * Renders the exact `WiringView`, `WiringDiff`, and `InstanceConsumersResponse`
 * returned by the host API — zero duplicated resolution logic in the app.
 */
import { useQuery } from "@tanstack/react-query";

import api, { ApiError } from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";

export type HandleStatus = "active" | "stopped" | "broken" | "unbound";

export interface WiringRoomUse {
  key: string;
  room: string;
  last: number;
  clock: boolean;
}

export interface WiringToolUse {
  tool: string;
  op: string;
  pure: boolean;
  conditional: boolean;
}

export interface WiringDoorOp {
  tool: string;
  op: "trade" | "amend" | "cancel" | "close" | "transfer";
  conditional: boolean;
  implicit: boolean;
}

export interface WiringTarget {
  instance_id: number;
  thread: string;
  release_hash: string;
  reviewed_release_hash: string | null;
  orb_id: number | null;
  orb_name: string | null;
  orb_address: string | null;
  paper: boolean;
}

export interface WiringHandle {
  handle: string;
  kind: "orb" | "thread";
  expected_thread: string;
  sector_id: number | null;
  sector_mode: "live" | "paper" | null;
  source: "you" | "chosen" | "sector" | "unbound";
  status: HandleStatus;
  stopped_at: number | null;
  reason: string | null;
  target: WiringTarget | null;
  rooms: WiringRoomUse[];
  bus_tools: WiringToolUse[];
  door_ops: WiringDoorOp[];
}

export interface WiringView {
  version_hash: string | null;
  sector_id: number | null;
  sector_mode: "live" | "paper" | null;
  handles: WiringHandle[];
  clocks: WiringRoomUse[];
  local_pure_tools: WiringToolUse[];
}

export interface WiringHandleDiff {
  handle: string;
  change: "added" | "removed" | "changed" | "unchanged";
  authority_changed: boolean;
  target_changed: boolean;
  release_changed: boolean;
  status_changed: boolean;
  rooms_changed: boolean;
  summary: string[];
  before: WiringHandle | null;
  after: WiringHandle | null;
  added_door_ops: WiringDoorOp[];
  removed_door_ops: WiringDoorOp[];
  added_bus_tools: WiringToolUse[];
  removed_bus_tools: WiringToolUse[];
  added_rooms: WiringRoomUse[];
  removed_rooms: WiringRoomUse[];
  changed_rooms: { key: string; room: string; before_last: number; after_last: number }[];
}

export interface WiringDiff {
  changed: boolean;
  summary: string[];
  handles: WiringHandleDiff[];
}

export interface WiringPreviewInput {
  file: string;
  version_id?: number;
  sector_id?: number;
  orb_id?: number;
  lanes?: Record<string, number>;
  compare_to_deployment_id?: number;
}

export interface WiringPreviewResponse {
  wiring: WiringView;
  ready_to_deploy: boolean;
  blockers: string[];
  approval_hash: string | null;
  diff?: WiringDiff;
}

export interface InstanceConsumerEntry {
  deployment_id: number;
  version: string | null;
  key: string | null;
  last: number;
}

export interface InstanceRoomDemand {
  room: string;
  effective_last: number;
  consumers: InstanceConsumerEntry[];
}

export interface InstanceConsumersResponse {
  instance_id: number;
  sector_id: number;
  thread: string;
  release_hash: string;
  orb_id: number | null;
  worker_state: "sleeping" | "starting" | "ready" | "stopping" | "stopped";
  in_flight_calls: number;
  rooms: InstanceRoomDemand[];
}

export interface StaleApprovalConflict {
  error: string;
  fresh?: HostDeployment;
  diff?: WiringDiff;
}

const get = <T>(path: string) => api.get<T>(path).then(({ data }) => data);
const post = <T>(path: string, body?: unknown) => api.post<T>(path, body).then(({ data }) => data);

/** `POST /deployments/preview-wiring` — read-only candidate wiring preview. */
export function previewWiringRequest(input: WiringPreviewInput): Promise<WiringPreviewResponse> {
  return post<WiringPreviewResponse>("/deployments/preview-wiring", input);
}

/** Query candidate wiring for a draft or selection change (no execution side effects). */
export function useWiringPreview(input: WiringPreviewInput | null, enabled = true) {
  const keyPayload = input
    ? JSON.stringify({
        file: input.file,
        version_id: input.version_id ?? null,
        sector_id: input.sector_id ?? null,
        orb_id: input.orb_id ?? null,
        lanes: input.lanes ?? null,
        compare_to_deployment_id: input.compare_to_deployment_id ?? null,
      })
    : null;
  return useQuery({
    queryKey: ["wiring-preview", keyPayload],
    queryFn: () => previewWiringRequest(input!),
    enabled: enabled && Boolean(input?.file),
    staleTime: 5_000,
    retry: false,
  });
}

/** `GET /instances/:id/consumers` — read-only live consumers view (leaves sleeping workers asleep). */
export function instanceConsumersQueryFn(instanceId: number): Promise<InstanceConsumersResponse> {
  return get<InstanceConsumersResponse>(`/instances/${instanceId}/consumers`);
}

/** Read-only hook for an instance's live consumers; only fetches when `enabled` is true (panel open). */
export function useInstanceConsumers(instanceId: number | null | undefined, enabled = false) {
  return useQuery({
    queryKey: ["instance-consumers", instanceId ?? null],
    queryFn: () => instanceConsumersQueryFn(instanceId!),
    enabled: enabled && typeof instanceId === "number" && instanceId > 0,
    staleTime: 5_000,
    retry: false,
  });
}

/**
 * Parse a `409` stale-approval conflict from `POST /deployments/:id/approve`
 * or `POST /deployments/:id/upgrade/approve`, returning `{ error, fresh, diff }`
 * so the review screen can refresh immediately and show what changed.
 */
export function asStaleApprovalConflict(error: unknown): StaleApprovalConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as {
    error?: unknown;
    fresh?: HostDeployment;
    diff?: WiringDiff;
  } | null;
  if (!body || typeof body.error !== "string") return null;
  if (!body.fresh && !body.diff) return null;
  return {
    error: body.error,
    fresh: body.fresh,
    diff: body.diff,
  };
}

/**
 * Partition and sort handle diffs so reviewers see the highest-risk changes first:
 * authority changes → target/account swaps → release changes → status changes → room/depth changes.
 */
export function partitionHandleDiffs(handles: readonly WiringHandleDiff[]): {
  changed: WiringHandleDiff[];
  unchanged: WiringHandleDiff[];
} {
  const changed: WiringHandleDiff[] = [];
  const unchanged: WiringHandleDiff[] = [];
  for (const h of handles) {
    if (h.change === "unchanged") unchanged.push(h);
    else changed.push(h);
  }
  const priority = (h: WiringHandleDiff): number => {
    if (h.authority_changed || h.added_door_ops.length > 0 || h.removed_door_ops.length > 0) return 0;
    if (h.target_changed) return 1;
    if (h.release_changed) return 2;
    if (h.status_changed) return 3;
    if (h.rooms_changed) return 4;
    return 5;
  };
  changed.sort((a, b) => priority(a) - priority(b) || a.handle.localeCompare(b.handle));
  unchanged.sort((a, b) => a.handle.localeCompare(b.handle));
  return { changed, unchanged };
}

/** Concise authority summary for a handle pill (pure display helper over host data). */
export function summarizeHandleAuthority(handle: WiringHandle): string {
  const doorOps = [...new Set(handle.door_ops.map((d) => d.op))];
  if (doorOps.length > 0) return `Door: ${doorOps.join(", ")}`;
  const busTools = [...new Set(handle.bus_tools.map((t) => t.op || t.tool))];
  if (busTools.length > 0) return `Bus: ${busTools.join(", ")}`;
  return "Reads only";
}

/** Short display of a release hash (first 10 chars). */
export function shortReleaseHash(hash: string | null | undefined): string {
  if (!hash) return "—";
  return hash.length > 12 ? hash.slice(0, 10) : hash;
}
