import type { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Capability } from "../capabilities/report";
import type { HostState } from "../lifecycle/machines";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { listReleases } from "../threads/releases";
import { Refusal } from "../tradespace/errors";
import * as orbs from "../tradespace/orbs";
import * as sectors from "../tradespace/sectors";

export type Status = { state: HostState; port: number | null; bootId: number | null; previous: string };

const json = (body: unknown, status = 200) => Response.json(body, { status });

// Commands, not row shapes. strictObject refuses unknown keys, so an orb update carrying
// sector_id is an error rather than a move to someone else's sector (05 F01).
const text = z.string().trim().min(1).max(200);
const commandId = z.string().min(8).max(200);
const CreateSector = z.strictObject({ command_id: commandId, name: text, mode: z.enum(["paper", "live"]) });
const UpdateSector = z.strictObject({ name: text.optional(), scout_on: z.boolean().optional() });
const CreateOrb = z.strictObject({
  command_id: commandId,
  sector_id: z.number().int().positive(),
  name: text,
  context: z.string().max(20_000).optional(),
  network: text,
  extensions: z.array(text).max(20).optional(),
});
const UpdateOrb = z.strictObject({ name: text.optional(), context: z.string().max(20_000).optional() });
const Attach = z.strictObject({ thread: text });

export type Api = {
  port: number;
  token: string;
  status: () => Status;
  capabilities: () => Record<string, Capability>;
  db: () => Database | null;
  sandboxes: () => unknown;
  balances: (orbId: number) => Promise<unknown>;
  /** Called after a new orb commits. A crash in between is covered by boot recovery. */
  onOrbCreated: (orbId: number) => Promise<void>;
};

function authorized(req: Request, token: string): boolean {
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

// Only ever on loopback. Reads work once the database is open; anything that changes the
// tradespace waits for the door.
export function serve(api: Api) {
  async function route(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url);
    const method = req.method;

    if (method === "GET") {
      if (pathname === "/health") return json(api.status());
      if (pathname === "/ready") {
        const s = api.status();
        return json({ ready: s.state === "open", state: s.state }, s.state === "open" ? 200 : 503);
      }
      if (pathname === "/capabilities") return json(api.capabilities());
    }

    if (!authorized(req, api.token)) return json({ error: "a valid token is required" }, 401);
    const db = api.db();
    if (!db) return json({ error: "the database isn't open" }, 503);
    const body = async <T>(schema: z.ZodType<T>) => {
      const parsed = schema.safeParse(await req.json().catch(() => undefined));
      if (!parsed.success) throw new Refusal(400, z.prettifyError(parsed.error));
      return parsed.data;
    };

    const parts = pathname.split("/").filter(Boolean);
    const num = (s: string | undefined) => {
      const n = Number(s);
      if (!Number.isInteger(n) || n <= 0) throw new Refusal(404, `no such id ${s}`);
      return n;
    };

    if (method !== "GET") {
      const state = api.status().state;
      if (state !== "open") return json({ error: `the host is ${state}` }, 503);
    }

    switch (`${method} /${parts[0] ?? ""}${parts[1] ? "/:id" : ""}${parts[2] ? `/${parts[2]}` : ""}${parts[3] ? "/:sub" : ""}`) {
      case "GET /threads":
        return json(
          listReleases(db).map((r) => ({
            hash: r.hash,
            name: r.name,
            version: r.version,
            state: r.state,
            trusted_by: r.trusted_by,
            scan: r.scan,
            kind: r.manifest.network ? "network" : r.manifest.requires ? "extension" : "data",
          }))
        );
      case "GET /sandboxes":
        return json(api.sandboxes());
      case "GET /orbs/:id/balances":
        return json(await api.balances(orbs.getOrb(db, num(parts[1])).id));
      case "GET /sectors":
        return json(sectors.listSectors(db));
      case "POST /sectors":
        return json(sectors.createSector(db, await body(CreateSector)), 201);
      case "GET /sectors/:id":
        return json(sectors.getSector(db, num(parts[1])));
      case "PATCH /sectors/:id":
        return json(sectors.updateSector(db, num(parts[1]), await body(UpdateSector)));
      case "POST /sectors/:id/archive":
        return json(sectors.archiveSector(db, num(parts[1])));
      case "GET /sectors/:id/orbs":
        return json(orbs.listOrbs(db, sectors.getSector(db, num(parts[1])).id));
      case "POST /orbs": {
        const orb = orbs.createOrb(db, await body(CreateOrb));
        if (orb.state === "created") await api.onOrbCreated(orb.id);
        return json(orb, 201);
      }
      case "GET /orbs/:id":
        return json(orbs.getOrb(db, num(parts[1])));
      case "PATCH /orbs/:id":
        return json(orbs.updateOrb(db, num(parts[1]), await body(UpdateOrb)));
      case "POST /orbs/:id/connect": {
        // Automatic retries give up eventually. This asks again, and it is safe to repeat.
        const orb = orbs.getOrb(db, num(parts[1]));
        if (orb.state === "created") await api.onOrbCreated(orb.id);
        return json(orb);
      }
      case "POST /orbs/:id/archive":
        return json(orbs.archiveOrb(db, num(parts[1])));
      case "POST /orbs/:id/threads":
        return json(orbs.attachExtension(db, num(parts[1]), (await body(Attach)).thread));
      case "DELETE /orbs/:id/threads/:sub":
        return json(orbs.detachExtension(db, num(parts[1]), num(parts[3])));
      default:
        return json({ error: "not found" }, 404);
    }
  }

  return Bun.serve({
    hostname: "127.0.0.1",
    port: api.port,
    async fetch(req) {
      try {
        return await route(req);
      } catch (error) {
        if (error instanceof Refusal) return json({ error: error.message }, error.status);
        if (error instanceof ThreadUnavailable) return json({ error: error.message }, 502);
        console.error(error);
        return json({ error: "internal error" }, 500);
      }
    },
  });
}
