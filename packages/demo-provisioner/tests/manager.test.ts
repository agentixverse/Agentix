import { describe, expect, test } from "bun:test";
import type { EcP256PublicJwk } from "../src/core/crypto";
import { createProvisionerHandler } from "../src/core/handler";
import { isActiveDeploymentState, WorkspaceManager } from "../src/core/manager";
import type {
  ChallengeRecord,
  RuntimeHandle,
  SessionRecord,
  TransitionOptions,
  UpstreamTarget,
  WorkspaceRecord,
  WorkspaceRuntime,
  WorkspaceRuntimePatch,
  WorkspaceState,
  WorkspaceStore,
} from "../src/core/ports";

function createMemoryStore(initial: WorkspaceRecord[] = []): WorkspaceStore & {
  workspaces: Map<string, WorkspaceRecord>;
  transitionCalls: Array<{
    id: string;
    from: readonly WorkspaceState[];
    to: WorkspaceState;
    opts?: TransitionOptions;
    ok: boolean;
  }>;
} {
  const workspaces = new Map<string, WorkspaceRecord>();
  for (const ws of initial) {
    workspaces.set(ws.id, { ...ws });
  }
  const challenges = new Map<string, ChallengeRecord>();
  const sessions = new Map<string, SessionRecord>();
  const transitionCalls: Array<{
    id: string;
    from: readonly WorkspaceState[];
    to: WorkspaceState;
    opts?: TransitionOptions;
    ok: boolean;
  }> = [];

  return {
    workspaces,
    transitionCalls,
    async insertWorkspace(row) {
      workspaces.set(row.id, { ...row });
    },
    async findActiveWorkspaceByPublicKey(canonicalJwk, now) {
      for (const ws of workspaces.values()) {
        if (ws.publicKeyJwk === canonicalJwk && ws.expiresAt > now) {
          return { ...ws };
        }
      }
      return null;
    },
    async getWorkspaceById(id) {
      const ws = workspaces.get(id);
      return ws ? { ...ws } : null;
    },
    async countActiveWorkspaces(now) {
      let n = 0;
      for (const ws of workspaces.values()) {
        if (ws.expiresAt > now) n++;
      }
      return n;
    },
    async listActiveWorkspaces(now) {
      return [...workspaces.values()].filter((w) => w.expiresAt > now).map((w) => ({ ...w }));
    },
    async listExpiredWorkspaces(now) {
      return [...workspaces.values()].filter((w) => w.expiresAt <= now).map((w) => ({ ...w }));
    },
    async transitionWorkspaceState(
      id: string,
      from: readonly WorkspaceState[],
      to: WorkspaceState,
      patch?: WorkspaceRuntimePatch,
      opts?: TransitionOptions,
    ) {
      const ws = workspaces.get(id);
      if (!ws || !from.includes(ws.state)) {
        transitionCalls.push({ id, from, to, opts, ok: false });
        return false;
      }
      if (opts?.expectedEpoch !== undefined && ws.epoch !== opts.expectedEpoch) {
        transitionCalls.push({ id, from, to, opts, ok: false });
        return false;
      }
      if (opts?.expectedOpId !== undefined && (ws.opId ?? null) !== opts.expectedOpId) {
        transitionCalls.push({ id, from, to, opts, ok: false });
        return false;
      }
      const next: WorkspaceRecord = {
        ...ws,
        state: to,
        epoch: (ws.epoch ?? 1) + 1,
        ...(patch?.runtimeState !== undefined ? { runtimeState: patch.runtimeState } : {}),
        ...(patch?.hostToken !== undefined ? { hostToken: patch.hostToken } : {}),
        ...(patch?.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
        ...(patch?.lastActiveAt !== undefined ? { lastActiveAt: patch.lastActiveAt } : {}),
        ...(patch?.opId !== undefined ? { opId: patch.opId } : {}),
        ...(patch?.leaseUntil !== undefined ? { leaseUntil: patch.leaseUntil } : {}),
        ...(patch?.desiredBuild !== undefined ? { desiredBuild: patch.desiredBuild } : {}),
        ...(patch?.actualBuild !== undefined ? { actualBuild: patch.actualBuild } : {}),
        ...(patch?.cleanupState !== undefined ? { cleanupState: patch.cleanupState } : {}),
      };
      workspaces.set(id, next);
      transitionCalls.push({ id, from, to, opts, ok: true });
      return true;
    },
    async updateWorkspaceRuntime(id, patch) {
      const ws = workspaces.get(id);
      if (!ws) return;
      workspaces.set(id, {
        ...ws,
        ...(patch.runtimeState !== undefined ? { runtimeState: patch.runtimeState } : {}),
        ...(patch.hostToken !== undefined ? { hostToken: patch.hostToken } : {}),
        ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
        ...(patch.lastActiveAt !== undefined ? { lastActiveAt: patch.lastActiveAt } : {}),
        ...(patch.opId !== undefined ? { opId: patch.opId } : {}),
        ...(patch.leaseUntil !== undefined ? { leaseUntil: patch.leaseUntil } : {}),
        ...(patch.desiredBuild !== undefined ? { desiredBuild: patch.desiredBuild } : {}),
        ...(patch.actualBuild !== undefined ? { actualBuild: patch.actualBuild } : {}),
        ...(patch.cleanupState !== undefined ? { cleanupState: patch.cleanupState } : {}),
      });
    },
    async touchWorkspaceActivity(id, now) {
      const ws = workspaces.get(id);
      if (ws) workspaces.set(id, { ...ws, lastActiveAt: now });
    },
    async deleteWorkspace(id) {
      workspaces.delete(id);
    },
    async insertChallenge(row) {
      challenges.set(row.id, { ...row });
    },
    async getChallengeById(id) {
      return challenges.get(id) ?? null;
    },
    async markChallengeUsed(id) {
      const ch = challenges.get(id);
      if (!ch || ch.used) return false;
      challenges.set(id, { ...ch, used: true });
      return true;
    },
    async deleteExpiredChallenges(cutoffMs) {
      for (const [id, ch] of challenges) {
        if (ch.createdAt < cutoffMs || ch.used) challenges.delete(id);
      }
    },
    async insertSession(row) {
      sessions.set(row.tokenHash, { ...row });
    },
    async getActiveSessionWithWorkspace(tokenHash, now) {
      const s = sessions.get(tokenHash);
      if (!s || s.expiresAt <= now) return null;
      const w = workspaces.get(s.workspaceId);
      if (!w || w.expiresAt <= now) return null;
      return { session: { ...s }, workspace: { ...w } };
    },
    async deleteExpiredSessions(now) {
      for (const [k, s] of sessions) {
        if (s.expiresAt <= now) sessions.delete(k);
      }
    },
  };
}

function makeWorkspace(overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id: "ws-0001",
    email: "alice@example.com",
    publicKeyJwk: JSON.stringify({
      crv: "P-256",
      kty: "EC",
      x: "a".repeat(43),
      y: "b".repeat(43),
    }),
    state: "awake",
    runtimeState: JSON.stringify({ baseUrl: "https://sandbox.test", sandboxId: "sb-1" }),
    hostToken: "host-tok-1",
    createdAt: 1,
    expiresAt: 100_000_000,
    lastActiveAt: 1,
    startedAt: 1,
    epoch: 1,
    opId: null,
    leaseUntil: null,
    ...overrides,
  };
}

function createFakeRuntime(overrides: Partial<WorkspaceRuntime> = {}): WorkspaceRuntime & {
  pausedIds: string[];
  resumedIds: string[];
  destroyedStates: string[];
} {
  const pausedIds: string[] = [];
  const resumedIds: string[] = [];
  const destroyedStates: string[] = [];
  let seq = 1;

  return {
    pausedIds,
    resumedIds,
    destroyedStates,
    async create(workspaceId: string): Promise<RuntimeHandle> {
      seq++;
      const state = JSON.stringify({ baseUrl: `https://sb-${seq}.test`, sandboxId: `sb-${seq}` });
      return {
        runtimeState: state,
        hostToken: `tok-${seq}`,
        upstream: { baseUrl: `https://sb-${seq}.test`, hostToken: `tok-${seq}` },
      };
    },
    async resume(workspaceId: string, _runtimeState: string): Promise<RuntimeHandle> {
      resumedIds.push(workspaceId);
      seq++;
      const state = JSON.stringify({ baseUrl: `https://sb-${seq}.test`, sandboxId: `sb-${seq}` });
      return {
        runtimeState: state,
        hostToken: `tok-${seq}`,
        upstream: { baseUrl: `https://sb-${seq}.test`, hostToken: `tok-${seq}` },
      };
    },
    async pause(workspaceId: string, _runtimeState: string): Promise<{ runtimeState: string }> {
      pausedIds.push(workspaceId);
      return {
        runtimeState: JSON.stringify({ baseUrl: null, snapshotImageId: `snap-${workspaceId}` }),
      };
    },
    resolveUpstream(runtimeState: string, hostToken: string): UpstreamTarget | null {
      try {
        const parsed = JSON.parse(runtimeState) as { baseUrl?: string | null };
        if (!parsed.baseUrl) return null;
        return { baseUrl: parsed.baseUrl, hostToken };
      } catch {
        return null;
      }
    },
    async destroy(_workspaceId: string, runtimeState: string): Promise<void> {
      destroyedStates.push(runtimeState);
    },
    ...overrides,
  };
}

async function makePublicJwk(): Promise<EcP256PublicJwk> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const raw = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kty: "EC", crv: "P-256", x: raw.x!, y: raw.y! };
}

describe("WorkspaceManager M1 safety invariants", () => {
  test("P0 idle-pause bug: live, starting, and failed deployment statuses MUST NOT pause on legacy fallback", async () => {
    for (const status of ["live", "starting", "failed", "running", "deployed", "paused", "fitting", "winding_down"]) {
      expect(isActiveDeploymentState(status)).toBe(true);

      const store = createMemoryStore([makeWorkspace()]);
      const runtime = createFakeRuntime();
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        if (url.pathname === "/api/lifecycle/readiness") {
          return new Response("Not Found", { status: 404 });
        }
        if (url.pathname === "/api/bootstrap") {
          return Response.json({ deployments: [{ id: "1", status }] });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      try {
        const manager = new WorkspaceManager({
          store,
          runtime,
          now: () => 7_200_000,
          log: () => {},
        });
        const report = await manager.reconcileLifecycle();
        expect(report.paused).toBe(0);
        expect(runtime.pausedIds).toEqual([]);
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  });

  test("readiness endpoint HTTP 500, unknown version, or missing safeToPause fails closed (paused: 0)", async () => {
    const cases: Array<() => Response> = [
      () => new Response("Internal Server Error", { status: 500 }),
      () => Response.json({ version: 99, safeToPause: true }),
      () => Response.json({ version: 1 }),
    ];

    for (const makeResponse of cases) {
      const store = createMemoryStore([makeWorkspace()]);
      const runtime = createFakeRuntime();
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeResponse()) as typeof fetch;

      try {
        const manager = new WorkspaceManager({
          store,
          runtime,
          now: () => 7_200_000,
          log: () => {},
        });
        const report = await manager.reconcileLifecycle();
        expect(report.paused).toBe(0);
        expect(report.errors).toBe(1);
        expect(runtime.pausedIds).toEqual([]);
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  });

  test("readiness endpoint safeToPause=false keeps awake; safeToPause=true pauses", async () => {
    const origFetch = globalThis.fetch;
    try {
      // safeToPause: false
      {
        const store = createMemoryStore([makeWorkspace()]);
        const runtime = createFakeRuntime();
        globalThis.fetch = (async () =>
          Response.json({
            version: 1,
            state: "open",
            buildId: "b1",
            safeToPause: false,
            activeDeployments: 1,
            openMissions: 0,
            unresolvedActions: 0,
            activeJobs: 0,
          })) as typeof fetch;

        const manager = new WorkspaceManager({
          store,
          runtime,
          now: () => 7_200_000,
          log: () => {},
        });
        const report = await manager.reconcileLifecycle();
        expect(report.paused).toBe(0);
        expect(report.errors).toBe(0);
      }

      // safeToPause: true
      {
        const store = createMemoryStore([makeWorkspace()]);
        const runtime = createFakeRuntime();
        globalThis.fetch = (async () =>
          Response.json({
            version: 1,
            state: "open",
            buildId: "b1",
            safeToPause: true,
            activeDeployments: 0,
            openMissions: 0,
            unresolvedActions: 0,
            activeJobs: 0,
          })) as typeof fetch;

        const manager = new WorkspaceManager({
          store,
          runtime,
          now: () => 7_200_000,
          log: () => {},
        });
        const report = await manager.reconcileLifecycle();
        expect(report.paused).toBe(1);
        expect(report.errors).toBe(0);
        expect(store.workspaces.get("ws-0001")?.state).toBe("asleep");
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("reconcileLifecycle still performs rollover even when idle readiness check fails", async () => {
    const store = createMemoryStore([
      makeWorkspace({
        startedAt: 1,
        lastActiveAt: 1,
      }),
    ]);
    const runtime = createFakeRuntime();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("boom", { status: 500 })) as typeof fetch;

    try {
      const manager = new WorkspaceManager({
        store,
        runtime,
        now: () => 23 * 60 * 60 * 1000, // past both idle (20m) and rollover (22h)
        log: () => {},
      });
      const report = await manager.reconcileLifecycle();
      expect(report.paused).toBe(0);
      expect(report.errors).toBe(1);
      expect(report.rolledOver).toBe(1);
      expect(runtime.pausedIds).toEqual(["ws-0001"]);
      expect(runtime.resumedIds).toEqual(["ws-0001"]);
      expect(store.workspaces.get("ws-0001")?.state).toBe("awake");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("stale-epoch fencing prevents slow wake from overwriting a newer owner's awake state", async () => {
    const ws = makeWorkspace({
      state: "asleep",
      runtimeState: JSON.stringify({ baseUrl: null, snapshotImageId: "snap-0" }),
      epoch: 1,
    });
    const store = createMemoryStore([ws]);
    let resolveSlowResume!: (h: RuntimeHandle) => void;
    const slowResumePromise = new Promise<RuntimeHandle>((resolve) => {
      resolveSlowResume = resolve;
    });

    const runtime = createFakeRuntime({
      async resume() {
        return slowResumePromise;
      },
    });

    let now = 1_000;
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => now,
      sleep: async () => {},
      log: () => {},
    });

    // Owner A starts waking (epoch 1 -> 2)
    const wakeA = manager.ensureRunning(ws);

    // Wait a microtask so Owner A has claimed waking and is awaiting runtime.resume()
    await Promise.resolve();
    await Promise.resolve();

    // Simulate Owner B reclaiming the stale lease and completing a newer wake (epoch 2 -> 3 -> 4 -> 5)
    const current = store.workspaces.get(ws.id)!;
    expect(current.state).toBe("waking");
    expect(current.epoch).toBe(2);

    await store.transitionWorkspaceState(ws.id, ["waking"], "asleep", { opId: null, leaseUntil: null }, { expectedEpoch: 2 });
    await store.transitionWorkspaceState(ws.id, ["asleep"], "waking", { opId: "op-b", leaseUntil: 200_000 }, { expectedEpoch: 3 });
    await store.transitionWorkspaceState(
      ws.id,
      ["waking"],
      "awake",
      {
        runtimeState: JSON.stringify({ baseUrl: "https://sb-owner-b.test", sandboxId: "sb-owner-b" }),
        hostToken: "tok-owner-b",
        startedAt: 5_000,
        lastActiveAt: 5_000,
        opId: null,
        leaseUntil: null,
      },
      { expectedEpoch: 4, expectedOpId: "op-b" },
    );

    // Now slow Owner A resolves with a stale handle
    resolveSlowResume({
      runtimeState: JSON.stringify({ baseUrl: "https://sb-owner-a.test", sandboxId: "sb-owner-a" }),
      hostToken: "tok-owner-a",
      upstream: { baseUrl: "https://sb-owner-a.test", hostToken: "tok-owner-a" },
    });

    const result = await wakeA;
    // Owner B's state MUST NOT be overwritten!
    const finalWs = store.workspaces.get(ws.id)!;
    expect(finalWs.hostToken).toBe("tok-owner-b");
    expect(finalWs.runtimeState).toContain("sb-owner-b");
    // Owner A's orphaned sandbox MUST be destroyed!
    expect(runtime.destroyedStates.some((s) => s.includes("sb-owner-a"))).toBe(true);
    // Returned handle is Owner B's authoritative awake workspace
    expect(result.hostToken).toBe("tok-owner-b");
  });

  test("re-registration with existing public key does NOT forceResume a running workspace", async () => {
    const jwk = await makePublicJwk();
    const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
    const store = createMemoryStore([
      makeWorkspace({
        id: "ws-existing",
        publicKeyJwk: canonical,
        state: "awake",
      }),
    ]);
    const runtime = createFakeRuntime();
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 5_000,
      log: () => {},
    });

    const res = await manager.register({
      email: "alice@example.com",
      publicKeyJwk: jwk,
      alphaConsent: true,
    });
    expect(res.workspaceId).toBe("ws-existing");
    expect(res.resumed).toBe(true);
    expect(runtime.resumedIds).toEqual([]);
  });

  test("handler does NOT retry POST or forceResume on upstream gateway 502, and redacts internal 500 errors", async () => {
    const ws = makeWorkspace({ state: "awake" });
    const store = createMemoryStore([ws]);
    const token = "a".repeat(64);
    const { sha256Hex } = await import("../src/core/crypto");
    await store.insertSession({
      tokenHash: await sha256Hex(token),
      workspaceId: ws.id,
      createdAt: 1,
      expiresAt: 100_000_000,
    });

    const runtime = createFakeRuntime();
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 5_000,
      log: () => {},
    });
    const handler = createProvisionerHandler({ manager });

    const origFetch = globalThis.fetch;
    let upstreamCalls = 0;
    globalThis.fetch = (async () => {
      upstreamCalls++;
      return new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/plain" },
      });
    }) as typeof fetch;

    try {
      // Mutating POST must NOT retry and must NOT call runtime.resume()
      const postRes = await handler(
        new Request("https://agentixverse.tech/api/orders", {
          method: "POST",
          headers: {
            cookie: `agentix_ws=${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ side: "buy" }),
        }),
      );
      expect(postRes.status).toBe(503);
      const postBody = (await postRes.json()) as { error: string; outcomeUnknown?: boolean };
      expect(postBody.outcomeUnknown).toBe(true);
      expect(upstreamCalls).toBe(1);
      expect(runtime.resumedIds).toEqual([]);

      // Idempotent GET still recovers and retries once on gateway 502
      upstreamCalls = 0;
      globalThis.fetch = (async () => {
        upstreamCalls++;
        if (upstreamCalls === 1) {
          return new Response("Bad Gateway", {
            status: 502,
            headers: { "content-type": "text/plain" },
          });
        }
        return Response.json({ ok: true });
      }) as typeof fetch;

      const getRes = await handler(
        new Request("https://agentixverse.tech/api/bootstrap", {
          method: "GET",
          headers: { cookie: `agentix_ws=${token}`, accept: "application/json" },
        }),
      );
      expect(getRes.status).toBe(200);
      expect(upstreamCalls).toBe(2);
      expect(runtime.resumedIds).toEqual(["ws-0001"]);
    } finally {
      globalThis.fetch = origFetch;
    }

    // Internal runtime error containing secrets/URLs must be redacted from public 500 response
    const leakyRuntime = createFakeRuntime({
      async create() {
        throw new Error(
          "Modal control https://secret-control.modal.run failed: Bearer super-secret-token host.log tail",
        );
      },
    });
    const leakyManager = new WorkspaceManager({
      store: createMemoryStore(),
      runtime: leakyRuntime,
      now: () => 5_000,
      log: () => {},
    });
    const leakyHandler = createProvisionerHandler({ manager: leakyManager });
    const jwk = await makePublicJwk();
    const errRes = await leakyHandler(
      new Request("https://agentixverse.tech/provision/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "bob@example.com", publicKeyJwk: jwk, alphaConsent: true }),
      }),
    );
    expect(errRes.status).toBe(500);
    const errText = await errRes.text();
    expect(errText).not.toContain("secret-control");
    expect(errText).not.toContain("super-secret-token");
    expect(errText).not.toContain("host.log");
  });
});

describe("WorkspaceManager M2 purge, failed export, and build-upgrade rollover", () => {
  test("reapExpired calls purge on sleeping workspaces and retains cleanupState=purge_failed on failure", async () => {
    const expiredAsleep = makeWorkspace({
      id: "ws-exp-asleep",
      state: "asleep",
      runtimeState: JSON.stringify({
        storageVersion: 2,
        sandboxId: null,
        connectUrl: null,
        connectToken: null,
        snapshotImageId: null,
        sealedMasterKey: "v1.a.b",
        volumeName: "agentix-ws-ws-exp-asleep",
        generationId: "gen-1",
      }),
      expiresAt: 100,
    });
    const store = createMemoryStore([expiredAsleep]);
    const purgedIds: string[] = [];
    let shouldFailPurge = true;

    const runtime = createFakeRuntime({
      async purge(workspaceId: string) {
        purgedIds.push(workspaceId);
        if (shouldFailPurge) {
          throw new Error("Modal /purge failed (HTTP 503)");
        }
      },
    });

    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 500,
      log: () => {},
    });

    // First reap fails purge: workspace row MUST be retained with cleanupState="purge_failed"
    const reaped1 = await manager.reapExpired();
    expect(reaped1).toBe(0);
    expect(purgedIds).toEqual(["ws-exp-asleep"]);
    const retained = store.workspaces.get("ws-exp-asleep");
    expect(retained).toBeDefined();
    expect(retained?.cleanupState).toBe("purge_failed");

    // Second reap succeeds purge: workspace row is now deleted
    shouldFailPurge = false;
    const reaped2 = await manager.reapExpired();
    expect(reaped2).toBe(1);
    expect(purgedIds).toEqual(["ws-exp-asleep", "ws-exp-asleep"]);
    expect(store.workspaces.get("ws-exp-asleep")).toBeUndefined();
  });

  test("failed export during idle pause retains old runtimeState and rolls back workspace to awake", async () => {
    const oldRuntimeState = JSON.stringify({
      storageVersion: 2,
      sandboxId: "sb-1",
      baseUrl: "https://sandbox.test",
      volumeName: "agentix-ws-ws-0001",
      generationId: "gen-old",
      sha256: "old-sha",
    });
    const store = createMemoryStore([
      makeWorkspace({
        runtimeState: oldRuntimeState,
        lastActiveAt: 1,
        startedAt: 1,
      }),
    ]);
    const runtime = createFakeRuntime({
      async pause() {
        throw new Error("Modal /pause failed (HTTP 500)");
      },
    });
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 7_200_000,
      hasActiveDeployments: async () => false,
      log: () => {},
    });

    const report = await manager.reconcileLifecycle();
    expect(report.paused).toBe(0);
    expect(report.errors).toBe(1);
    const ws = store.workspaces.get("ws-0001");
    expect(ws?.state).toBe("awake");
    expect(ws?.runtimeState).toBe(oldRuntimeState);
  });

  test("desiredBuild !== actualBuild triggers rollover ONLY when idle, not when busy", async () => {
    // Busy workspace: must NOT roll over
    {
      const store = createMemoryStore([
        makeWorkspace({
          actualBuild: "build-old",
          lastActiveAt: 4_900,
          startedAt: 1_000,
        }),
      ]);
      const runtime = createFakeRuntime();
      const manager = new WorkspaceManager({
        store,
        runtime,
        desiredBuild: "build-new",
        now: () => 5_000, // recently active (not past idlePauseMs or rolloverAgeMs)
        hasActiveDeployments: async () => true,
        log: () => {},
      });

      const report = await manager.reconcileLifecycle();
      expect(report.rolledOver).toBe(0);
      expect(runtime.pausedIds).toEqual([]);
      expect(store.workspaces.get("ws-0001")?.actualBuild).toBe("build-old");
    }

    // Idle workspace with stale build: MUST roll over and record new actualBuild
    {
      const store = createMemoryStore([
        makeWorkspace({
          actualBuild: "build-old",
          lastActiveAt: 4_900,
          startedAt: 1_000,
        }),
      ]);
      const runtime = createFakeRuntime({
        async resume(workspaceId: string) {
          return {
            runtimeState: JSON.stringify({ baseUrl: "https://sb-new.test", sandboxId: "sb-new" }),
            hostToken: "tok-new",
            buildId: "build-new",
            upstream: { baseUrl: "https://sb-new.test", hostToken: "tok-new" },
          };
        },
      });
      const manager = new WorkspaceManager({
        store,
        runtime,
        desiredBuild: "build-new",
        now: () => 5_000,
        hasActiveDeployments: async () => false,
        log: () => {},
      });

      const report = await manager.reconcileLifecycle();
      expect(report.rolledOver).toBe(1);
      expect(report.paused).toBe(0);
      expect(runtime.pausedIds).toEqual(["ws-0001"]);
      expect(store.workspaces.get("ws-0001")?.state).toBe("awake");
      expect(store.workspaces.get("ws-0001")?.actualBuild).toBe("build-new");
    }
  });
});

describe("Pre-commit Track A regressions (P0-2, P0-3, P1-3)", () => {
  test("P0-2: transient GET 502 with alive sandbox does NOT destroy or resume live workspace", async () => {
    const ws = makeWorkspace({
      state: "awake",
      runtimeState: JSON.stringify({ baseUrl: "https://sb-live.test", sandboxId: "sb-live" }),
    });
    const store = createMemoryStore([ws]);
    const token = "b".repeat(64);
    const { sha256Hex } = await import("../src/core/crypto");
    await store.insertSession({
      tokenHash: await sha256Hex(token),
      workspaceId: ws.id,
      createdAt: 1,
      expiresAt: 100_000_000,
    });

    const inspectCalls: string[] = [];
    const runtime = createFakeRuntime({
      async inspect(_workspaceId: string, runtimeState: string) {
        inspectCalls.push(runtimeState);
        return { alive: true };
      },
    });
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 5_000,
      log: () => {},
    });
    const handler = createProvisionerHandler({ manager });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/plain" },
      })) as typeof fetch;

    try {
      const res = await handler(
        new Request("https://agentixverse.tech/api/bootstrap", {
          method: "GET",
          headers: { cookie: `agentix_ws=${token}`, accept: "application/json" },
        }),
      );
      expect(res.status).toBe(503);
      expect(inspectCalls.length).toBe(1);
      expect(runtime.resumedIds).toEqual([]);
      expect(runtime.destroyedStates).toEqual([]);
      expect(store.workspaces.get(ws.id)?.state).toBe("awake");
      expect(store.workspaces.get(ws.id)?.runtimeState).toContain("sb-live");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("P0-2: failed forceResume on an awake workspace rolls back to awake (not asleep)", async () => {
    const ws = makeWorkspace({
      state: "awake",
      runtimeState: JSON.stringify({ baseUrl: "https://sb-old.test", sandboxId: "sb-old" }),
    });
    const store = createMemoryStore([ws]);
    const runtime = createFakeRuntime({
      async inspect() {
        return { alive: false };
      },
      async resume() {
        throw new Error("Modal /resume transient failure");
      },
    });
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 5_000,
      log: () => {},
    });

    await expect(manager.ensureRunning(ws, { forceResume: true })).rejects.toThrow(
      "Modal /resume transient failure",
    );
    expect(store.workspaces.get(ws.id)?.state).toBe("awake");
  });

  test("P0-3: post-CAS termination destroys old sandbox ONLY after CAS commits (and never on CAS loss)", async () => {
    // 1. When CAS succeeds on forceResume over a confirmed-dead sandbox, old runtimeState is destroyed AFTER CAS.
    const ws = makeWorkspace({
      state: "awake",
      runtimeState: JSON.stringify({ baseUrl: "https://sb-dead.test", sandboxId: "sb-dead" }),
    });
    const store = createMemoryStore([ws]);
    const events: string[] = [];
    const origTransition = store.transitionWorkspaceState.bind(store);
    store.transitionWorkspaceState = async (id, from, to, patch, opts) => {
      const ok = await origTransition(id, from, to, patch, opts);
      events.push(`cas:${to}:${ok}`);
      return ok;
    };
    const runtime = createFakeRuntime({
      async inspect() {
        return { alive: false };
      },
      async destroy(_id, runtimeState) {
        events.push(`destroy:${JSON.parse(runtimeState).sandboxId}`);
      },
    });
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 5_000,
      log: () => {},
    });

    const resumed = await manager.ensureRunning(ws, { forceResume: true });
    expect(resumed.state).toBe("awake");
    const casAwakeIdx = events.indexOf("cas:awake:true");
    const destroyOldIdx = events.indexOf("destroy:sb-dead");
    expect(casAwakeIdx).toBeGreaterThanOrEqual(0);
    expect(destroyOldIdx).toBeGreaterThan(casAwakeIdx);
  });

  test("P1-3: failed insertWorkspace in registerInner calls purge (not just destroy)", async () => {
    const jwk = await makePublicJwk();
    const store = createMemoryStore();
    store.insertWorkspace = async () => {
      throw new Error("D1 write failed");
    };
    const purged: string[] = [];
    const runtime = createFakeRuntime({
      async purge(workspaceId: string) {
        purged.push(workspaceId);
      },
    });
    const manager = new WorkspaceManager({
      store,
      runtime,
      now: () => 5_000,
      log: () => {},
    });

    await expect(
      manager.register({ email: "fail@example.com", publicKeyJwk: jwk, alphaConsent: true }),
    ).rejects.toThrow("D1 write failed");
    expect(purged.length).toBe(1);
    expect(runtime.destroyedStates).toEqual([]);
  });

  test("P1-3: desiredBuild mismatch when image still reports old actualBuild rolls over ONCE (no infinite loop)", async () => {
    const store = createMemoryStore([
      makeWorkspace({
        actualBuild: "build-old",
        desiredBuild: "build-old",
        lastActiveAt: 4_900,
        startedAt: 1_000,
      }),
    ]);
    const runtime = createFakeRuntime({
      async resume() {
        // Image still reports build-old even though desiredBuild is build-new
        return {
          runtimeState: JSON.stringify({ baseUrl: "https://sb-roll.test", sandboxId: "sb-roll" }),
          hostToken: "tok-roll",
          buildId: "build-old",
          upstream: { baseUrl: "https://sb-roll.test", hostToken: "tok-roll" },
        };
      },
    });
    const manager = new WorkspaceManager({
      store,
      runtime,
      desiredBuild: "build-new",
      now: () => 5_000,
      hasActiveDeployments: async () => false,
      log: () => {},
    });

    const first = await manager.reconcileLifecycle();
    expect(first.rolledOver).toBe(1);
    expect(store.workspaces.get("ws-0001")?.desiredBuild).toBe("build-new");

    // Second cron tick with same desiredBuild MUST NOT roll over again!
    const second = await manager.reconcileLifecycle();
    expect(second.rolledOver).toBe(0);
    expect(runtime.pausedIds.length).toBe(1);
  });
});
