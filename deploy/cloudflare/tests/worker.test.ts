import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  base64ToBytes,
  bytesToBase64,
  type EcP256PublicJwk,
} from "../../../packages/demo-provisioner/src/core/crypto";
import { ModalWorkspaceRuntime } from "../src/runtime-modal";
import { D1WorkspaceStore } from "../src/store-d1";
import worker, { type WorkerEnv } from "../src/worker";

/** Minimal D1Database fake backed by in-memory bun:sqlite for deterministic tests. */
function createFakeD1(): D1Database {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const migration = readFileSync(
    join(import.meta.dir, "../migrations/0001_init.sql"),
    "utf8",
  );
  sqlite.exec(migration);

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
        expect(body.sandboxId).toBe("sb-2");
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

    await runtime.destroy("ws1234567890abcd", resumed.runtimeState);
    expect(calls.map((c) => c.path)).toEqual(["/create", "/pause", "/resume", "/terminate"]);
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

      // Scheduled cron reconciles cleanly
      await worker.scheduled({} as ScheduledController, env, ctx);
      await Promise.all(waited);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
