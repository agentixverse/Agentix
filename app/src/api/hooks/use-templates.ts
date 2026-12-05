/**
 * The studio's reads (9.2e M1): the templates list — one entry per distinct
 * strategy file across deployments, the current sector's first — and the
 * save check the editor runs on every edit.
 *
 * Both are driven through the hook's request functions so tests assert them
 * against a booted host (use-sectors precedent). A failed read is
 * `status: "error"`, never an empty list.
 */
import { useQuery } from "@tanstack/react-query";

import api from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";

/** One strategy file the tradespace knows. */
export interface TemplateFile {
  name: string;
  hash: string;
  file: unknown;
  sectors: number[];
  created_at: number;
  updated_at?: number;
  /** The templates.id the chat/copy routes address (host read field, 9.2e-proposals-ui). */
  template_id: number;
  instruments: { via: string; tick_size: string; lot_step: string; min_qty: string }[];
}

function isAgentixV2Template(file: unknown): boolean {
  let obj: unknown = file;
  if (typeof file === "string") {
    try {
      obj = JSON.parse(file);
    } catch {
      return false;
    }
  }
  return Boolean(obj && typeof obj === "object" && (obj as { agentix?: unknown }).agentix === 2);
}

/** `GET /templates`, optionally ordering the current sector's first. Strictly `agentix: 2` only. */
export async function templatesQueryFn(sectorId?: number): Promise<TemplateFile[]> {
  const { data } = await api.get<TemplateFile[]>("/templates", {
    params: sectorId === undefined ? {} : { sector_id: sectorId },
  });
  return data.filter((t) => isAgentixV2Template(t.file));
}

/** The current sector's files first, all files in tradespace order. */
export function useTemplates(sectorId?: number): QueryState<TemplateFile[]> {
  const query = useQuery({
    queryKey: ["templates", sectorId],
    queryFn: () => templatesQueryFn(sectorId),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  return toQueryState(query, "Could not load your strategies.");
}

export interface CheckWarning {
  block: string | null;
  pointer: string;
  code: string;
  severity: "info" | "warning";
  reason: string;
}

export interface ProtectionSummary {
  entry_block: string;
  via?: string;
  posture: "venue" | "venue_and_harness" | "harness_only" | "none";
  reason?: "venue_unsupported" | "strategy_choice";
  venue_stop_block: string | null;
  venue_stop_updates_on: string | null;
  harness_exit_blocks: string[];
  survives_offline: boolean;
}

/** The composer's check answer, verbatim: passed, names+file, or refusals, plus warnings and protection posture. */
export interface CheckAnswer {
  passed: boolean;
  names?: Record<string, unknown>;
  file?: unknown;
  warnings?: CheckWarning[];
  protection?: ProtectionSummary[];
  refusals?: { block: string | null; pointer: string; code: string; reason: string }[];
}

export interface OrderSubtypeDescriptor {
  type: string;
  category: "execution" | "venue_protection";
  rests: boolean;
  protection?: "venue" | "harness";
}

export interface OrderFieldDescriptor {
  name: string;
  kind: string;
  required: boolean;
  optional: boolean;
  group: string;
  protection?: "venue" | "harness";
  values?: string[];
  allows_held?: boolean;
  description?: string;
}

export interface OrderSchemaDescriptor {
  trade: string;
  mode: string;
  built: boolean;
  known: boolean;
  order_type?: string;
  rests?: boolean;
  order_types: string[];
  subtypes?: OrderSubtypeDescriptor[];
  brackets: boolean;
  venue_supports_stops: boolean;
  fields: OrderFieldDescriptor[];
  error?: string;
}

export function useOrderSchema(trade: string | null | undefined, mode: string | null | undefined, orderType?: string) {
  return useQuery({
    queryKey: ["composer-order-schema", trade ?? "", mode ?? "spot", orderType ?? ""],
    queryFn: async () => {
      const { data } = await api.get<OrderSchemaDescriptor>("/composer/order-schema", {
        params: { trade: trade ?? "", mode: mode ?? "spot", order_type: orderType ?? "" },
      });
      return data;
    },
    enabled: Boolean(trade),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

/** `POST /templates/check`: the file against the installed surface. */
export async function checkTemplate(file: unknown): Promise<CheckAnswer> {
  const { data } = await api.post<CheckAnswer>("/templates/check", {
    file: typeof file === "string" ? file : JSON.stringify(file),
  });
  return data;
}
/** `POST /templates/:id/chat { sector_id, text }` — the user's words to the scout about one template. */
export async function templateChatRequest(templateId: number, sectorId: number, text: string): Promise<{ seq: number }> {
  const { data } = await api.post<{ seq: number }>(`/templates/${templateId}/chat`, { sector_id: sectorId, text });
  return data;
}

/** `POST /templates { command_id, name, file }` — save a new strategy file as a template. */
export async function createTemplateRequest(input: {
  command_id?: string;
  name: string;
  file: unknown;
}): Promise<{ id: number; version_id: number; hash: string; state: string }> {
  const { data } = await api.post<{ id: number; version_id: number; hash: string; state: string }>("/templates", {
    command_id: input.command_id ?? `tpl:${crypto.randomUUID()}`,
    name: input.name,
    file: typeof input.file === "string" ? input.file : JSON.stringify(input.file),
  });
  return data;
}

/** `DELETE /templates/:id` — soft-delete a strategy template (refused while a deployment is active). */
export async function deleteTemplateRequest(
  templateId: number,
): Promise<{ id: number; deleted: boolean; deleted_at: number }> {
  const { data } = await api.delete<{ id: number; deleted: boolean; deleted_at: number }>(
    `/templates/${templateId}`,
  );
  return data;
}

/** `POST /templates/:id/copy` — copy a group between template versions/paths. */
export async function copyGroupRequest(
  templateId: number,
  input: {
    sector_id: number;
    from: { version: string; path: string };
    to: { path: string };
    rename?: Record<string, string>;
  },
): Promise<unknown> {
  const { data } = await api.post(`/templates/${templateId}/copy`, input);
  return data;
}

/** `POST /templates/save-group` — save a standalone reusable group as a template. */
export async function saveGroupRequest(input: {
  command_id?: string;
  name: string;
  group: unknown;
  uses?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  rooms?: Record<string, unknown>;
}): Promise<unknown> {
  const { data } = await api.post("/templates/save-group", {
    command_id: input.command_id ?? `grp:${crypto.randomUUID()}`,
    name: input.name,
    group: input.group,
    ...(input.uses !== undefined ? { uses: input.uses } : {}),
    ...(input.inputs !== undefined ? { inputs: input.inputs } : {}),
    ...(input.rooms !== undefined ? { rooms: input.rooms } : {}),
  });
  return data;
}

