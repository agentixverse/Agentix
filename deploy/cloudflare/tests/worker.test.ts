import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  base64ToBytes,
  bytesToBase64,
  type EcP256PublicJwk,
} from "../../../packages/demo-provisioner/src/core/crypto";
import { ModalWorkspaceRuntime, parseModalRuntimeState } from "../src/runtime-modal";
import { D1WorkspaceStore } from "../src/store-d1";
import worker, { type WorkerEnv } from "../src/worker";

/** Minimal D1Database fake backed by in-memory bun:sqlite for deterministic tests. */
function createFakeD1(): D1Database {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of ["0001_init.sql", "0002_signups.sql", "0003_lifecycle_fencing.sql"]) {
    const migration = readFileSync(join(import.meta.dir, "../migrations", file), "utf8");
    sqlite.exec(migration);
  }

  function makeStmt(sql: string, params: unknown[] = []): D1PreparedStatement {
    const stmt = {
      bind(...values: unknown[]) {
        return makeStmt(sql, values);
      },
      async first<T = unknown>() {
        const row = sqlite.query(sql).get(...(params as [])) as T | null;
        return row ?? null;
      },
      async all<T = unknown>() {
        const results = sqlite.query(sql).all(...(params as [])) as T[];
        return {
          results,
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: results.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async run() {
        const res = sqlite.query(sql).run(...(params as []));
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: res.changes,
            last_row_id: Number(res.lastInsertRowid),
            changed_db: res.changes > 0,
            changes: res.changes,
          },
        };
      },
      async raw() {
        return [];
      },
    };
    return stmt as unknown as D1PreparedStatement;
  }

  return {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(statements: D1PreparedStatement[]) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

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

describe("Cloudflare Worker (D1WorkspaceStore + ModalWorkspaceRuntime + worker.ts)", () => {
  test("ModalWorkspaceRuntime create/pause/resume/terminate + AES-GCM master key sealing", async () => {
    const calls: Array<{ path: string; auth: string | null; body: Record<string, unknown> }> = [];
    let createdMasterKey = "";

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const auth = new Headers(init?.headers).get("authorization");
      calls.push({ path: url.pathname, auth, body });

      if (url.pathname === "/create") {
        createdMasterKey = String(body.masterKey);
        return Response.json({
          sandboxId: "sb-1",
          connectUrl: "https://sb-1.modal.host",
          connectToken: "ct-1",
          hostToken: "ht-1",
        });
      }
      if (url.pathname === "/pause") {
        expect(body.sandboxId).toBe("sb-1");
        return Response.json({ snapshotImageId: "im-snap-1" });
      }
      if (url.pathname === "/resume") {
        expect(body.masterKey).toBe(createdMasterKey);
        expect(body.snapshotImageId).toBe("im-snap-1");
        return Response.json({
          sandboxId: "sb-2",
          connectUrl: "https://sb-2.modal.host",
          connectToken: "ct-2",
          hostToken: "ht-1",
        });
      }
      if (url.pathname === "/terminate") {
        expect(["sb-2", "sb-stale"]).toContain(String(body.sandboxId));
        return Response.json({ ok: true });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const runtime = new ModalWorkspaceRuntime({
      controlUrl: "https://modal-control.example.com",
      controlSecret: "ctrl-secret",
      wrapSecret: "c".repeat(64),
      fetchImpl: mockFetch,
    });

    const created = await runtime.create("ws1234567890abcd");
    expect(createdMasterKey.length).toBe(64);
    expect(created.upstream).toEqual({
      baseUrl: "https://sb-1.modal.host",
      hostToken: "ht-1",
      queryParams: { _modal_connect_token: "ct-1" },
    });
    expect(calls[0]?.auth).toBe("Bearer ctrl-secret");

    const paused = await runtime.pause("ws1234567890abcd", created.runtimeState);
    expect(runtime.resolveUpstream(paused.runtimeState, "ht-1")).toBeNull();

    const resumed = await runtime.resume("ws1234567890abcd", paused.runtimeState);
    expect(resumed.upstream).toEqual({
      baseUrl: "https://sb-2.modal.host",
      hostToken: "ht-1",
      queryParams: { _modal_connect_token: "ct-2" },
    });

    // P0-3: runtime.resume() must NOT pre-CAS /terminate older sandboxes; WorkspaceManager terminates
    // superseded sandboxes only after the D1 CAS commits.
    const replaced = await runtime.resume("ws1234567890abcd", resumed.runtimeState);
    expect(replaced.upstream.baseUrl).toBe("https://sb-2.modal.host");
    const staleState = JSON.stringify({
      ...JSON.parse(resumed.runtimeState),
      sandboxId: "sb-stale",
    });
    await runtime.resume("ws1234567890abcd", staleState);
    expect(
      calls.some((c) => c.path === "/terminate" && c.body.sandboxId === "sb-stale"),
    ).toBe(false);

    await runtime.destroy("ws1234567890abcd", resumed.runtimeState);
    expect(calls.map((c) => c.path)).toEqual([
      "/create",
      "/pause",
      "/resume",
      "/resume",
      "/resume",
      "/terminate",
    ]);
  });

  test("D1WorkspaceStore atomic transitions and full Worker fetch + scheduled", async () => {
    const db = createFakeD1();
    const store = new D1WorkspaceStore(db);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.origin === "https://modal-control.test") {
        if (url.pathname === "/create") {
          return Response.json({
            sandboxId: "sb-worker-1",
            connectUrl: "https://sandbox.test",
            connectToken: "ct-w1",
            hostToken: "ht-w1",
          });
        }
        return Response.json({ ok: true });
      }
      if (url.origin === "https://sandbox.test" && url.pathname === "/sectors") {
        expect(url.searchParams.get("_modal_connect_token")).toBe("ct-w1");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ht-w1");
        return Response.json([{ id: 1, name: "Modal Paper" }]);
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const waited: Promise<unknown>[] = [];
      const ctx = {
        waitUntil(p: Promise<unknown>) {
          waited.push(p);
        },
        passThroughOnException() {},
      } as unknown as ExecutionContext;

      const env: WorkerEnv = {
        DB: db,
        ASSETS: {
          async fetch(req: Request) {
            const p = new URL(req.url).pathname;
            if (p === "/index.html") {
              return new Response("<html>EDGE SHELL</html>", {
                headers: { "content-type": "text/html" },
              });
            }
            return new Response("asset-bytes", {
              headers: { "content-type": "application/javascript" },
            });
          },
        },
        BRAND_DOMAIN: "agentixverse.tech",
        MODAL_CONTROL_URL: "https://modal-control.test",
        MODAL_CONTROL_SECRET: "secret",
        WORKSPACE_KEY_WRAP_SECRET: "d".repeat(64),
      };

      // Unauthenticated HTML gets landing page with agentixverse.tech
      const landing = await worker.fetch(
        new Request("https://agentixverse.tech/", { headers: { Accept: "text/html" } }),
        env,
        ctx,
      );
      expect(landing.status).toBe(200);
      expect(await landing.text()).toContain("agentixverse.tech");

      // Register + challenge + session
      const profile = await makeProfile();
      const regRes = await worker.fetch(
        new Request("https://agentixverse.tech/provision/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "cf@example.com",
            publicKeyJwk: profile.publicKeyJwk,
            alphaConsent: true,
          }),
        }),
        env,
        ctx,
      );
      expect(regRes.status).toBe(201);
      const reg = (await regRes.json()) as { workspaceId: string };

      const chRes = await worker.fetch(
        new Request("https://agentixverse.tech/provision/challenge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicKeyJwk: profile.publicKeyJwk }),
        }),
        env,
        ctx,
      );
      const ch = (await chRes.json()) as { challengeId: string; nonceB64: string };
      const sigBuf = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        profile.privateKey,
        new Uint8Array(base64ToBytes(ch.nonceB64)),
      );
      const sessRes = await worker.fetch(
        new Request("https://agentixverse.tech/provision/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challengeId: ch.challengeId,
            signatureB64: bytesToBase64(new Uint8Array(sigBuf)),
          }),
        }),
        env,
        ctx,
      );
      expect(sessRes.status).toBe(200);
      const cookie = sessRes.headers.get("set-cookie")!.split(";")[0]!;

      // Authenticated API call proxies to Modal sandbox with _modal_connect_token + host_token
      const sectorsRes = await worker.fetch(
        new Request("https://agentixverse.tech/sectors", {
          headers: { Cookie: cookie, Accept: "application/json" },
        }),
        env,
        ctx,
      );
      expect(sectorsRes.status).toBe(200);
      expect(await sectorsRes.json()).toEqual([{ id: 1, name: "Modal Paper" }]);

      // Atomic transition check on D1WorkspaceStore
      expect(await store.transitionWorkspaceState(reg.workspaceId, ["asleep"], "waking")).toBe(false);
      expect(await store.transitionWorkspaceState(reg.workspaceId, ["awake"], "asleep")).toBe(true);

      // Same email on a second browser/sandbox records cleanly and survives workspace expiry deletion
      const profile2 = await makeProfile();
      const regRes2 = await worker.fetch(
        new Request("https://agentixverse.tech/provision/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "CF@Example.com",
            publicKeyJwk: profile2.publicKeyJwk,
            alphaConsent: true,
          }),
        }),
        env,
        ctx,
      );
      expect(regRes2.status).toBe(201);
      const reg2 = (await regRes2.json()) as { workspaceId: string };
      expect(reg2.workspaceId).not.toBe(reg.workspaceId);

      // Delete first workspace (as reapExpired does after 3 days): email lead stays in signups
      await store.deleteWorkspace(reg.workspaceId);
      expect(await store.getWorkspaceById(reg.workspaceId)).toBeNull();
      const signupRows = await db
        .prepare("SELECT email, workspace_id FROM signups ORDER BY id ASC")
        .all<{ email: string; workspace_id: string }>();
      expect(signupRows.results).toEqual([
        { email: "cf@example.com", workspace_id: reg.workspaceId },
        { email: "cf@example.com", workspace_id: reg2.workspaceId },
      ]);

      // Scheduled cron reconciles cleanly
      await worker.scheduled({} as ScheduledController, env, ctx);
      await Promise.all(waited);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("D1WorkspaceStore epoch + opId fencing rejects stale transitions", async () => {
    const db = createFakeD1();
    const store = new D1WorkspaceStore(db);

    await store.insertWorkspace({
      id: "ws-fence-1",
      email: "fence@example.com",
      publicKeyJwk: '{"crv":"P-256","kty":"EC","x":"a","y":"b"}',
      state: "asleep",
      runtimeState: '{"storageVersion":1,"sandboxId":null,"connectUrl":null,"connectToken":null,"snapshotImageId":"im-1","sealedMasterKey":"v1.a.b"}',
      hostToken: "ht-old",
      createdAt: 100,
      expiresAt: 999_999,
      lastActiveAt: 100,
      startedAt: 100,
      epoch: 1,
      opId: null,
      leaseUntil: null,
    });

    // Claim waking at epoch 1 -> 2
    const claimed = await store.transitionWorkspaceState(
      "ws-fence-1",
      ["asleep"],
      "waking",
      { opId: "op-1", leaseUntil: 5000 },
      { expectedEpoch: 1 },
    );
    expect(claimed).toBe(true);

    // Stale epoch 1 MUST fail
    const stale = await store.transitionWorkspaceState(
      "ws-fence-1",
      ["waking"],
      "awake",
      { hostToken: "ht-stale" },
      { expectedEpoch: 1, expectedOpId: "op-1" },
    );
    expect(stale).toBe(false);

    // Wrong opId at epoch 2 MUST fail
    const wrongOp = await store.transitionWorkspaceState(
      "ws-fence-1",
      ["waking"],
      "awake",
      { hostToken: "ht-wrong" },
      { expectedEpoch: 2, expectedOpId: "op-other" },
    );
    expect(wrongOp).toBe(false);

    // Correct epoch 2 + opId succeeds -> epoch 3
    const ok = await store.transitionWorkspaceState(
      "ws-fence-1",
      ["waking"],
      "awake",
      { hostToken: "ht-new", opId: null, leaseUntil: null },
      { expectedEpoch: 2, expectedOpId: "op-1" },
    );
    expect(ok).toBe(true);

    const row = await store.getWorkspaceById("ws-fence-1");
    expect(row?.state).toBe("awake");
    expect(row?.epoch).toBe(3);
    expect(row?.hostToken).toBe("ht-new");
    expect(row?.opId).toBeNull();
  });

  test("ModalWorkspaceRuntime dual-reads v1/v2 state, rejects unknown version, fails missing checkpoint, and redacts errors", async () => {
    // Legacy v1 (no storageVersion field) parses cleanly as storageVersion: 1
    const v1 = parseModalRuntimeState(
      JSON.stringify({
        sandboxId: "sb-legacy",
        connectUrl: "https://sb-legacy.modal.host",
        connectToken: "ct-legacy",
        snapshotImageId: "im-legacy",
        sealedMasterKey: "v1.abc.def",
      }),
    );
    expect(v1?.storageVersion).toBe(1);
    expect(v1?.snapshotImageId).toBe("im-legacy");

    // v2 state preserves volume/generation/sha256/buildId
    const v2 = parseModalRuntimeState(
      JSON.stringify({
        storageVersion: 2,
        sandboxId: null,
        connectUrl: null,
        connectToken: null,
        snapshotImageId: "im-legacy",
        sealedMasterKey: "v1.abc.def",
        volumeName: "agentix-ws-1",
        generationId: "gen-0001",
        sha256: "deadbeef",
        buildId: "b-42",
      }),
    );
    expect(v2?.storageVersion).toBe(2);
    expect(v2?.volumeName).toBe("agentix-ws-1");
    expect(v2?.generationId).toBe("gen-0001");
    expect(v2?.sha256).toBe("deadbeef");
    expect(v2?.buildId).toBe("b-42");

    // Unknown storageVersion is rejected (returns null)
    const unknown = parseModalRuntimeState(
      JSON.stringify({
        storageVersion: 99,
        sealedMasterKey: "v1.abc.def",
      }),
    );
    expect(unknown).toBeNull();

    // Missing checkpoint identifier on /pause MUST throw (no silent fallback)
    const runtimeMissingCheckpoint = new ModalWorkspaceRuntime({
      controlUrl: "https://modal-control.example.com",
      controlSecret: "super-secret-ctrl",
      wrapSecret: "c".repeat(64),
      fetchImpl: (async () => Response.json({ ok: true })) as typeof fetch,
    });
    await expect(
      runtimeMissingCheckpoint.pause(
        "ws-1",
        JSON.stringify({
          storageVersion: 1,
          sandboxId: "sb-1",
          connectUrl: "https://sb-1.modal.host",
          connectToken: "ct-1",
          snapshotImageId: "im-old",
          sealedMasterKey: "v1.abc.def",
        }),
      ),
    ).rejects.toThrow("missing checkpoint identifier");

    // Control-plane error redacts raw startup logs and secrets
    const runtimeError = new ModalWorkspaceRuntime({
      controlUrl: "https://secret-control.example.com",
      controlSecret: "super-secret-ctrl",
      wrapSecret: "c".repeat(64),
      fetchImpl: (async () =>
        Response.json(
          { detail: "host.log tail: AGENTIX_MASTER_KEY=leaked-key-123" },
          { status: 500 },
        )) as typeof fetch,
    });
    try {
      await runtimeError.create("ws-redact");
      expect.unreachable("expected create to throw");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toContain("leaked-key-123");
      expect(msg).not.toContain("host.log");
      expect(msg).not.toContain("secret-control.example.com");
      expect(msg).toContain("HTTP 500");
    }
  });

  test("0003_lifecycle_fencing.sql preserves pre-existing legacy v1 D1 rows cleanly", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    for (const file of ["0001_init.sql", "0002_signups.sql"]) {
      sqlite.exec(readFileSync(join(import.meta.dir, "../migrations", file), "utf8"));
    }

    // Insert a legacy v1 row BEFORE 0003_lifecycle_fencing.sql is applied
    sqlite
      .query(
        `INSERT INTO workspaces(id, email, public_key_jwk, state, runtime_state, host_token, created_at, expires_at, last_active_at, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ws-legacy-1",
        "legacy@example.com",
        '{"crv":"P-256","kty":"EC","x":"x","y":"y"}',
        "asleep",
        JSON.stringify({
          sandboxId: null,
          connectUrl: null,
          connectToken: null,
          snapshotImageId: "im-legacy-snap",
          sealedMasterKey: "v1.abc.def",
        }),
        "ht-legacy",
        10,
        999_999,
        10,
        10,
      );

    // Apply 0003_lifecycle_fencing.sql on top of existing data
    sqlite.exec(
      readFileSync(join(import.meta.dir, "../migrations/0003_lifecycle_fencing.sql"), "utf8"),
    );

    const row = sqlite
      .query<
        { id: string; epoch: number; op_id: string | null; lease_until: number | null; runtime_state: string },
        [string]
      >(`SELECT id, epoch, op_id, lease_until, runtime_state FROM workspaces WHERE id = ?`)
      .get("ws-legacy-1");

    expect(row).not.toBeNull();
    expect(row?.epoch).toBe(1);
    expect(row?.op_id).toBeNull();
    expect(row?.lease_until).toBeNull();

    const parsed = parseModalRuntimeState(row!.runtime_state);
    expect(parsed?.storageVersion).toBe(1);
    expect(parsed?.snapshotImageId).toBe("im-legacy-snap");
  });

  test("ModalWorkspaceRuntime M2 v2 Volume pause/resume round-trip, v1->v2 cutover, and sleeping /purge", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ path: url.pathname, body });

      if (url.pathname === "/create") {
        return Response.json({
          sandboxId: "sb-v2-1",
          connectUrl: "https://sb-v2-1.modal.host",
          connectToken: "ct-1",
          hostToken: "ht-1",
          buildId: "build-1",
          volumeName: "agentix-ws-ws-v2",
        });
      }
      if (url.pathname === "/pause") {
        return Response.json({
          storageVersion: 2,
          volumeName: "agentix-ws-ws-v2",
          generationId: "gen-0001",
          sha256: "abc123sha",
          buildId: "build-1",
        });
      }
      if (url.pathname === "/resume") {
        if (body.generationId === "gen-0001") {
          expect(body.volumeName).toBe("agentix-ws-ws-v2");
          expect(body.sha256).toBe("abc123sha");
          return Response.json({
            sandboxId: "sb-v2-2",
            connectUrl: "https://sb-v2-2.modal.host",
            connectToken: "ct-2",
            hostToken: "ht-2",
            buildId: "build-2",
            storageVersion: 2,
            volumeName: "agentix-ws-ws-v2",
            generationId: "gen-0001",
            sha256: "abc123sha",
          });
        }
        // Legacy v1 -> v2 cutover
        if (body.snapshotImageId === "im-legacy-1" && !body.generationId) {
          return Response.json({
            sandboxId: "sb-cutover-1",
            connectUrl: "https://sb-cutover-1.modal.host",
            connectToken: "ct-cut",
            hostToken: "ht-cut",
            buildId: "build-2",
            storageVersion: 2,
            volumeName: "agentix-ws-ws-legacy",
            generationId: "gen-migrated-1",
            sha256: "migrated-sha",
          });
        }
      }
      if (url.pathname === "/purge") {
        return Response.json({ ok: true });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const runtime = new ModalWorkspaceRuntime({
      controlUrl: "https://modal-control.example.com",
      controlSecret: "ctrl-secret",
      wrapSecret: "c".repeat(64),
      fetchImpl: mockFetch,
    });

    // 1. v2 Volume create -> pause -> resume round-trip
    const created = await runtime.create("ws-v2");
    expect(created.buildId).toBe("build-1");

    const paused = await runtime.pause("ws-v2", created.runtimeState);
    const parsedPaused = parseModalRuntimeState(paused.runtimeState);
    expect(parsedPaused?.storageVersion).toBe(2);
    expect(parsedPaused?.volumeName).toBe("agentix-ws-ws-v2");
    expect(parsedPaused?.generationId).toBe("gen-0001");
    expect(parsedPaused?.sha256).toBe("abc123sha");

    const resumed = await runtime.resume("ws-v2", paused.runtimeState);
    expect(resumed.buildId).toBe("build-2");
    const parsedResumed = parseModalRuntimeState(resumed.runtimeState);
    expect(parsedResumed?.storageVersion).toBe(2);
    expect(parsedResumed?.generationId).toBe("gen-0001");
    expect(parsedResumed?.buildId).toBe("build-2");

    // 2. Legacy v1 -> v2 cutover preserves snapshotImageId alongside new v2 fields
    const legacyState = JSON.stringify({
      sandboxId: null,
      connectUrl: null,
      connectToken: null,
      snapshotImageId: "im-legacy-1",
      sealedMasterKey: parsedPaused!.sealedMasterKey,
    });
    const cutover = await runtime.resume("ws-legacy", legacyState);
    const parsedCutover = parseModalRuntimeState(cutover.runtimeState);
    expect(parsedCutover?.storageVersion).toBe(2);
    expect(parsedCutover?.generationId).toBe("gen-migrated-1");
    expect(parsedCutover?.snapshotImageId).toBe("im-legacy-1");

    // 3. Sleeping workspace /purge MUST call /purge with volumeName even when sandboxId is null
    await runtime.purge("ws-v2", paused.runtimeState);
    const purgeCall = calls.find((c) => c.path === "/purge");
    expect(purgeCall).toBeDefined();
    expect(purgeCall?.body.workspaceId).toBe("ws-v2");
    expect(purgeCall?.body.sandboxId).toBeNull();
    expect(purgeCall?.body.volumeName).toBe("agentix-ws-ws-v2");

    // 4. Failed legacy v1 -> v2 cutover retains original snapshotImageId & asleep state in D1
    const db = createFakeD1();
    const store = new D1WorkspaceStore(db);
    await store.insertWorkspace({
      id: "ws-v1-fail",
      email: "v1fail@example.com",
      publicKeyJwk: '{"crv":"P-256","kty":"EC","x":"a","y":"b"}',
      state: "asleep",
      runtimeState: legacyState,
      hostToken: "ht-old",
      createdAt: 100,
      expiresAt: 999_999,
      lastActiveAt: 100,
      startedAt: 100,
      epoch: 1,
      opId: null,
      leaseUntil: null,
    });
    const failingRuntime = new ModalWorkspaceRuntime({
      controlUrl: "https://modal-control.example.com",
      controlSecret: "ctrl-secret",
      wrapSecret: "c".repeat(64),
      fetchImpl: (async () => new Response("cutover failed", { status: 500 })) as typeof fetch,
    });
    const { WorkspaceManager } = await import("../../../packages/demo-provisioner/src/core/manager");
    const mgr = new WorkspaceManager({
      store,
      runtime: failingRuntime,
      now: () => 500,
      log: () => {},
    });
    const wsBefore = (await store.getWorkspaceById("ws-v1-fail"))!;
    await expect(mgr.ensureRunning(wsBefore)).rejects.toThrow("HTTP 500");
    const wsAfter = (await store.getWorkspaceById("ws-v1-fail"))!;
    expect(wsAfter.state).toBe("asleep");
    expect(parseModalRuntimeState(wsAfter.runtimeState)?.snapshotImageId).toBe("im-legacy-1");
  });

  test("P1-1, P0-2, P0-3: pause sends masterKey, inspect calls /inspect, resume does NOT pre-CAS /terminate", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    let createdMasterKey = "";

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ path: url.pathname, body });

      if (url.pathname === "/create") {
        createdMasterKey = String(body.masterKey);
        return Response.json({
          sandboxId: "sb-a",
          connectUrl: "https://sb-a.modal.host",
          connectToken: "ct-a",
          hostToken: "ht-a",
          volumeName: "agentix-ws-ws-safe",
        });
      }
      if (url.pathname === "/inspect") {
        return Response.json({ alive: true, exitCode: null });
      }
      if (url.pathname === "/pause") {
        return Response.json({
          storageVersion: 2,
          volumeName: "agentix-ws-ws-safe",
          generationId: "gen-1",
          sha256: "sha-1",
        });
      }
      if (url.pathname === "/resume") {
        return Response.json({
          sandboxId: "sb-b",
          connectUrl: "https://sb-b.modal.host",
          connectToken: "ct-b",
          hostToken: "ht-b",
          storageVersion: 2,
          volumeName: "agentix-ws-ws-safe",
          generationId: "gen-1",
          sha256: "sha-1",
        });
      }
      if (url.pathname === "/terminate") {
        return Response.json({ ok: true });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const runtime = new ModalWorkspaceRuntime({
      controlUrl: "https://modal-control.example.com",
      controlSecret: "ctrl-secret",
      wrapSecret: "c".repeat(64),
      fetchImpl: mockFetch,
    });

    const created = await runtime.create("ws-safe");

    // P0-2: inspect checks sandbox liveness via POST /inspect
    expect(typeof runtime.inspect).toBe("function");
    const inspected = await runtime.inspect!("ws-safe", created.runtimeState);
    expect(inspected).toEqual({ alive: true });
    expect(calls.find((c) => c.path === "/inspect")?.body).toEqual({ sandboxId: "sb-a" });

    // P1-1: pause sends unsealed masterKey so Modal can restart host if export fails
    await runtime.pause("ws-safe", created.runtimeState);
    const pauseCall = calls.find((c) => c.path === "/pause");
    expect(pauseCall?.body.masterKey).toBe(createdMasterKey);

    // P0-3: resume MUST NOT call /terminate before manager D1 CAS commits
    calls.length = 0;
    await runtime.resume("ws-safe", created.runtimeState);
    expect(calls.map((c) => c.path)).toEqual(["/resume"]);
  });
});
