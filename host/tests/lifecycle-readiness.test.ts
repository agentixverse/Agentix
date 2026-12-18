import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { serveHost } from "../src/api/server";
import { createHost, type AgentixHost } from "../src/composition";
import { loadConfig } from "../src/infrastructure/config";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const API_TOKEN = "test-lifecycle-token-1234567890";

describe("Host /api/lifecycle/readiness and /health buildId", () => {
  let tmpDir: string;
  let host: AgentixHost;
  let server: ReturnType<typeof serveHost>;
  let baseUrl: string;
  const prevBuildId = process.env.AGENTIX_BUILD_ID;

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
    process.env.AGENTIX_BUILD_ID = "test-build-m1";
    tmpDir = mkdtempSync(join(tmpdir(), "agentix-readiness-"));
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
    server = serveHost({
      host,
      hostname: "127.0.0.1",
      port: 0,
      appDistDir: config.appDistDir,
      apiToken: API_TOKEN,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  }, 60_000);

  afterAll(async () => {
    if (prevBuildId === undefined) {
      delete process.env.AGENTIX_BUILD_ID;
    } else {
      process.env.AGENTIX_BUILD_ID = prevBuildId;
    }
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

  test("GET /health exposes buildId without requiring auth", async () => {
    const { status, body } = await api("/health", { skipAuth: true });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.state).toBe("open");
    expect(body.buildId).toBe("test-build-m1");
  });

  test("GET /api/lifecycle/readiness requires auth and reports safeToPause=true when idle", async () => {
    const unauth = await api("/api/lifecycle/readiness", { skipAuth: true });
    expect(unauth.status).toBe(401);

    const { status, body } = await api("/api/lifecycle/readiness");
    expect(status).toBe(200);
    expect(body.version).toBe(1);
    expect(body.state).toBe("open");
    expect(body.buildId).toBe("test-build-m1");
    expect(body.safeToPause).toBe(true);
    expect(body.activeDeployments).toBe(0);
    expect(body.openMissions).toBe(0);
    expect(body.unresolvedActions).toBe(0);
    expect(body.activeJobs).toBe(0);
  });

  test("active deployment in Sector B blocks safeToPause even when Sector A is selected", async () => {
    // 1. Get Sector A (default) and starter strategy
    const bootA = await api("/api/bootstrap");
    expect(bootA.status).toBe(200);
    const sectorAId = bootA.body.sector.id;
    const starterStrategy = bootA.body.starter.strategy;

    // 2. Create Sector B and switch to it
    const createdB = await api("/api/sectors", {
      method: "POST",
      body: JSON.stringify({ name: "Sector B" }),
    });
    expect(createdB.status).toBe(201);
    const sectorBId = String(createdB.body.sector.id);

    const selB = await api(`/api/sectors/${sectorBId}/select`, { method: "POST" });
    expect(selB.status).toBe(200);

    const bootB = await api("/api/bootstrap");
    const orbBId = bootB.body.defaultOrbId;

    // 3. Deploy and approve a strategy in Sector B
    const dep = await api("/api/deployments/deploy", {
      method: "POST",
      body: JSON.stringify({
        strategy: starterStrategy,
        orbId: orbBId,
      }),
    });
    expect(dep.status).toBe(201);
    const deploymentId = dep.body.deployment.id;
    const valuesHash = dep.body.deployment.valuesHash;

    const approved = await api(`/api/deployments/${deploymentId}/approve`, {
      method: "POST",
      body: JSON.stringify({ valuesHash }),
    });
    expect(approved.status).toBe(200);

    // 4. Switch back to Sector A
    const selA = await api(`/api/sectors/${sectorAId}/select`, { method: "POST" });
    expect(selA.status).toBe(200);

    // Confirm Sector A bootstrap shows 0 deployments in Sector A
    const bootAAfter = await api("/api/bootstrap");
    expect(bootAAfter.body.deployments.length).toBe(0);

    // 5. Readiness MUST inspect ALL sectors and report safeToPause=false
    const readiness = await api("/api/lifecycle/readiness");
    expect(readiness.status).toBe(200);
    expect(readiness.body.safeToPause).toBe(false);
    expect(readiness.body.activeDeployments).toBeGreaterThanOrEqual(1);
  }, 30_000);
});
