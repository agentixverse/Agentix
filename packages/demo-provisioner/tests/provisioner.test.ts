import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildHostEnv,
  encodeLocalRuntimeState,
  parseLocalRuntimeState,
} from "../src/adapters/bun/host-helpers";
import { PortAllocator } from "../src/adapters/bun/port-allocator";
import { LocalWorkspaceRuntime } from "../src/adapters/bun/runtime-local";
import { SystemdWorkspaceRuntime } from "../src/adapters/bun/runtime-systemd";
import { createProvisionerServer, type ProvisionerServer } from "../src/adapters/bun/server";
import { SqliteWorkspaceStore } from "../src/adapters/bun/store-sqlite";
import {
  base64ToBytes,
  bytesToBase64,
  canonicalizePublicKeyJwk,
  type EcP256PublicJwk,
  verifyEcdsaP256,
} from "../src/core/crypto";
import { HttpError, WorkspaceManager } from "../src/core/manager";
import type { RuntimeHandle, WorkspaceRuntime } from "../src/core/ports";

interface TestProfile {
  privateKey: CryptoKey;
  publicKeyJwk: EcP256PublicJwk;
}

async function createProfile(): Promise<TestProfile> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const raw = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicKeyJwk: {
      kty: "EC",
      crv: "P-256",
      x: raw.x!,
      y: raw.y!,
    },
  };
}

async function signNonceB64(profile: TestProfile, nonceB64: string): Promise<string> {
  const nonce = base64ToBytes(nonceB64);
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    profile.privateKey,
    new Uint8Array(nonce),
  );
  return bytesToBase64(new Uint8Array(sig));
}

function extractCookiePair(setCookie: string | null): string {
  if (!setCookie) throw new Error("Missing Set-Cookie header");
  return setCookie.split(";")[0]!.trim();
}

describe("demo-provisioner unit tests", () => {
  test("JWK canonicalization and WebCrypto ECDSA P-256 sign/verify", async () => {
    const profile = await createProfile();
    const { jwk, canonical } = canonicalizePublicKeyJwk({
      y: profile.publicKeyJwk.y,
      x: profile.publicKeyJwk.x,
      crv: "P-256",
      kty: "EC",
      ext: true,
    });
    expect(jwk).toEqual(profile.publicKeyJwk);
    expect(canonical).toBe(
      JSON.stringify({
        crv: "P-256",
        kty: "EC",
        x: profile.publicKeyJwk.x,
        y: profile.publicKeyJwk.y,
      }),
    );

    const msg = new TextEncoder().encode("agentix-demo-challenge");
    const sigBuf = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      profile.privateKey,
      msg,
    );
    expect(await verifyEcdsaP256(jwk, msg, new Uint8Array(sigBuf))).toBe(true);
    expect(await verifyEcdsaP256(jwk, new Uint8Array([1, 2, 3]), new Uint8Array(sigBuf))).toBe(false);
  });

  test("buildHostEnv forwards operator & AGENTIX_THREAD_* vars and strips PROVISIONER_*", () => {
    const env = buildHostEnv(
      {
        PATH: "/usr/bin",
        AGENTIX_MODEL: "gpt-5",
        AGENTIX_DEMO_MAX_TRADES: "5",
        AGENTIX_THREAD_UNISWAP_COINMARKETCAP_API_KEY: "cmc-key",
        PROVISIONER_SECRET: "must-not-leak",
        UNRELATED_SECRET: "must-not-leak",
      },
      { AGENTIX_PORT: "18000" },
    );
    expect(env.PATH).toBe("/usr/bin");
    expect(env.AGENTIX_MODEL).toBe("gpt-5");
    expect(env.AGENTIX_DEMO_MAX_TRADES).toBe("5");
    expect(env.AGENTIX_THREAD_UNISWAP_COINMARKETCAP_API_KEY).toBe("cmc-key");
    expect(env.AGENTIX_PORT).toBe("18000");
    expect(env.PROVISIONER_SECRET).toBeUndefined();
    expect(env.UNRELATED_SECRET).toBeUndefined();
  });

  test("register validation, concurrent idempotency, capacity 503, and challenge replay rejection", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    let createCount = 0;
    let resumeCount = 0;
    const fakeRuntime: WorkspaceRuntime = {
      async create(workspaceId: string): Promise<RuntimeHandle> {
        createCount++;
        await Bun.sleep(20);
        const port = 28000 + createCount;
        const runtimeState = encodeLocalRuntimeState({
          port,
          dataDir: `/tmp/fake-ws-${workspaceId}`,
          masterKeyPath: `/tmp/fake-key-${workspaceId}`,
        });
        const hostToken = `tok-${workspaceId}`;
        return {
          runtimeState,
          hostToken,
          upstream: { baseUrl: `http://127.0.0.1:${port}`, hostToken },
        };
      },
      async resume(workspaceId: string, runtimeState: string): Promise<RuntimeHandle> {
        resumeCount++;
        const parsed = parseLocalRuntimeState(runtimeState)!;
        const hostToken = `tok-${workspaceId}`;
        return {
          runtimeState,
          hostToken,
          upstream: { baseUrl: `http://127.0.0.1:${parsed.port}`, hostToken },
        };
      },
      resolveUpstream(runtimeState: string, hostToken: string) {
        const parsed = parseLocalRuntimeState(runtimeState);
        if (!parsed) return null;
        return { baseUrl: `http://127.0.0.1:${parsed.port}`, hostToken };
      },
      async destroy() {},
    };

    const manager = new WorkspaceManager({
      store,
      runtime: fakeRuntime,
      maxWorkspaces: 1,
    });

    const p1 = await createProfile();
    const p2 = await createProfile();

    await expect(
      manager.register({ email: "a@example.com", publicKeyJwk: p1.publicKeyJwk, alphaConsent: false }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      manager.register({ email: "not-an-email", publicKeyJwk: p1.publicKeyJwk, alphaConsent: true }),
    ).rejects.toMatchObject({ status: 400 });

    // Concurrent double-register with same key -> single-flight, 1 create, same workspaceId
    const [r1, r2] = await Promise.all([
      manager.register({ email: "a@example.com", publicKeyJwk: p1.publicKeyJwk, alphaConsent: true }),
      manager.register({ email: "a@example.com", publicKeyJwk: p1.publicKeyJwk, alphaConsent: true }),
    ]);
    expect(r1.workspaceId).toBe(r2.workspaceId);
    expect(createCount).toBe(1);

    // Repeat register -> idempotent resume (ensureRunning called), same workspaceId
    const r3 = await manager.register({
      email: "a@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });
    expect(r3.workspaceId).toBe(r1.workspaceId);
    expect(r3.resumed).toBe(true);
    expect(createCount).toBe(1);
    expect(resumeCount).toBe(1);

    // Capacity cap (maxWorkspaces=1) -> 503
    try {
      await manager.register({
        email: "b@example.com",
        publicKeyJwk: p2.publicKeyJwk,
        alphaConsent: true,
      });
      expect.unreachable("Expected 503 capacity error");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(503);
      expect((err as HttpError).message).toBe("demo at capacity");
    }

    // Challenge sign + single-use replay rejection
    const ch = await manager.createChallenge({ publicKeyJwk: p1.publicKeyJwk });
    const sigB64 = await signNonceB64(p1, ch.nonceB64);
    const sess = await manager.createSession({ challengeId: ch.challengeId, signatureB64: sigB64 });
    expect(sess.workspaceId).toBe(r1.workspaceId);

    await expect(
      manager.createSession({ challengeId: ch.challengeId, signatureB64: sigB64 }),
    ).rejects.toMatchObject({ status: 401 });

    store.close();
  });
});

describe("demo-provisioner real E2E (multi-profile isolation, SSE, 3-day expiry)", () => {
  const rootDir = mkdtempSync(join(tmpdir(), "agx-prov-e2e-"));
  const store = new SqliteWorkspaceStore(join(rootDir, "provisioner.db"));
  const ports = new PortAllocator({ store, portStart: 18500, portEnd: 18550 });
  const runtime = new LocalWorkspaceRuntime({
    ports,
    workspacesDir: join(rootDir, "workspaces"),
    keysDir: join(rootDir, "keys"),
    startupTimeoutMs: 30_000,
  });

  let prov: ProvisionerServer;
  let baseUrl: string;

  afterAll(async () => {
    if (prov) {
      await prov.stop();
    }
    expect(runtime.activeProcessCount()).toBe(0);
    rmSync(rootDir, { recursive: true, force: true });
  });

  test(
    "isolates two real host-old workspaces, proxies live SSE, and cleanly reaps expired workspace A while keeping B alive",
    async () => {
      prov = createProvisionerServer({
        port: 0,
        hostname: "127.0.0.1",
        store,
        runtime,
        maxWorkspaces: 4,
        reaperIntervalMs: 0,
      });
      baseUrl = `http://127.0.0.1:${prov.server.port}`;

      const landingRes = await fetch(`${baseUrl}/`, {
        headers: { Accept: "text/html" },
      });
      expect(landingRes.status).toBe(200);
      expect(await landingRes.text()).toContain("Agentix Alpha Demo");

      const unauthApi = await fetch(`${baseUrl}/sectors`, {
        headers: { Accept: "application/json" },
      });
      expect(unauthApi.status).toBe(401);

      const onboard = async (email: string, profile: TestProfile) => {
        const regRes = await fetch(`${baseUrl}/provision/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            publicKeyJwk: profile.publicKeyJwk,
            alphaConsent: true,
          }),
        });
        expect([200, 201]).toContain(regRes.status);
        const reg = (await regRes.json()) as { workspaceId: string; resumed: boolean };

        const chRes = await fetch(`${baseUrl}/provision/challenge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicKeyJwk: profile.publicKeyJwk }),
        });
        expect(chRes.status).toBe(200);
        const ch = (await chRes.json()) as { challengeId: string; nonceB64: string };

        const sigB64 = await signNonceB64(profile, ch.nonceB64);
        const sessRes = await fetch(`${baseUrl}/provision/session`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ challengeId: ch.challengeId, signatureB64: sigB64 }),
        });
        expect(sessRes.status).toBe(200);
        const cookie = extractCookiePair(sessRes.headers.get("set-cookie"));
        return { workspaceId: reg.workspaceId, cookie };
      };

      // 1. Profile A registers + signs challenge -> /__demo/session 200 -> creates Paper sector -> opens live SSE
      const profileA = await createProfile();
      const sessionA = await onboard("alice@example.com", profileA);
      expect(runtime.activeProcessCount()).toBe(1);

      const demoSessA = await fetch(`${baseUrl}/__demo/session`, {
        headers: { Cookie: sessionA.cookie, Accept: "application/json" },
      });
      expect(demoSessA.status).toBe(200);
      const demoSessBodyA = (await demoSessA.json()) as { state: string; workspaceId: string };
      expect(demoSessBodyA.state).toBe("active");
      expect(demoSessBodyA.workspaceId).toBe(sessionA.workspaceId);

      const createSectorA = await fetch(`${baseUrl}/sectors`, {
        method: "POST",
        headers: {
          Cookie: sessionA.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command_id: "cmd-alice-1",
          name: "Alice Paper",
          mode: "paper",
        }),
      });
      if (createSectorA.status !== 201) {
        throw new Error(`POST /sectors failed (${createSectorA.status}): ${await createSectorA.text()}`);
      }
      const sectorA = (await createSectorA.json()) as { id: number };
      expect(typeof sectorA.id).toBe("number");

      // Open real SSE stream on Profile A's sector and verify immediate `: connected` frame
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/sectors/${sectorA.id}/stream`, {
        headers: {
          Cookie: sessionA.cookie,
          Accept: "text/event-stream",
        },
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      const reader = sseRes.body!.getReader();
      const firstChunk = await reader.read();
      const firstText = new TextDecoder().decode(firstChunk.value);
      expect(firstText).toContain(": connected");
      sseAbort.abort();

      // 2. Profile B registers + signs challenge -> GET /sectors is EMPTY (strict isolation!)
      const profileB = await createProfile();
      const sessionB = await onboard("bob@example.com", profileB);
      expect(sessionB.workspaceId).not.toBe(sessionA.workspaceId);
      expect(runtime.activeProcessCount()).toBe(2);

      const sectorsBRes = await fetch(`${baseUrl}/sectors`, {
        headers: { Cookie: sessionB.cookie, Accept: "application/json" },
      });
      expect(sectorsBRes.status).toBe(200);
      expect(await sectorsBRes.json()).toEqual([]);

      const sectorsARes = await fetch(`${baseUrl}/sectors`, {
        headers: { Cookie: sessionA.cookie, Accept: "application/json" },
      });
      expect(sectorsARes.status).toBe(200);
      const sectorsA = (await sectorsARes.json()) as Array<{ id: number }>;
      expect(sectorsA.some((s) => s.id === sectorA.id)).toBe(true);

      // 3. Repeat register with Profile A's key returns the SAME workspace ID (no 3rd host!)
      const repeatRegRes = await fetch(`${baseUrl}/provision/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          publicKeyJwk: profileA.publicKeyJwk,
          alphaConsent: true,
        }),
      });
      expect(repeatRegRes.status).toBe(200);
      const repeatReg = (await repeatRegRes.json()) as { workspaceId: string; resumed: boolean };
      expect(repeatReg.workspaceId).toBe(sessionA.workspaceId);
      expect(repeatReg.resumed).toBe(true);
      expect(runtime.activeProcessCount()).toBe(2);

      // 4. Expire Profile A -> reaped cleanly while Profile B stays alive
      const wsABefore = (await prov.store.getWorkspaceById(sessionA.workspaceId))!;
      const rsA = parseLocalRuntimeState(wsABefore.runtimeState)!;
      expect(existsSync(rsA.dataDir)).toBe(true);
      expect(existsSync(rsA.masterKeyPath)).toBe(true);

      prov.store.db
        .query(`UPDATE workspaces SET expires_at = $past WHERE id = $id`)
        .run({ $past: Date.now() - 1000, $id: sessionA.workspaceId });

      const reaped = await prov.reapNow();
      expect(reaped).toBe(1);
      expect(runtime.activeProcessCount()).toBe(1);
      expect(existsSync(rsA.dataDir)).toBe(false);
      expect(existsSync(rsA.masterKeyPath)).toBe(false);
      expect(await prov.store.getWorkspaceById(sessionA.workspaceId)).toBeNull();

      const expiredHtml = await fetch(`${baseUrl}/`, {
        headers: { Cookie: sessionA.cookie, Accept: "text/html" },
      });
      expect(expiredHtml.status).toBe(200);
      expect(await expiredHtml.text()).toContain("Agentix Alpha Demo");

      const expiredApi = await fetch(`${baseUrl}/sectors`, {
        headers: { Cookie: sessionA.cookie, Accept: "application/json" },
      });
      expect(expiredApi.status).toBe(401);

      const stillAliveB = await fetch(`${baseUrl}/sectors`, {
        headers: { Cookie: sessionB.cookie, Accept: "application/json" },
      });
      expect(stillAliveB.status).toBe(200);
      expect(await stillAliveB.json()).toEqual([]);
    },
    60_000,
  );
});

describe("fixed-port allocation & SystemdWorkspaceRuntime unit tests", () => {
  test("allocates distinct fixed ports within range and reuses freed port after reap", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    const ports = new PortAllocator({ store, portStart: 28100, portEnd: 28105 });
    const fakeRuntime: WorkspaceRuntime = {
      async create(workspaceId: string): Promise<RuntimeHandle> {
        const port = await ports.allocate();
        try {
          const runtimeState = encodeLocalRuntimeState({
            port,
            dataDir: `/tmp/nonexistent-ws-${workspaceId}`,
            masterKeyPath: `/tmp/nonexistent-key-${workspaceId}`,
          });
          const hostToken = `tok-${workspaceId}`;
          return {
            runtimeState,
            hostToken,
            upstream: { baseUrl: `http://127.0.0.1:${port}`, hostToken },
          };
        } finally {
          ports.release(port);
        }
      },
      async resume(workspaceId: string, runtimeState: string): Promise<RuntimeHandle> {
        const parsed = parseLocalRuntimeState(runtimeState)!;
        const hostToken = `tok-${workspaceId}`;
        return {
          runtimeState,
          hostToken,
          upstream: { baseUrl: `http://127.0.0.1:${parsed.port}`, hostToken },
        };
      },
      resolveUpstream(runtimeState: string, hostToken: string) {
        const parsed = parseLocalRuntimeState(runtimeState);
        if (!parsed) return null;
        return { baseUrl: `http://127.0.0.1:${parsed.port}`, hostToken };
      },
      async destroy() {},
    };

    const manager = new WorkspaceManager({
      store,
      runtime: fakeRuntime,
      maxWorkspaces: 4,
    });

    const p1 = await createProfile();
    const p2 = await createProfile();
    const p3 = await createProfile();

    const r1 = await manager.register({
      email: "p1@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });
    const r2 = await manager.register({
      email: "p2@example.com",
      publicKeyJwk: p2.publicKeyJwk,
      alphaConsent: true,
    });

    const ws1 = (await store.getWorkspaceById(r1.workspaceId))!;
    const ws2 = (await store.getWorkspaceById(r2.workspaceId))!;
    const port1 = parseLocalRuntimeState(ws1.runtimeState)!.port;
    const port2 = parseLocalRuntimeState(ws2.runtimeState)!.port;
    expect(port1).toBeGreaterThanOrEqual(28100);
    expect(port1).toBeLessThanOrEqual(28105);
    expect(port2).toBeGreaterThanOrEqual(28100);
    expect(port2).toBeLessThanOrEqual(28105);
    expect(port1).not.toBe(port2);

    store.db
      .query(`UPDATE workspaces SET expires_at = $past WHERE id = $id`)
      .run({ $past: Date.now() - 1000, $id: ws1.id });
    expect(await manager.reapExpired()).toBe(1);

    const r3 = await manager.register({
      email: "p3@example.com",
      publicKeyJwk: p3.publicKeyJwk,
      alphaConsent: true,
    });
    const ws3 = (await store.getWorkspaceById(r3.workspaceId))!;
    expect(parseLocalRuntimeState(ws3.runtimeState)!.port).toBe(port1);

    store.close();
  });

  test("SystemdWorkspaceRuntime writes per-workspace AGENTIX_PORT env, preserves master key, and cleans up", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "agx-systemd-unit-"));
    const store = new SqliteWorkspaceStore(":memory:");
    try {
      const workspacesDir = join(tmp, "workspaces");
      const keysDir = join(tmp, "keys");
      const envDir = join(tmp, "env");
      const wsId = "abcdef0123456789";

      mkdirSync(join(workspacesDir, wsId), { recursive: true });
      writeFileSync(join(workspacesDir, wsId, "api.token"), "tok-systemd-123\n");

      let unitActive = false;
      const commands: string[][] = [];
      const ports = new PortAllocator({ store, portStart: 18421, portEnd: 18425 });

      const runtime = new SystemdWorkspaceRuntime({
        ports,
        workspacesDir,
        keysDir,
        envDir,
        startupTimeoutMs: 5_000,
        runCommand: async (cmd) => {
          commands.push(cmd);
          if (cmd[1] === "is-active") {
            return { exitCode: unitActive ? 0 : 3, stderr: "" };
          }
          if (cmd[1] === "start") {
            unitActive = true;
            return { exitCode: 0, stderr: "" };
          }
          if (cmd[1] === "stop") {
            unitActive = false;
            return { exitCode: 0, stderr: "" };
          }
          return { exitCode: 0, stderr: "" };
        },
        probeReady: async () => unitActive,
      });

      const first = await runtime.create(wsId);
      const rsFirst = parseLocalRuntimeState(first.runtimeState)!;
      expect(rsFirst.port).toBe(18421);
      expect(first.hostToken).toBe("tok-systemd-123");

      const envPath = join(envDir, `${wsId}.env`);
      expect(readFileSync(envPath, "utf8")).toBe("AGENTIX_PORT=18421\n");

      const firstKey = readFileSync(rsFirst.masterKeyPath, "utf8").trim();
      expect(firstKey.length).toBe(64);

      // Simulate restart: unit becomes inactive, resume -> master key MUST NOT change.
      unitActive = false;
      const second = await runtime.resume(wsId, first.runtimeState);
      const rsSecond = parseLocalRuntimeState(second.runtimeState)!;
      expect(rsSecond.port).toBe(18421);
      expect(readFileSync(rsSecond.masterKeyPath, "utf8").trim()).toBe(firstKey);

      // destroy removes per-workspace .env file, dataDir, and master key.
      await runtime.destroy(wsId, first.runtimeState);
      expect(existsSync(envPath)).toBe(false);
      expect(commands.some((c) => c[1] === "start")).toBe(true);
    } finally {
      store.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("demo-provisioner real E2E (crash & reboot recovery)", () => {
  const rootDir = mkdtempSync(join(tmpdir(), "agx-prov-recover-"));
  const dbPath = join(rootDir, "provisioner.db");
  const workspacesDir = join(rootDir, "workspaces");
  const keysDir = join(rootDir, "keys");

  let activeProv: ProvisionerServer | null = null;
  let activeRuntime: LocalWorkspaceRuntime | null = null;

  afterAll(async () => {
    if (activeProv) {
      await activeProv.stop();
      activeProv = null;
    }
    if (activeRuntime) {
      expect(activeRuntime.activeProcessCount()).toBe(0);
    }
    rmSync(rootDir, { recursive: true, force: true });
  });

  test(
    "recovers from SIGKILL crash on same fixed port + master key, and recovers active workspaces across provisioner restart",
    async () => {
      const store1 = new SqliteWorkspaceStore(dbPath);
      const ports1 = new PortAllocator({ store: store1, portStart: 18600, portEnd: 18650 });
      const runtime1 = new LocalWorkspaceRuntime({
        ports: ports1,
        workspacesDir,
        keysDir,
        startupTimeoutMs: 30_000,
      });
      activeRuntime = runtime1;
      const prov1 = createProvisionerServer({
        port: 0,
        hostname: "127.0.0.1",
        store: store1,
        runtime: runtime1,
        maxWorkspaces: 4,
        reaperIntervalMs: 0,
      });
      activeProv = prov1;
      const baseUrl1 = `http://127.0.0.1:${prov1.server.port}`;

      const profileA = await createProfile();
      const regRes = await fetch(`${baseUrl1}/provision/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice-recover@example.com",
          publicKeyJwk: profileA.publicKeyJwk,
          alphaConsent: true,
        }),
      });
      expect(regRes.status).toBe(201);
      const reg = (await regRes.json()) as { workspaceId: string };

      const chRes = await fetch(`${baseUrl1}/provision/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicKeyJwk: profileA.publicKeyJwk }),
      });
      const ch = (await chRes.json()) as { challengeId: string; nonceB64: string };
      const sigB64 = await signNonceB64(profileA, ch.nonceB64);
      const sessRes = await fetch(`${baseUrl1}/provision/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeId: ch.challengeId, signatureB64: sigB64 }),
      });
      expect(sessRes.status).toBe(200);
      const cookieA = extractCookiePair(sessRes.headers.get("set-cookie"));

      const createRes = await fetch(`${baseUrl1}/sectors`, {
        method: "POST",
        headers: { Cookie: cookieA, "Content-Type": "application/json" },
        body: JSON.stringify({
          command_id: "cmd-recover-1",
          name: "Survives Crash",
          mode: "paper",
        }),
      });
      expect(createRes.status).toBe(201);
      const sector = (await createRes.json()) as { id: number };

      const wsBefore = (await prov1.store.getWorkspaceById(reg.workspaceId))!;
      const rsBefore = parseLocalRuntimeState(wsBefore.runtimeState)!;
      expect(rsBefore.port).toBeGreaterThanOrEqual(18600);
      expect(rsBefore.port).toBeLessThanOrEqual(18650);
      const masterKeyBefore = readFileSync(rsBefore.masterKeyPath, "utf8").trim();

      // 1. SIGKILL the workspace's host-old child process directly
      const pidBefore = runtime1.getPid(reg.workspaceId);
      expect(pidBefore).not.toBeNull();
      process.kill(pidBefore!, "SIGKILL");
      for (let i = 0; i < 30 && runtime1.getPid(reg.workspaceId) !== null; i++) {
        await Bun.sleep(50);
      }
      expect(runtime1.getPid(reg.workspaceId)).toBeNull();

      // Next authenticated request automatically restarts workspace on the EXACT same fixed port
      const afterCrashRes = await fetch(`${baseUrl1}/sectors`, {
        headers: { Cookie: cookieA, Accept: "application/json" },
      });
      expect(afterCrashRes.status).toBe(200);
      const sectorsAfterCrash = (await afterCrashRes.json()) as Array<{ id: number }>;
      expect(sectorsAfterCrash.some((s) => s.id === sector.id)).toBe(true);

      const wsAfterCrash = (await prov1.store.getWorkspaceById(reg.workspaceId))!;
      const rsAfterCrash = parseLocalRuntimeState(wsAfterCrash.runtimeState)!;
      expect(rsAfterCrash.port).toBe(rsBefore.port);
      expect(readFileSync(rsAfterCrash.masterKeyPath, "utf8").trim()).toBe(masterKeyBefore);
      expect(runtime1.getPid(reg.workspaceId)).not.toBe(pidBefore);

      // 2. Provisioner restart / server reboot recovery
      const expiredDataDir = join(workspacesDir, "deadbeef00000001");
      const expiredKeyPath = join(keysDir, "deadbeef00000001");
      mkdirSync(expiredDataDir, { recursive: true });
      writeFileSync(expiredKeyPath, "0".repeat(64));
      await prov1.store.insertWorkspace({
        id: "deadbeef00000001",
        email: "expired@example.com",
        publicKeyJwk: JSON.stringify({
          crv: "P-256",
          kty: "EC",
          x: "x".repeat(43),
          y: "y".repeat(43),
        }),
        state: "awake",
        runtimeState: encodeLocalRuntimeState({
          port: 18649,
          dataDir: expiredDataDir,
          masterKeyPath: expiredKeyPath,
        }),
        hostToken: "expired-tok",
        createdAt: Date.now() - 10_000,
        expiresAt: Date.now() - 1_000,
        lastActiveAt: Date.now() - 10_000,
        startedAt: Date.now() - 10_000,
      });

      await prov1.stop();
      activeProv = null;
      expect(runtime1.activeProcessCount()).toBe(0);

      // Start prov2 on the SAME dbPath, workspacesDir, keysDir and run recover()
      const store2 = new SqliteWorkspaceStore(dbPath);
      const ports2 = new PortAllocator({ store: store2, portStart: 18600, portEnd: 18650 });
      const runtime2 = new LocalWorkspaceRuntime({
        ports: ports2,
        workspacesDir,
        keysDir,
        startupTimeoutMs: 30_000,
      });
      activeRuntime = runtime2;
      const prov2 = createProvisionerServer({
        port: 0,
        hostname: "127.0.0.1",
        store: store2,
        runtime: runtime2,
        maxWorkspaces: 4,
        reaperIntervalMs: 0,
      });
      activeProv = prov2;
      const baseUrl2 = `http://127.0.0.1:${prov2.server.port}`;

      const report = await prov2.recover();
      expect(report).toEqual({ recovered: 1, failed: 0, reaped: 1 });
      expect(runtime2.activeProcessCount()).toBe(1);
      expect(existsSync(expiredDataDir)).toBe(false);
      expect(existsSync(expiredKeyPath)).toBe(false);
      expect(await prov2.store.getWorkspaceById("deadbeef00000001")).toBeNull();

      // Existing session cookie works immediately against prov2 and returns persisted sector!
      const afterRebootRes = await fetch(`${baseUrl2}/sectors`, {
        headers: { Cookie: cookieA, Accept: "application/json" },
      });
      expect(afterRebootRes.status).toBe(200);
      const sectorsAfterReboot = (await afterRebootRes.json()) as Array<{ id: number }>;
      expect(sectorsAfterReboot.some((s) => s.id === sector.id)).toBe(true);
      const wsAfterReboot = (await prov2.store.getWorkspaceById(reg.workspaceId))!;
      expect(parseLocalRuntimeState(wsAfterReboot.runtimeState)!.port).toBe(rsBefore.port);
      expect(readFileSync(rsBefore.masterKeyPath, "utf8").trim()).toBe(masterKeyBefore);
    },
    60_000,
  );
});
