import { describe, expect, test } from "bun:test";
import { SqliteWorkspaceStore } from "../src/adapters/bun/store-sqlite";
import {
  base64ToBytes,
  bytesToBase64,
  type EcP256PublicJwk,
  sealSecret,
  unsealSecret,
} from "../src/core/crypto";
import { createProvisionerHandler } from "../src/core/handler";
import { isActiveDeploymentState, WorkspaceManager } from "../src/core/manager";
import type { RuntimeHandle, StaticAssets, WorkspaceRuntime } from "../src/core/ports";
import { proxyRequest, UpstreamUnreachableError } from "../src/core/proxy";

async function makeProfile() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const raw = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const publicKeyJwk: EcP256PublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: raw.x!,
    y: raw.y!,
  };
  return { privateKey: pair.privateKey, publicKeyJwk };
}

async function signNonce(privateKey: CryptoKey, nonceB64: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new Uint8Array(base64ToBytes(nonceB64)),
  );
  return bytesToBase64(new Uint8Array(sig));
}

describe("core lifecycle, sealing, proxy, and edge assets", () => {
  test("sealSecret / unsealSecret AES-256-GCM round-trip and tamper rejection", async () => {
    const wrapHex = "a".repeat(64);
    const sealed = await sealSecret("my-32-byte-master-key", wrapHex);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(await unsealSecret(sealed, wrapHex)).toBe("my-32-byte-master-key");

    // Arbitrary string wrap secret also works (SHA-256 derived).
    const sealed2 = await sealSecret("hello-world", "passphrase-secret");
    expect(await unsealSecret(sealed2, "passphrase-secret")).toBe("hello-world");

    // Wrong key fails.
    await expect(unsealSecret(sealed, "b".repeat(64))).rejects.toThrow();

    // Tampered ciphertext fails.
    const parts = sealed.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -2)}AA`;
    await expect(unsealSecret(tampered, wrapHex)).rejects.toThrow();
  });

  test("isActiveDeploymentState identifies active host-old states", () => {
    expect(isActiveDeploymentState("deployed")).toBe(true);
    expect(isActiveDeploymentState("paused")).toBe(true);
    expect(isActiveDeploymentState("winding_down")).toBe(true);
    expect(isActiveDeploymentState("fitting")).toBe(true);
    expect(isActiveDeploymentState("stopped")).toBe(false);
    expect(isActiveDeploymentState("awaiting_approval")).toBe(false);
  });

  test("idle auto-pause vs active deployments, 22h rollover, and stale waking unstuck", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    let clock = 1_700_000_000_000;
    let pauseCalls = 0;
    let resumeCalls = 0;
    let busy = false;

    const runtime: WorkspaceRuntime = {
      async create(id: string): Promise<RuntimeHandle> {
        const rs = JSON.stringify({ url: `http://127.0.0.1:9999`, id, gen: 1 });
        return {
          runtimeState: rs,
          hostToken: "tok-1",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok-1" },
        };
      },
      async pause(_id: string, runtimeState: string) {
        pauseCalls++;
        const parsed = JSON.parse(runtimeState) as { id: string; gen: number };
        return { runtimeState: JSON.stringify({ id: parsed.id, gen: parsed.gen, sleeping: true }) };
      },
      async resume(_id: string, runtimeState: string): Promise<RuntimeHandle> {
        resumeCalls++;
        const parsed = JSON.parse(runtimeState) as { id: string; gen: number };
        const rs = JSON.stringify({ url: "http://127.0.0.1:9999", id: parsed.id, gen: parsed.gen + 1 });
        return {
          runtimeState: rs,
          hostToken: "tok-1",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok-1" },
        };
      },
      resolveUpstream(runtimeState: string, hostToken: string) {
        const parsed = JSON.parse(runtimeState) as { url?: string; sleeping?: boolean };
        if (parsed.sleeping || !parsed.url) return null;
        return { baseUrl: parsed.url, hostToken };
      },
      async destroy() {},
    };

    const manager = new WorkspaceManager({
      store,
      runtime,
      idlePauseMs: 20 * 60 * 1000,
      rolloverAgeMs: 22 * 60 * 60 * 1000,
      wakingStaleMs: 90 * 1000,
      now: () => clock,
      hasActiveDeployments: async () => busy,
    });

    const p1 = await makeProfile();
    const reg = await manager.register({
      email: "idle@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });

    // Advance 25 minutes with active deployment -> stays awake!
    busy = true;
    clock += 25 * 60 * 1000;
    const rBusy = await manager.reconcileLifecycle();
    expect(rBusy.paused).toBe(0);
    expect((await store.getWorkspaceById(reg.workspaceId))!.state).toBe("awake");

    // Advance to 22h+ with active deployment -> triggers rollover (pause -> resume)!
    clock += 22 * 60 * 60 * 1000;
    const rRollover = await manager.reconcileLifecycle();
    expect(rRollover.rolledOver).toBe(1);
    expect(pauseCalls).toBe(1);
    expect(resumeCalls).toBe(1);
    expect((await store.getWorkspaceById(reg.workspaceId))!.state).toBe("awake");

    // Now no active deployments -> idle workspace auto-pauses (awake -> asleep)!
    busy = false;
    clock += 25 * 60 * 1000;
    const rIdle = await manager.reconcileLifecycle();
    expect(rIdle.paused).toBe(1);
    expect((await store.getWorkspaceById(reg.workspaceId))!.state).toBe("asleep");

    // Simulate stuck in `waking` beyond 90s -> unstuck back to `asleep`
    await store.transitionWorkspaceState(reg.workspaceId, ["asleep"], "waking", {
      lastActiveAt: clock,
    });
    clock += 100 * 1000;
    const rUnstuck = await manager.reconcileLifecycle();
    expect(rUnstuck.unstuck).toBe(1);
    expect((await store.getWorkspaceById(reg.workspaceId))!.state).toBe("asleep");

    store.close();
  });

  test("concurrent wake lock calls runtime.resume once and rolls back on failure", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    let resumeCalls = 0;
    let shouldFail = false;

    const runtime: WorkspaceRuntime = {
      async create(): Promise<RuntimeHandle> {
        return {
          runtimeState: JSON.stringify({ awake: true }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      async resume(): Promise<RuntimeHandle> {
        resumeCalls++;
        await Bun.sleep(30);
        if (shouldFail) throw new Error("modal unavailable");
        return {
          runtimeState: JSON.stringify({ awake: true }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      resolveUpstream(rs: string, hostToken: string) {
        const parsed = JSON.parse(rs) as { awake?: boolean };
        return parsed.awake ? { baseUrl: "http://127.0.0.1:9999", hostToken } : null;
      },
      async destroy() {},
    };

    const manager = new WorkspaceManager({ store, runtime });
    const p1 = await makeProfile();
    const reg = await manager.register({
      email: "wake@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });

    await store.transitionWorkspaceState(reg.workspaceId, ["awake"], "asleep", {
      runtimeState: JSON.stringify({ awake: false }),
    });

    // Failure rolls back waking -> asleep
    shouldFail = true;
    const wsAsleep = (await store.getWorkspaceById(reg.workspaceId))!;
    await expect(manager.ensureRunning(wsAsleep)).rejects.toThrow("modal unavailable");
    expect((await store.getWorkspaceById(reg.workspaceId))!.state).toBe("asleep");
    expect(resumeCalls).toBe(1);

    // Concurrent wakes only call runtime.resume ONCE
    shouldFail = false;
    const wsAsleep2 = (await store.getWorkspaceById(reg.workspaceId))!;
    const [w1, w2] = await Promise.all([
      manager.ensureRunning(wsAsleep2),
      manager.ensureRunning(wsAsleep2),
    ]);
    expect(w1.state).toBe("awake");
    expect(w2.state).toBe("awake");
    expect(resumeCalls).toBe(2);

    store.close();
  });

  test("proxyRequest distinguishes non-JSON gateway 502 from host-old JSON 502", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/json-502") {
          return new Response(JSON.stringify({ error: "upstream venue error" }), {
            status: 502,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("Bad Gateway", {
          status: 502,
          headers: { "content-type": "text/plain" },
        });
      },
    });

    try {
      const target = {
        baseUrl: `http://127.0.0.1:${server.port}`,
        hostToken: "tok",
      };

      // host-old JSON 502 passes through untouched!
      const jsonRes = await proxyRequest(new Request("https://agentixverse.tech/json-502"), target);
      expect(jsonRes.status).toBe(502);
      expect(await jsonRes.json()).toEqual({ error: "upstream venue error" });

      // Non-JSON gateway 502 throws UpstreamUnreachableError!
      await expect(
        proxyRequest(new Request("https://agentixverse.tech/gateway-502"), target),
      ).rejects.toBeInstanceOf(UpstreamUnreachableError);
    } finally {
      server.stop(true);
    }
  });

  test("handler serves static assets & waking interstitial without waking asleep sandbox", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    let resumeCalls = 0;
    const assetRequests: string[] = [];

    const runtime: WorkspaceRuntime = {
      async create(): Promise<RuntimeHandle> {
        return {
          runtimeState: JSON.stringify({ awake: true }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      async resume(): Promise<RuntimeHandle> {
        resumeCalls++;
        return {
          runtimeState: JSON.stringify({ awake: true }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      resolveUpstream(rs: string, hostToken: string) {
        const parsed = JSON.parse(rs) as { awake?: boolean };
        return parsed.awake ? { baseUrl: "http://127.0.0.1:9999", hostToken } : null;
      },
      async destroy() {},
    };

    const assets: StaticAssets = {
      async fetch(req: Request) {
        const path = new URL(req.url).pathname;
        assetRequests.push(path);
        if (path === "/index.html") {
          return new Response("<html>SPA SHELL</html>", {
            headers: { "content-type": "text/html" },
          });
        }
        return new Response("console.log('asset')", {
          headers: { "content-type": "application/javascript" },
        });
      },
    };

    const manager = new WorkspaceManager({ store, runtime });
    const handler = createProvisionerHandler({
      manager,
      assets,
      brandDomain: "agentixverse.tech",
    });

    const p1 = await makeProfile();
    const reg = await manager.register({
      email: "edge@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });
    const ch = await manager.createChallenge({ publicKeyJwk: p1.publicKeyJwk });
    const sig = await signNonce(p1.privateKey, ch.nonceB64);
    const sess = await manager.createSession({ challengeId: ch.challengeId, signatureB64: sig });
    const cookie = `agentix_ws=${sess.token}`;

    // Put workspace to sleep
    await store.transitionWorkspaceState(reg.workspaceId, ["awake"], "asleep", {
      runtimeState: JSON.stringify({ awake: false }),
    });

    // 1. /assets/* served directly from edge without waking Modal!
    const assetRes = await handler(
      new Request("https://agentixverse.tech/assets/app.js", {
        headers: { Cookie: cookie },
      }),
    );
    expect(assetRes.status).toBe(200);
    expect(await assetRes.text()).toContain("asset");
    expect(resumeCalls).toBe(0);

    // 2. HTML navigation while asleep returns waking interstitial without waking yet
    const wakingRes = await handler(
      new Request("https://agentixverse.tech/observatory", {
        headers: { Cookie: cookie, Accept: "text/html" },
      }),
    );
    expect(wakingRes.status).toBe(200);
    expect(await wakingRes.text()).toContain("Waking your workspace");
    expect(resumeCalls).toBe(0);

    // 3. POST /provision/wake wakes it -> next HTML navigation serves /index.html with CSP frame-src 'none'
    const wakeRes = await handler(
      new Request("https://agentixverse.tech/provision/wake", {
        method: "POST",
        headers: { Cookie: cookie },
      }),
    );
    expect(wakeRes.status).toBe(200);
    expect(resumeCalls).toBe(1);

    const shellRes = await handler(
      new Request("https://agentixverse.tech/observatory", {
        headers: { Cookie: cookie, Accept: "text/html" },
      }),
    );
    expect(shellRes.status).toBe(200);
    expect(shellRes.headers.get("content-security-policy")).toBe("frame-src 'none'");
    expect(await shellRes.text()).toContain("SPA SHELL");
    expect(assetRequests).toContain("/index.html");

    store.close();
  });

  test("failing hasActiveDeployments check refuses to pause and increments report.errors", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    let clock = 1_700_000_000_000;
    let pauseCalls = 0;

    const runtime: WorkspaceRuntime = {
      async create(): Promise<RuntimeHandle> {
        return {
          runtimeState: JSON.stringify({ url: "http://127.0.0.1:9999" }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      async pause() {
        pauseCalls++;
        return { runtimeState: JSON.stringify({ sleeping: true }) };
      },
      async resume(): Promise<RuntimeHandle> {
        return {
          runtimeState: JSON.stringify({ url: "http://127.0.0.1:9999" }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      resolveUpstream(rs: string, hostToken: string) {
        const parsed = JSON.parse(rs) as { url?: string };
        return parsed.url ? { baseUrl: parsed.url, hostToken } : null;
      },
      async destroy() {},
    };

    const manager = new WorkspaceManager({
      store,
      runtime,
      idlePauseMs: 20 * 60 * 1000,
      now: () => clock,
      log: () => {},
      hasActiveDeployments: async () => {
        throw new Error("transient timeout");
      },
    });

    const p1 = await makeProfile();
    const reg = await manager.register({
      email: "failsafe@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });

    clock += 30 * 60 * 1000;
    const report = await manager.reconcileLifecycle();
    expect(report.paused).toBe(0);
    expect(report.errors).toBe(1);
    expect(pauseCalls).toBe(0);
    expect((await store.getWorkspaceById(reg.workspaceId))!.state).toBe("awake");

    store.close();
  });

  test("rollover persists snapshotImageId and lands in asleep if resume() throws", async () => {
    const store = new SqliteWorkspaceStore(":memory:");
    let clock = 1_700_000_000_000;

    const runtime: WorkspaceRuntime = {
      async create(): Promise<RuntimeHandle> {
        return {
          runtimeState: JSON.stringify({
            url: "http://127.0.0.1:9999",
            snapshotImageId: null,
          }),
          hostToken: "tok",
          upstream: { baseUrl: "http://127.0.0.1:9999", hostToken: "tok" },
        };
      },
      async pause() {
        return {
          runtimeState: JSON.stringify({
            url: null,
            snapshotImageId: "im-fresh-snap-22h",
          }),
        };
      },
      async resume(): Promise<RuntimeHandle> {
        throw new Error("transient resume error");
      },
      resolveUpstream(rs: string, hostToken: string) {
        const parsed = JSON.parse(rs) as { url?: string | null };
        return parsed.url ? { baseUrl: parsed.url, hostToken } : null;
      },
      async destroy() {},
    };

    const manager = new WorkspaceManager({
      store,
      runtime,
      idlePauseMs: 20 * 60 * 1000,
      rolloverAgeMs: 22 * 60 * 60 * 1000,
      now: () => clock,
      log: () => {},
      hasActiveDeployments: async () => true,
    });

    const p1 = await makeProfile();
    const reg = await manager.register({
      email: "rollover@example.com",
      publicKeyJwk: p1.publicKeyJwk,
      alphaConsent: true,
    });

    clock += 22 * 60 * 60 * 1000 + 1000;
    const report = await manager.reconcileLifecycle();
    expect(report.rolledOver).toBe(0);
    expect(report.errors).toBe(1);

    const wsAfter = (await store.getWorkspaceById(reg.workspaceId))!;
    expect(wsAfter.state).toBe("asleep");
    const savedState = JSON.parse(wsAfter.runtimeState) as { snapshotImageId: string | null };
    expect(savedState.snapshotImageId).toBe("im-fresh-snap-22h");

    store.close();
  });
});
