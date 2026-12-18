import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentixStrategyFile } from "@agentix/harness";
import { serveHost } from "../src/api/server";
import { createHost, type AgentixHost, type SseEvent } from "../src/composition";
import { loadConfig } from "../src/infrastructure/config";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const API_TOKEN = "test-draft-revisions-token-987654321";

const BLANK_DRAFT: AgentixStrategyFile = {
  agentix: 2,
  name: "untitled-strategy",
  directions: "",
  uses: {},
  inputs: {},
  tree: { id: "root", kind: "line", children: [] },
};

const NINE_KIND_ZERO_TRADE: AgentixStrategyFile = {
  agentix: 2,
  name: "nine-kind-zero-trade",
  directions: "Observe bars and write a journal note without placing any trades.",
  explore: { every: "15m" },
  uses: { main: { orb: "paper-net" } },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["paper:sol", "paper:usdc"],
    },
  },
  rooms: {
    bars: {
      from: "main",
      room: "market.{assets}.bar.15m",
      assets: ["pair"],
      last: 30,
    },
  },
  tree: {
    kind: "line",
    id: "sequence",
    state: { hi: "0.0" },
    children: [
      { kind: "let", id: "label", values: { one: "1" } },
      {
        kind: "if",
        id: "decision",
        if: "true",
        then: [
          {
            kind: "all",
            id: "parallel",
            children: [
              {
                kind: "race",
                id: "conditions",
                children: [
                  { kind: "wait", id: "t1", if: "sys.now > 0" },
                  { kind: "wait", id: "t2", if: "sys.now > 0" },
                ],
              },
              {
                kind: "watch",
                id: "observe",
                on: "bars",
                children: [
                  { kind: "set", id: "mutate", values: { hi: "bars.body[0].close" } },
                ],
              },
            ],
          },
        ],
        else: [{ kind: "call", id: "note", tool: "sys.journal.note", input: { text: "ok" } }],
      },
    ],
  },
};

describe("Host unified draft revisions, grouped Undo, and agent preferences API", () => {
  let tmpDir: string;
  let host: AgentixHost;
  let server: ReturnType<typeof serveHost>;
  let baseUrl: string;
  let starterStrategy: AgentixStrategyFile;
  const sseEvents: SseEvent[] = [];
  let unsubSse: (() => void) | null = null;

  async function api<T = any>(
    path: string,
    init?: RequestInit & { skipAuth?: boolean },
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(init?.skipAuth ? {} : { authorization: `Bearer ${API_TOKEN}` }),
    };
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...headers,
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as T) : ({} as T);
    return { status: res.status, body };
  }

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "agentix-draft-revs-"));
    const config = loadConfig({
      AGENTIX_DATA_DIR: join(tmpDir, "data"),
      AGENTIX_THREADS_DIR: join(REPO_ROOT, "threads"),
      AGENTIX_TEMPLATES_DIR: join(REPO_ROOT, "templates"),
      AGENTIX_APP_DIST: join(REPO_ROOT, "app", "dist"),
      AGENTIX_HOST: "127.0.0.1",
      AGENTIX_PORT: "0",
      AGENTIX_STARTING_USDC: "10000",
      AGENTIX_API_TOKEN: API_TOKEN,
    });
    host = createHost(config);
    await host.start();
    unsubSse = host.subscribeSse((ev) => sseEvents.push(ev));
    server = serveHost({
      host,
      hostname: "127.0.0.1",
      port: 0,
      appDistDir: config.appDistDir,
      apiToken: API_TOKEN,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    const boot = await api("/api/bootstrap");
    expect(boot.status).toBe(200);
    starterStrategy = boot.body.starter.strategy;
  }, 60_000);

  afterAll(async () => {
    unsubSse?.();
    try {
      server?.stop(true);
    } catch {}
    try {
      await host?.stop("test-done");
    } catch {}
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }, 30_000);

  test("draft and preference endpoints enforce bearer auth", async () => {
    expect((await api("/api/studio/drafts/draft-auth/state", { skipAuth: true })).status).toBe(401);
    expect((await api("/api/agent/preferences", { skipAuth: true })).status).toBe(401);
  });

  test("GET /state auto-ensures conversation and returns empty initial state", async () => {
    const res = await api("/api/studio/drafts/draft-empty/state");
    expect(res.status).toBe(200);
    expect(res.body.draftId).toBe("draft-empty");
    expect(typeof res.body.conversationId).toBe("string");
    expect(res.body.revisionId).toBeNull();
    expect(res.body.strategy).toBeNull();
    expect(res.body.check).toBeNull();
    expect(res.body.incomplete).toBe(true);
    expect(res.body.visualGraph).toBeNull();
    expect(res.body.canUndo).toBe(false);
    expect(res.body.revisionsCount).toBe(0);
  });

  test("POST /commit supports initial commit, operationId dedup retry, CAS 409 conflict, and SSE draft.updated", async () => {
    const draftId = "draft-cas-1";
    sseEvents.length = 0;

    // 1. Initial commit with expectedHead: null
    const c1 = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-init-1",
        sourceGroup: "manual:init",
        strategy: starterStrategy,
      }),
    });
    expect(c1.status).toBe(200);
    expect(c1.body.deduplicated).toBe(false);
    expect(typeof c1.body.revisionId).toBe("string");
    expect(c1.body.incomplete).toBe(false);
    expect(c1.body.check.passed).toBe(true);
    expect(c1.body.visualGraph).not.toBeNull();
    expect(c1.body.canUndo).toBe(false);

    const rev1 = c1.body.revisionId as string;

    // SSE draft.updated was emitted once
    const draftEvents1 = sseEvents.filter((e) => e.type === "draft.updated");
    expect(draftEvents1.length).toBe(1);
    expect((draftEvents1[0]!.data as { draftId: string; revisionId: string }).draftId).toBe(draftId);
    expect((draftEvents1[0]!.data as { draftId: string; revisionId: string }).revisionId).toBe(rev1);

    // 2. Retrying the exact same operationId deduplicates without mutating or re-emitting SSE
    const c1Retry = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-init-1",
        sourceGroup: "manual:init",
        strategy: starterStrategy,
      }),
    });
    expect(c1Retry.status).toBe(200);
    expect(c1Retry.body.deduplicated).toBe(true);
    expect(c1Retry.body.revisionId).toBe(rev1);
    expect(sseEvents.filter((e) => e.type === "draft.updated").length).toBe(1);

    // 3. Stale expectedHead returns HTTP 409 with currentHead and authoritative state
    const cConflict = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: "rev-stale-does-not-match",
        operationId: "op-conflict-1",
        strategy: starterStrategy,
      }),
    });
    expect(cConflict.status).toBe(409);
    expect(cConflict.body.currentHead).toBe(rev1);
    expect(cConflict.body.strategy.name).toBe(starterStrategy.name);
    expect(cConflict.body.visualGraph).not.toBeNull();
    expect(typeof cConflict.body.error).toBe("string");

    // 4. GET /state reflects committed head
    const st = await api(`/api/studio/drafts/${draftId}/state`);
    expect(st.status).toBe(200);
    expect(st.body.revisionId).toBe(rev1);
    expect(st.body.revisionsCount).toBe(1);
    expect(st.body.canUndo).toBe(false);
  });

  test("POST /commit accepts incomplete blank drafts and 9-kind zero-trade drafts with visualGraph: null", async () => {
    const draftId = "draft-incomplete-and-9kind";

    const cBlank = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-blank-1",
        strategy: BLANK_DRAFT,
      }),
    });
    expect(cBlank.status).toBe(200);
    expect(cBlank.body.incomplete).toBe(true);
    expect(cBlank.body.check.passed).toBe(false);
    expect(cBlank.body.visualGraph).toBeNull();

    const cNine = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: cBlank.body.revisionId,
        operationId: "op-nine-1",
        strategy: NINE_KIND_ZERO_TRADE,
      }),
    });
    expect(cNine.status).toBe(200);
    expect(cNine.body.incomplete).toBe(false);
    expect(cNine.body.visualGraph).toBeNull();
    expect(cNine.body.canUndo).toBe(true);
  });

  test("POST /undo performs grouped Undo, deduplicates retries, rejects CAS 409 and nothing-to-undo 400", async () => {
    const draftId = "draft-undo-1";
    const s1: AgentixStrategyFile = JSON.parse(JSON.stringify(starterStrategy));
    s1.name = "step-one";
    const s2: AgentixStrategyFile = JSON.parse(JSON.stringify(starterStrategy));
    s2.name = "step-two-group-a";
    const s3: AgentixStrategyFile = JSON.parse(JSON.stringify(starterStrategy));
    s3.name = "step-three-group-a";

    // Commit rev1 (root)
    const r1 = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-u-1",
        sourceGroup: "grp-1",
        strategy: s1,
      }),
    });
    expect(r1.status).toBe(200);

    // Nothing to undo at root -> 400
    const uNothing = await api(`/api/studio/drafts/${draftId}/undo`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: r1.body.revisionId,
        operationId: "op-undo-nothing",
      }),
    });
    expect(uNothing.status).toBe(400);

    // Commit rev2 & rev3 in the SAME sourceGroup "grp-ai-turn-1"
    const r2 = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: r1.body.revisionId,
        operationId: "op-u-2",
        sourceGroup: "grp-ai-turn-1",
        strategy: s2,
      }),
    });
    expect(r2.status).toBe(200);

    const r3 = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: r2.body.revisionId,
        operationId: "op-u-3",
        sourceGroup: "grp-ai-turn-1",
        strategy: s3,
      }),
    });
    expect(r3.status).toBe(200);
    expect(r3.body.canUndo).toBe(true);

    // Stale expectedHead on undo -> 409
    const uConflict = await api(`/api/studio/drafts/${draftId}/undo`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: r2.body.revisionId,
        operationId: "op-undo-stale",
      }),
    });
    expect(uConflict.status).toBe(409);
    expect(uConflict.body.currentHead).toBe(r3.body.revisionId);

    // Grouped undo from rev3 jumps back over BOTH rev3 and rev2 to s1!
    const u1 = await api(`/api/studio/drafts/${draftId}/undo`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: r3.body.revisionId,
        operationId: "op-undo-grp-1",
      }),
    });
    expect(u1.status).toBe(200);
    expect(u1.body.deduplicated).toBe(false);
    expect(u1.body.strategy.name).toBe("step-one");

    // Retry same undo operationId -> deduplicated: true
    const u1Retry = await api(`/api/studio/drafts/${draftId}/undo`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: r3.body.revisionId,
        operationId: "op-undo-grp-1",
      }),
    });
    expect(u1Retry.status).toBe(200);
    expect(u1Retry.body.deduplicated).toBe(true);
    expect(u1Retry.body.revisionId).toBe(u1.body.revisionId);
  });

  test("GET and PUT /api/agent/preferences persist scoped preferences with default autoBacktestOnEdit=false", async () => {
    const initial = await api("/api/agent/preferences");
    expect(initial.status).toBe(200);
    expect(initial.body.autoBacktestOnEdit).toBe(false);

    const updated = await api("/api/agent/preferences", {
      method: "PUT",
      body: JSON.stringify({
        autoBacktestOnEdit: true,
        notes: "Prefer 1h candles on SOL",
      }),
    });
    expect(updated.status).toBe(200);
    expect(updated.body.autoBacktestOnEdit).toBe(true);
    // P1-13: preferences notes are standardized as string[] (string input normalized to array)
    expect(updated.body.notes).toEqual(["Prefer 1h candles on SOL"]);
    expect(updated.body.version).toBe(1);

    const after = await api("/api/agent/preferences");
    expect(after.status).toBe(200);
    expect(after.body.autoBacktestOnEdit).toBe(true);
    expect(after.body.notes).toEqual(["Prefer 1h candles on SOL"]);

    // Create a second sector and confirm preferences are isolated per sector
    const createdB = await api("/api/sectors", {
      method: "POST",
      body: JSON.stringify({ name: "Sector Prefs Isolation" }),
    });
    expect(createdB.status).toBe(201);
    const sectorBId = String(createdB.body.sector.id);
    const selB = await api(`/api/sectors/${sectorBId}/select`, { method: "POST" });
    expect(selB.status).toBe(200);

    const prefsB = await api("/api/agent/preferences");
    expect(prefsB.status).toBe(200);
    expect(prefsB.body.autoBacktestOnEdit).toBe(false);

    // Confirm drafts with the same draftId are also isolated per sector
    const draftB = await api("/api/studio/drafts/draft-cas-1/state");
    expect(draftB.status).toBe(200);
    expect(draftB.body.revisionId).toBeNull();
    expect(draftB.body.revisionsCount).toBe(0);
  });
});
