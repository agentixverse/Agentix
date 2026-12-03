/**
 * The studio's test-run reads and launches (9.2e M2): POST /tests, polling
 * GET /tests/:id, POST /tests/:id/cancel, plus the sector journal read whose
 * block.* entries are a block's durable trace account (the runtime's
 * per-cycle trace lines are transient and never persisted — the journal is
 * what persists).
 */
import api, { getApiErrorDetail, getApiErrorMessage } from "@/api/client";
import type { QueryState } from "@/api/query-state";

export interface TestInput {
  command_id: string;
  version_id: number;
  deployment_id?: number;
  thread: string;
  trade: unknown;
  interval: string;
  from: number;
  to: number;
  orb_id?: number;
  scout_pass?: boolean;
  costs?: Record<string, unknown>;
  values?: Record<string, number>;
  sweep?: Record<string, number[]>;
}

export interface TestView {
  id: number;
  version_id: number;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  report: Record<string, unknown> | null;
  reason: string | null;
  created_at?: number;
}

/** One journal row as readJournal returns it (rows carry content as a string). */
export interface JournalRow {
  id: number; type: string; at: number; seq: number; mission_id: number | null;
  /** The deployment the row is about, or null (host bookkeeping such as `reconcile.*` is about the sector). */
  deployment_id: number | null;
  content: { block?: string; id?: string; to?: string; [k: string]: unknown };
}

/** The sector's journal, page by page (after is the seq to continue from), latest page last. */
export async function journalPage(sectorId: number, after = 0): Promise<JournalRow[]> {
  const { data } = await api.get<unknown[]>(`/sectors/${sectorId}/journal`, { params: { after } });
  const rows: JournalRow[] = [];
  for (const raw of data) {
    const row = raw as { id: number; type: string; at: number; seq: number; mission_id: number | null; deployment_id?: number | null; content: string };
    let content: JournalRow["content"] = {};
    try { content = JSON.parse(row.content) as JournalRow["content"]; } catch { content = {}; }
    rows.push({ id: row.id, type: row.type, at: row.at, seq: row.seq, mission_id: row.mission_id, deployment_id: row.deployment_id ?? null, content });
  }
  return rows;
}

/** `POST /tests`: launch a test run (the sandbox computes it, the report follows). */
export async function launchTest(input: TestInput): Promise<TestView> {
  const { data } = await api.post<TestView>("/tests", input);
  return data;
}

/** `GET /tests`: list recent tests, optionally filtered by version_id (newest first). */
export async function listTests(params?: { version_id?: number; limit?: number }): Promise<TestView[]> {
  const { data } = await api.get<TestView[]>("/tests", { params });
  return data ?? [];
}

/** `GET /tests/:id`: one test, with its report once done. */
export async function readTest(id: number): Promise<TestView> {
  const { data } = await api.get<TestView>(`/tests/${id}`);
  return data;
}

/** `POST /tests/:id/cancel`: stop a queued/running test. */
export async function cancelTest(id: number): Promise<TestView> {
  const { data } = await api.post<TestView>(`/tests/${id}/cancel`, {});
  return data;
}
