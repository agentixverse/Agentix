import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHost, type AgentixHost } from "../src/composition";
import { serveHost } from "../src/api/server";
import { loadConfig } from "../src/infrastructure/config";

const REPO_ROOT = resolve(import.meta.dir, "../..");

describe("Agentix end-to-end host + workerd + Studio + Paper Orb + Reconciliation", () => {
  let tmpDir: string;
  let host: AgentixHost;
  let server: ReturnType<typeof serveHost>;
  let baseUrl: string;
  let defaultOrbId: string;
  let authoredStrategy: any;

  async function api<T = any>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as T) : ({} as T);
    return { status: res.status, body };
  }

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "agentix-e2e-"));
    const config = loadConfig({
      AGENTIX_DATA_DIR: join(tmpDir, "data"),
      AGENTIX_THREADS_DIR: join(REPO_ROOT, "threads"),
      AGENTIX_TEMPLATES_DIR: join(REPO_ROOT, "templates"),
      AGENTIX_APP_DIST: join(REPO_ROOT, "app", "dist"),
      AGENTIX_HOST: "127.0.0.1",
      AGENTIX_PORT: "0",
      AGENTIX_STARTING_USDC: "10000",
    });
    host = createHost(config);
    await host.start();
    server = serveHost({
      host,
      hostname: "127.0.0.1",
      port: 0,
      appDistDir: config.appDistDir,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  }, 60_000);

  afterAll(async () => {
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

  test("GET / serves built editorial UI from app/dist", async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<div id="root">');
  });

  test("GET /api/bootstrap returns matched Paper Orb reconciliation, starter strategy, 3 workerd threads, and 3 starter templates", async () => {
    const { status, body } = await api("/api/bootstrap");
    expect(status).toBe(200);
    expect(body.status.ok).toBe(true);
    expect(body.sector.mode).toBe("paper");
    expect(body.starter?.strategy?.agentix).toBe(2);

    expect(Array.isArray(body.orbs)).toBe(true);
    expect(body.orbs.length).toBeGreaterThanOrEqual(1);
    const orb = body.orbs[0];
    expect(orb.status).toBe("connected");
    expect(orb.statement.cashUsdc).toBeCloseTo(10_000, 1);
    expect(orb.reconciliation?.status).toBe("matched");
    expect(orb.reconciliation?.differences).toEqual([]);
    defaultOrbId = orb.id;

    const threadNames = body.threads.map((t: any) => t.name).sort();
    expect(threadNames).toEqual(["coingecko", "indicators", "paper-net"]);
    expect(body.threads.every((t: any) => t.runtime === "workerd")).toBe(true);
    expect(body.threads.find((t: any) => t.name === "coingecko").tools).toContain("resolve_pool");

    expect(body.templates.length).toBe(3);
  }, 20_000);

  test("POST /api/studio/author resolves BONK via coingecko workerd, compiles agentix:2, and passes composer_check", async () => {
    const { status, body } = await api("/api/studio/author", {
      method: "POST",
      body: JSON.stringify({
        prompt: "Buy BONK when RSI falls below 30 and sell above 70 with 8% stop loss",
        days: 30,
      }),
    });
    expect(status).toBe(200);
    expect(body.strategy.agentix).toBe(2);
    expect(body.check.passed).toBe(true);
    expect(body.check.refusals).toEqual([]);
    expect(body.visualGraph.nodes.length).toBe(3);
    expect(body.visualGraph.edges.length).toBe(2);
    authoredStrategy = body.strategy;
  }, 45_000);

  test("POST /api/studio/patch updates strategy input and preserves composer_check validity", async () => {
    const { status, body } = await api("/api/studio/patch", {
      method: "POST",
      body: JSON.stringify({
        strategy: authoredStrategy,
        inputKey: "rsi_entry",
        value: 35,
      }),
    });
    expect(status).toBe(200);
    expect(body.check.passed).toBe(true);
    expect(body.strategy.inputs.rsi_entry.default).toBe(35);
    authoredStrategy = body.strategy;
  }, 15_000);

  test("Strategy History CRUD (/api/strategies) saves, lists, versions, and deletes cleanly", async () => {
    const createRes = await api("/api/strategies", {
      method: "POST",
      body: JSON.stringify({
        name: "BONK RSI Revision 1",
        strategy: authoredStrategy,
      }),
    });
    expect(createRes.status).toBe(201);
    const id = createRes.body.strategy.id;
    expect(id).toBeGreaterThan(0);

    const listRes = await api("/api/strategies");
    expect(listRes.status).toBe(200);
    expect(listRes.body.strategies.some((s: any) => s.id === id)).toBe(true);

    // Append second revision
    const v2Res = await api("/api/strategies", {
      method: "POST",
      body: JSON.stringify({ id, strategy: authoredStrategy }),
    });
    expect(v2Res.status).toBe(201);

    const detailRes = await api(`/api/strategies/${id}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.versions.length).toBe(2);

    const delRes = await api(`/api/strategies/${id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);
  }, 15_000);

  test("POST /api/studio/backtest runs Studio replay with real bars, equity curve, sweep, and cost stress", async () => {
    const { status, body } = await api("/api/studio/backtest", {
      method: "POST",
      body: JSON.stringify({
        strategy: authoredStrategy,
        days: 7,
        capitalUsdc: 10000,
        feeBps: 30,
        slippageBps: 10,
        sweep: true,
      }),
    });
    expect(status).toBe(200);
    expect(typeof body.hash).toBe("string");
    expect(Array.isArray(body.bars)).toBe(true);
    expect(body.bars.length).toBeGreaterThan(20);
    expect(Array.isArray(body.equityCurve)).toBe(true);
    expect(body.equityCurve.length).toBeGreaterThan(10);
    expect(Array.isArray(body.stress)).toBe(true);
    expect(body.stress.length).toBe(3);
    expect(Array.isArray(body.sweep)).toBe(true);
    expect(body.sweep.length).toBeGreaterThan(0);

    if (Array.isArray(body.fills) && body.fills.length > 0) {
      const explain = await api("/api/studio/explain", {
        method: "POST",
        body: JSON.stringify({
          strategy: authoredStrategy,
          fill: body.fills[0],
          context: { poolName: body.pool?.name },
        }),
      });
      expect(explain.status).toBe(200);
      expect(typeof explain.body.headline).toBe("string");
      expect(typeof explain.body.summary).toBe("string");
    }
  }, 60_000);

  test("Two-step review -> hash-bound approve -> scheduled cm.tick() -> pause -> resume -> undeploy", async () => {
    const stageRes = await api("/api/deployments/deploy", {
      method: "POST",
      body: JSON.stringify({
        strategy: authoredStrategy,
        orbId: defaultOrbId,
        name: "e2e-bonk-rsi",
        review: true,
      }),
    });
    expect(stageRes.status).toBe(201);
    const depId = stageRes.body.deployment.id;
    const valuesHash = stageRes.body.deployment.valuesHash;
    expect(stageRes.body.deployment.status).toBe("awaiting_approval");
    expect(typeof valuesHash).toBe("string");

    // Wrong hash must be refused
    const badApprove = await api(`/api/deployments/${depId}/approve`, {
      method: "POST",
      body: JSON.stringify({ valuesHash: "wrong-hash" }),
    });
    expect(badApprove.status).toBe(409);

    // Exact hash approves, starts Composer worker, and runs scheduled tick immediately
    const approveRes = await api(`/api/deployments/${depId}/approve`, {
      method: "POST",
      body: JSON.stringify({ valuesHash }),
    });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.deployment.status).toBe("live");
    expect(approveRes.body.deployment.runtime).toBe("running");

    // Verify cm.tick() actually created an exploring mission for this deployment
    const journalAfterTick = await api("/api/journal?limit=30");
    expect(journalAfterTick.status).toBe(200);
    expect(journalAfterTick.body.missions.some((m: any) => String(m.deployment_id) === String(depId))).toBe(true);

    const pauseRes = await api(`/api/deployments/${depId}/pause`, { method: "POST" });
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.deployment.status).toBe("paused");

    const resumeRes = await api(`/api/deployments/${depId}/resume`, { method: "POST" });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.deployment.status).toBe("live");

    const undepRes = await api(`/api/deployments/${depId}/undeploy`, {
      method: "POST",
      body: JSON.stringify({ close: false }),
    });
    expect(undepRes.status).toBe(200);
    expect(["stopped", "winding_down"]).toContain(undepRes.body.deployment.status);
  }, 45_000);

  test("Protected manual Door buy arms real venue stop, reconciles books, values spot equity, and sells exact mission", async () => {
    const cmdId = `e2e-buy-${Date.now()}`;
    const buyRes = await api(`/api/orbs/${defaultOrbId}/trade`, {
      method: "POST",
      body: JSON.stringify({
        assets: ["spl:sol", "spl:usdc"],
        side: "buy",
        quoteUsd: 250,
        stopLossPct: 8,
        commandId: cmdId,
      }),
    });
    expect(buyRes.status).toBe(200);
    expect(buyRes.body.action.side).toBe("buy");
    expect(buyRes.body.fill?.price).toBeDefined();
    expect(buyRes.body.action.protection).toContain("Venue stop");
    expect(buyRes.body.orb.statement.cashUsdc).toBeLessThan(10_000);
    // Spot equity includes valued SOL position (should be near $10k, not dropped by $250!)
    expect(buyRes.body.orb.statement.equityUsd).toBeGreaterThan(9_900);
    expect(buyRes.body.orb.statement.stops.length).toBeGreaterThanOrEqual(1);
    expect(buyRes.body.orb.reconciliation?.status).toBe("matched");
    expect(buyRes.body.orb.manualPositions.length).toBeGreaterThanOrEqual(1);
    const missionId = buyRes.body.action.missionId;

    // Retrying with same commandId is idempotent (no duplicate mission)
    const retryRes = await api(`/api/orbs/${defaultOrbId}/trade`, {
      method: "POST",
      body: JSON.stringify({
        assets: ["spl:sol", "spl:usdc"],
        side: "buy",
        quoteUsd: 250,
        stopLossPct: 8,
        commandId: cmdId,
      }),
    });
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.action.missionId).toBe(missionId);

    // Invalid side must return 400
    const badSide = await api(`/api/orbs/${defaultOrbId}/trade`, {
      method: "POST",
      body: JSON.stringify({
        assets: ["spl:sol", "spl:usdc"],
        side: "hold",
      }),
    });
    expect(badSide.status).toBe(400);

    // Close the exact mission via manual sell through the Door
    const sellRes = await api(`/api/orbs/${defaultOrbId}/trade`, {
      method: "POST",
      body: JSON.stringify({
        assets: ["spl:sol", "spl:usdc"],
        side: "sell",
        missionId,
      }),
    });
    expect(sellRes.status).toBe(200);
    expect(sellRes.body.action.side).toBe("sell");
    expect(sellRes.body.action.missionId).toBe(missionId);
    expect(sellRes.body.orb.reconciliation?.status).toBe("matched");

    // Descending journal pagination with ?before=<seq>
    const page1 = await api("/api/journal?limit=3");
    expect(page1.status).toBe(200);
    expect(page1.body.entries.length).toBe(3);
    expect(page1.body.entries[0].seq).toBeGreaterThan(page1.body.entries[1].seq);
    if (page1.body.hasMore && page1.body.nextBefore) {
      const page2 = await api(`/api/journal?limit=3&before=${page1.body.nextBefore}`);
      expect(page2.status).toBe(200);
      expect(page2.body.entries[0].seq).toBeLessThan(page1.body.nextBefore);
    }
  }, 45_000);

  test("POST /api/kills blocks new paper entries and DELETE /api/kills/:id lifts the kill switch", async () => {
    const raiseRes = await api("/api/kills", {
      method: "POST",
      body: JSON.stringify({
        level: "reduce",
        reason: "E2E emergency stop",
        scope: "sector",
      }),
    });
    expect(raiseRes.status).toBe(201);
    const killId = raiseRes.body.kill.id;
    expect(typeof killId).toBe("string");

    // Missing orbId for orb-scoped kill must return 400 (never silently escalate to sector)
    const badOrbKill = await api("/api/kills", {
      method: "POST",
      body: JSON.stringify({
        level: "reduce",
        reason: "Missing orb id",
        scope: "orb",
      }),
    });
    expect(badOrbKill.status).toBe(400);

    // Attempt a new entry while kill switch is active -> Door must refuse (409)
    const blockedRes = await api(`/api/orbs/${defaultOrbId}/trade`, {
      method: "POST",
      body: JSON.stringify({
        assets: ["spl:sol", "spl:usdc"],
        side: "buy",
        quoteUsd: 100,
      }),
    });
    expect(blockedRes.status).toBe(409);

    const liftRes = await api(`/api/kills/${encodeURIComponent(killId)}`, { method: "DELETE" });
    expect(liftRes.status).toBe(200);
    expect(liftRes.body.lifted).toBe(true);
  }, 45_000);
});
