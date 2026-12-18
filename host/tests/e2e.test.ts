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
  let deployedMissionId: number;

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

  test("POST /api/studio/check validates starter strategy and legacy /api/studio/author is retired (404)", async () => {
    const legacy = await api("/api/studio/author", {
      method: "POST",
      body: JSON.stringify({ prompt: "Buy BONK when RSI falls below 30" }),
    });
    expect(legacy.status).toBe(404);

    const boot = await api("/api/bootstrap");
    expect(boot.status).toBe(200);
    const starter = boot.body.starter.strategy;
    const { status, body } = await api("/api/studio/check", {
      method: "POST",
      body: JSON.stringify({ strategy: starter }),
    });
    expect(status).toBe(200);
    expect(starter.agentix).toBe(2);
    expect(body.check.passed).toBe(true);
    expect(body.check.refusals).toEqual([]);
    expect(body.visualGraph.nodes.length).toBe(3);
    expect(body.visualGraph.edges.length).toBe(2);
    authoredStrategy = starter;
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
      // With no language model configured, /api/studio/explain MUST return explicit 503 error (zero silent fallback)
      expect(explain.status).toBe(503);
      expect(typeof explain.body.error).toBe("string");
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

    deployedMissionId = journalAfterTick.body.missions.find((m: any) => String(m.deployment_id) === String(depId)).id;
    const detail = await api(`/api/missions/${deployedMissionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.state).toBe("exploring");
    expect(detail.body.waitingOn?.title).toBeTruthy();
    expect(detail.body.entries.some((e: any) => e.isDirections)).toBe(true);
    const board = await api("/api/missions/results");
    expect(board.body.missions.some((m: any) => m.id === String(deployedMissionId))).toBe(true);
    const chat = await api(`/api/missions/${deployedMissionId}/chat`, { method: "POST", body: JSON.stringify({ text: "What is it waiting for?" }) });
    expect(chat.status).toBe(200);
    expect(chat.body.entry.by_kind).toBe("user");
    expect(chat.body.assistant).toBe(false);
    expect(chat.body.runFailure?.reason).toBe("no_model");
    const again = await api(`/api/missions/${deployedMissionId}`);
    expect(again.body.entries.some((e: any) => e.seq === chat.body.entry.seq)).toBe(true);
    expect(again.body.state).toBe("exploring");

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

    const position = await api(`/api/missions/${missionId}`);
    expect(position.status).toBe(200);
    expect(position.body.state).toBe("live");
    expect(position.body.hasFills).toBe(true);
    expect(position.body.qty).toBeGreaterThan(0);
    expect(position.body.stopPrice).toBeGreaterThan(0);
    expect(position.body.unrealizedUsd).toBeCloseTo(buyRes.body.orb.statement.equityUsd - 10_000, 2);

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

    const closed = await api(`/api/missions/${missionId}`);
    expect(closed.body.state).toBe("closed");
    expect(closed.body.realizedUsd).toBeCloseTo(sellRes.body.orb.statement.equityUsd - 10_000, 2);
    expect(closed.body.feesUsd).toBeGreaterThan(0);
    expect(closed.body.closedAt).toBeGreaterThanOrEqual(closed.body.createdAt);
    const question = await api(`/api/missions/${missionId}/chat`, { method: "POST", body: JSON.stringify({ text: "What was my P&L?" }) });
    expect(question.status).toBe(200);
    expect(question.body.assistant).toBe(false);
    expect(question.body.runFailure?.reason).toBe("no_model");
    const after = await api(`/api/missions/${missionId}`);
    expect(after.body.state).toBe("closed");
    expect(after.body.closedAt).toEqual(closed.body.closedAt);
    expect(after.body.realizedUsd).toBeCloseTo(closed.body.realizedUsd, 2);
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

  test("Multi-orb lifecycle: fresh paper-net & coingecko orbs connect, reconcile, serve panels, save limits, and preserve defaultOrbId", async () => {
    // 1. Create a fresh paper-net orb -> connects, reconciles, does NOT hijack defaultOrbId
    const paperRes = await api("/api/orbs", {
      method: "POST",
      body: JSON.stringify({
        name: "Offline Paper Desk",
        thread: "paper-net",
        startingUsdc: 5_000,
        fresh: true,
      }),
    });
    expect(paperRes.status).toBe(201);
    expect(paperRes.body.orb.name).toBe("Offline Paper Desk");
    expect(paperRes.body.orb.thread).toBe("paper-net");
    expect(paperRes.body.orb.status).toBe("connected");
    expect(paperRes.body.orb.statement?.equityUsd).toBe(5_000);
    expect(paperRes.body.orb.reconciliation?.status).toBe("matched");

    const bootAfterPaper = await api("/api/bootstrap");
    expect(bootAfterPaper.status).toBe(200);
    expect(bootAfterPaper.body.defaultOrbId).toBe(defaultOrbId);
    expect(bootAfterPaper.body.orbs.some((o: { id: string }) => o.id === paperRes.body.orb.id)).toBe(true);

    // 2. Both thread orb panels render with theme CSS variables (no hardcoded dark canvas)
    const cgPanel = await api("/api/threads/coingecko/ui/orb");
    expect(cgPanel.status).toBe(200);
    expect(cgPanel.body.srcdoc).toContain("--agx-foreground");

    const pnPanel = await api("/api/threads/paper-net/ui/orb");
    expect(pnPanel.status).toBe(200);
    expect(pnPanel.body.srcdoc).toContain("--agx-foreground");
    expect(pnPanel.body.srcdoc).not.toContain("#20242f");

    // 3. Create a second coingecko orb, update its limits, reconcile it, and deploy specifically to it
    const cg2Res = await api("/api/orbs", {
      method: "POST",
      body: JSON.stringify({
        name: "SOL Swing Orb",
        thread: "coingecko",
        startingUsdc: 2_500,
        fresh: true,
      }),
    });
    expect(cg2Res.status).toBe(201);
    const cg2Id = cg2Res.body.orb.id as string;
    expect(cg2Res.body.orb.status).toBe("connected");
    expect(cg2Res.body.orb.statement?.equityUsd).toBe(2_500);
    expect(cg2Res.body.orb.reconciliation?.status).toBe("matched");

    const policyRes = await api(`/api/orbs/${encodeURIComponent(cg2Id)}/policy`, {
      method: "PUT",
      body: JSON.stringify({
        max_per_trade: { asset: "fiat:usd", amount: "50000000000" },
        max_trades_per_day: 8,
      }),
    });
    expect(policyRes.status).toBe(200);
    expect(policyRes.body.orb.policy.max_trades_per_day).toBe(8);

    const recRes = await api(`/api/orbs/${encodeURIComponent(cg2Id)}/reconcile`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(recRes.status).toBe(200);
    expect(recRes.body.orb.reconciliation?.status).toBe("matched");

    const missionsRes = await api(`/api/orbs/${encodeURIComponent(cg2Id)}/missions`);
    expect(missionsRes.status).toBe(200);
    expect(Array.isArray(missionsRes.body.missions)).toBe(true);

    // Explicit orbId deployment binds to cg2Id rather than defaultOrbId
    const depRes = await api("/api/deployments/deploy", {
      method: "POST",
      body: JSON.stringify({
        strategy: authoredStrategy,
        orbId: cg2Id,
        name: "Orb2 Explicit Deploy",
        review: true,
      }),
    });
    expect(depRes.status).toBe(201);
    expect(depRes.body.deployment.orbId).toBe(cg2Id);

    const approve2 = await api(`/api/deployments/${depRes.body.deployment.id}/approve`, {
      method: "POST",
      body: JSON.stringify({ valuesHash: depRes.body.deployment.valuesHash }),
    });
    expect(approve2.status).toBe(200);
    expect(approve2.body.deployment.orbId).toBe(cg2Id);

    const undeployRes = await api(`/api/deployments/${depRes.body.deployment.id}/undeploy`, {
      method: "POST",
      body: JSON.stringify({ close: false }),
    });
    expect(undeployRes.status).toBe(200);
  }, 45_000);

  test("Multi-sector isolation: new sector gets its own orb, limits, kills, deployments, journal, replays, and rejects cross-sector orb access", async () => {
    const createSec = await api("/api/sectors", {
      method: "POST",
      body: JSON.stringify({ name: "Momentum" }),
    });
    expect(createSec.status).toBe(201);
    const sec2Id = createSec.body.sector.id as string;

    const selectSec2 = await api(`/api/sectors/${encodeURIComponent(sec2Id)}/select`, { method: "POST" });
    expect(selectSec2.status).toBe(200);
    expect(selectSec2.body.sector.id).toBe(sec2Id);
    expect(selectSec2.body.sector.name).toBe("Momentum");
    expect((await api(`/api/missions/${deployedMissionId}`)).status).toBe(404);
    expect((await api(`/api/missions/${deployedMissionId}/chat`, {method: "POST", body: JSON.stringify({text: "How did it end?"})})).status).toBe(404);
    expect((await api("/api/missions/results")).body.missions).toEqual([]);
    // Legacy /api/assistant/ask is retired (404); durable sector conversation is scoped to Sector 2
    expect((await api("/api/assistant/ask", { method: "POST", body: JSON.stringify({ prompt: "Where am I?" }) })).status).toBe(404);
    const sec2Conv = await api("/api/agent/conversations/sector/workspace");
    expect(sec2Conv.status).toBe(200);
    expect(sec2Conv.body.conversation.scope.sectorId).toBe(Number(sec2Id));
    expect(selectSec2.body.orbs.length).toBe(1);
    expect(selectSec2.body.orbs[0].name).toBe("Momentum Paper Orb");
    expect(selectSec2.body.orbs[0].reconciliation?.status).toBe("matched");
    expect(selectSec2.body.deployments.length).toBe(0);
    expect(selectSec2.body.kills.length).toBe(0);

    // Cross-sector orb access to Sector 1's default orb must fail with 404
    const crossRec = await api(`/api/orbs/${defaultOrbId}/reconcile`, { method: "POST", body: "{}" });
    expect(crossRec.status).toBe(404);
    const crossMissions = await api(`/api/orbs/${defaultOrbId}/missions`);
    expect(crossMissions.status).toBe(404);
    const crossTrade = await api(`/api/orbs/${defaultOrbId}/trade`, {
      method: "POST",
      body: JSON.stringify({ assets: ["spl:sol", "spl:usdc"], side: "buy", quoteUsd: 100 }),
    });
    expect(crossTrade.status).toBe(404);

    // Saved replay from Sector 1 must not bleed into Sector 2
    const sec2Replay = await api("/api/studio/replay/saved", {
      method: "POST",
      body: JSON.stringify({ strategy: authoredStrategy, days: 7, capitalUsdc: 10_000, feeBps: 30, slippageBps: 10 }),
    });
    expect(sec2Replay.status).toBe(200);
    expect(sec2Replay.body.report).toBeNull();

    // Set sector limits + raise kill switch in Sector 2
    const sec2Lim = await api("/api/sector/policy", {
      method: "PUT",
      body: JSON.stringify({ max_trades_per_day: 5 }),
    });
    expect(sec2Lim.status).toBe(200);
    const sec2Kill = await api("/api/kills", {
      method: "POST",
      body: JSON.stringify({ level: "reduce", reason: "Momentum halt", scope: "sector" }),
    });
    expect(sec2Kill.status).toBe(201);

    // Switch back to Sector 1 -> Sector 1 must be completely untouched
    const selectSec1 = await api("/api/sectors/1/select", { method: "POST" });
    expect(selectSec1.status).toBe(200);
    expect(selectSec1.body.sector.id).toBe("1");
    expect(selectSec1.body.kills.length).toBe(0);
    expect(selectSec1.body.sector.policy).toEqual({});
    expect(selectSec1.body.orbs.some((o: { name: string }) => o.name === "Momentum Paper Orb")).toBe(false);
    const sec1Journal = await api("/api/journal?limit=10");
    expect(sec1Journal.status).toBe(200);
    expect(JSON.stringify(sec1Journal.body.entries)).not.toContain("Momentum halt");
  }, 45_000);
});
