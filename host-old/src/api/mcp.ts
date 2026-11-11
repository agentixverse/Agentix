/**
 * The endpoint for an outside assistant, such as a desktop app (docs/reference/threads/gateway.mdx#outside-assistants).
 * The official server speaks MCP, both eras and the listen stream's rules; here is only what is
 * Agentix's: who may connect, what they see, what they may spend, and what the bus feeds them.
 * The list is the agents' own (agents/reads.ts), so an agent and a client can't see different things.
 */
import { createMcpHandler, hostHeaderValidationResponse, InMemoryServerEventBus, localhostAllowedHostnames, localhostAllowedOrigins, McpServer, originValidationResponse, type McpRequestContext } from "@modelcontextprotocol/server";
import type { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { rows } from "@agentix/kernel";
import { readSurface, sources, type ReadEntry, type Reader } from "../agents/reads";
import type { Bus } from "../infrastructure/bus";
import { raiseFromAssistant } from "../reflex/adjustments";
import { ThreadSaysNo, type Sandboxes } from "../sandbox/sandboxes";
import { argumentsOf, expand, matches, type Read } from "../threads/gateway";
import { KillRefused } from "../trading/kills";
import { type AssetList, assetsSubject } from "../modes/assets";

/** My numbers, to check against a real venue at 3.4. */
export const READS_PER_MINUTE = 60;
export const MOST_STREAMS = 8;
/** A client this far behind is dropped: it can reconnect, and nothing is held for it. */
export const MOST_QUEUED_UPDATES = 1000;
const MINUTE_MS = 60_000;
/** Where an update's own data travels, so a client that knows it needn't read the venue again. */
export const BODY_META = "agentix/body";
const BY = { kind: "assistant" as const };

export type Wanted = { assets: AssetList; interval: string; quotes?: boolean };
type Orb = { id: number; sector_id: number };
type Deps = { token: string; db: () => Database | null; sandboxes: Pick<Sandboxes, "read" | "get">; bus: () => Bus | null; onWantedChanged: () => void; readsPerMinute?: number };

// A read's address when it has to name its orb and thread, as a resource does: `<scheme>://x` is `agentix://orb/<orb>/<thread>/<scheme>/x`.
export const toResource = (orb: number, thread: string, uri: string) => `agentix://orb/${orb}/${thread}/${uri.replace("://", "/")}`;
export function fromResource(resource: string): { orb: number; thread: string; uri: string } | null {
  const m = /^agentix:\/\/orb\/(\d+)\/([a-z0-9-]+)\/([a-z][a-z0-9+.-]*)\/?(.*)$/.exec(resource);
  return m ? { orb: Number(m[1]), thread: m[2]!, uri: `${m[3]}://${m[4]}` } : null;
}


/** The bus subject that carries what this read would answer, if any does. */
export function subjectOf(thread: string, orb: number, uri: string): { subject: string; wanted?: Wanted | { assets: AssetList; quotes: true } } | null {
  const [path, query] = uri.split("?") as [string, string | undefined];
  if (path === "statement://orb") return { subject: `statement.${orb}` };
  const topic = /^data:\/\/([a-z0-9-]+)$/.exec(path);
  if (topic) return { subject: `data.${thread}.${topic[1]}` };
  const market = /^market:\/\/(.+)\/(ohlc|quote)$/.exec(path);
  if (!market) return null;
  // A list travels as path parts: reading the parts is reading the address, not a name.
  const assets = market[1]!.split("/").map(decodeURIComponent);
  if (market[2] === "quote") return { subject: `market.${thread}.${assetsSubject(assets)}.quote`, wanted: { assets, quotes: true } };
  const interval = new URLSearchParams(query ?? "").get("interval");
  return interval ? { subject: `market.${thread}.${assetsSubject(assets)}.bar.${interval}`, wanted: { assets, interval } } : null;
}

/** Drops a client that stopped reading, rather than holding what it hasn't read for ever. */
export function guarded(upstream: ReadableStream<Uint8Array>, onEnd: () => void, most = MOST_QUEUED_UPDATES): ReadableStream<Uint8Array> {
  const reader = upstream.getReader();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    onEnd();
    void reader.cancel().catch(() => {});
  };
  return new ReadableStream<Uint8Array>({
    start(c) {
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || ended) break;
            c.enqueue(value);
            if ((c.desiredSize ?? 0) < -most) {
              c.error(new Error("too far behind"));
              break;
            }
          }
          if (!ended) c.close();
        } catch {
          // it has gone, which is all this needs to know
        } finally {
          end();
        }
      })();
    },
    cancel: end,
  });
}

export function createMcpEndpoint(deps: Deps) {
  const budget = deps.readsPerMinute ?? READS_PER_MINUTE;
  const spent = new Map<string, number[]>();
  /** How long until this thread can be read again, or null with the read spent. Spent before the thread is touched. */
  function spend(thread: string): number | null {
    const now = Date.now();
    const recent = (spent.get(thread) ?? []).filter((at) => now - at < MINUTE_MS);
    if (recent.length >= budget) {
      spent.set(thread, recent);
      return recent[0]! + MINUTE_MS - now;
    }
    spent.set(thread, [...recent, now]);
    return null;
  }

  const allOrbs = (d: Database): Orb[] => rows(z.object({ id: z.number(), sector_id: z.number() }), d.query("SELECT id, sector_id FROM orbs WHERE state != 'archived' ORDER BY id").all());
  const who = (orb: Orb): Reader => ({ by: BY, sectorId: orb.sector_id, orbId: orb.id });
  const surface = (orb: Orb) => readSurface(deps, who(orb));

  // ── what is listened to ──────────────────────────────
  const events = new InMemoryServerEventBus();
  const listening = new Map<string, { count: number; off: () => void; thread: string; wanted?: Wanted | { assets: AssetList; quotes: true } }>();

  /** A resource this orb really offers, with the bus subject that carries it. What has none can't be listened to. */
  function listenable(resource: string) {
    const d = deps.db();
    const at = fromResource(resource);
    if (!d || !at) return null;
    const orb = allOrbs(d).find((o) => o.id === at.orb);
    if (!orb) return null;
    const source = sources(d, who(orb)).find((s) => s.scope.thread === at.thread && s.reads.some((r) => matches(r.template, at.uri)));
    const carried = source && subjectOf(at.thread, orb.id, at.uri);
    return source && carried ? { ...carried, scope: source.scope, thread: at.thread } : null;
  }

  function retain(resources: string[]) {
    let changed = false;
    for (const resource of resources) {
      const had = listening.get(resource);
      if (had) {
        had.count++;
        continue;
      }
      const found = listenable(resource);
      const bus = deps.bus();
      if (!found || !bus) continue;
      // Threads hear what is wanted only while their sandbox is up.
      void deps.sandboxes.get(found.scope).catch(() => {});
      const off = bus.subscribe(found.subject, (m) => events.publish({ kind: "resource_updated", uri: resource, params: { _meta: { [BODY_META]: m.body } } }), `mcp:${resource}`);
      listening.set(resource, { count: 1, off, thread: found.thread, ...(found.wanted ? { wanted: found.wanted } : {}) });
      changed = true;
    }
    if (changed) deps.onWantedChanged();
  }

  function release(resources: string[]) {
    let changed = false;
    for (const resource of resources) {
      const had = listening.get(resource);
      if (!had || --had.count > 0) continue;
      had.off();
      listening.delete(resource);
      changed = true;
    }
    if (changed) deps.onWantedChanged();
  }

  // ── what each request sees ───────────────────────────
  const refusal = (message: string, why?: Record<string, unknown>) => ({ content: [{ type: "text" as const, text: message }], ...(why ? { structuredContent: why } : {}), isError: true });
  const answer = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: z.record(z.string(), z.unknown()).parse(data) });

  /** One read, on one orb, by name. Refused by name, and over budget before anything is asked. */
  async function runRead(entry: ReadEntry, args: Record<string, unknown>) {
    if (entry.read) {
      const wait = spend(entry.thread);
      if (wait !== null) return refusal(`you have read ${entry.thread} ${budget} times this minute`, { kind: "rate_limited", retry_after_ms: wait });
    }
    const parsed = z.strictObject(entry.shape).safeParse(args);
    if (!parsed.success) return refusal(`those aren't this read's arguments: ${parsed.error.message.slice(0, 200)}`);
    const said = await entry.run(parsed.data);
    const failed = z.object({ failed: z.string() }).safeParse(said);
    return failed.success ? refusal(failed.data.failed) : answer(said);
  }

  function factory(ctx: McpRequestContext) {
    const server = new McpServer({ name: "agentix", version: "0" }, { capabilities: { tools: {}, resources: { subscribe: ctx.era === "modern" } } });
    const d = deps.db();
    const orbs = d ? allOrbs(d) : [];
    server.registerTool("agentix_orbs", { description: "Every orb in this tradespace: pass its id as `orb` to any other tool.", inputSchema: z.strictObject({}) }, () => answer({ orbs: d ? rows(z.object({ id: z.number(), name: z.string(), sector_id: z.number(), state: z.string() }), d.query("SELECT id, name, sector_id, state FROM orbs WHERE state != 'archived' ORDER BY id").all()) : [] }));
    server.registerTool(
      "raise_kill",
      {
        description: "Stops new risk on an orb or its whole sector, because something looks wrong. reduce allows only closes; freeze stops everything. It can't be undone from here: only your user can lift it, and they are told.",
        inputSchema: z.strictObject({ orb: z.number().int(), scope: z.enum(["orb", "sector"]), level: z.enum(["reduce", "freeze"]), why: z.string().min(1).max(500) }),
      },
      ({ orb, scope, level, why }) => {
        const now = deps.db();
        const found = now && allOrbs(now).find((o) => o.id === orb);
        if (!now || !found) return refusal(`no orb ${orb}`);
        try {
          return answer({ raised: raiseFromAssistant(now, found.sector_id, { orbId: orb, scope, level, why }) });
        } catch (error) {
          if (error instanceof KillRefused) return refusal(error.message);
          throw error;
        }
      }
    );
    // One tool per read across every orb: the orb is an argument, so the list doesn't grow with orbs.
    const seen = new Set<string>();
    for (const orb of orbs) {
      for (const entry of surface(orb)) {
        if (seen.has(entry.name)) continue;
        seen.add(entry.name);
        server.registerTool(entry.name, { description: entry.description, inputSchema: z.strictObject({ orb: z.number().int().describe("Which orb: see agentix_orbs"), ...entry.shape }) }, async ({ orb: asked, ...args }: Record<string, unknown>) => {
          const now = deps.db();
          const chosen = now && allOrbs(now).find((o) => o.id === asked);
          if (!now || !chosen) return refusal(`no orb ${String(asked)}`);
          const here = surface(chosen).find((e) => e.name === entry.name);
          return here ? runRead(here, args) : refusal(`orb ${chosen.id} has no ${entry.name}`);
        });
      }
    }
    const concrete = (read: Read) => !argumentsOf(read.template).path.length;
    server.server.setRequestHandler("resources/list", () => ({
      resources: orbs.flatMap((orb) => surface(orb).flatMap((e) => (e.read && concrete(e.read) ? [{ uri: toResource(orb.id, e.thread, expand(e.read.template, {})), name: e.name, description: e.description, mimeType: "application/json" }] : []))),
    }));
    server.server.setRequestHandler("resources/templates/list", () => ({
      resourceTemplates: orbs.flatMap((orb) => surface(orb).flatMap((e) => (e.read && !concrete(e.read) ? [{ uriTemplate: toResource(orb.id, e.thread, e.read.template), name: e.name, description: e.description, mimeType: "application/json" }] : []))),
    }));
    server.server.setRequestHandler("resources/read", async ({ params }: { params: { uri: string } }) => {
      const at = fromResource(params.uri);
      const now = deps.db();
      const orb = at && now && allOrbs(now).find((o) => o.id === at.orb);
      if (!at || !orb || !now) throw new Error(`no resource ${params.uri}`);
      const source = sources(now, who(orb)).find((s) => s.scope.thread === at.thread && s.reads.some((r) => matches(r.template, at.uri)));
      if (!source) throw new Error(`orb ${at.orb} has no ${at.thread} read ${at.uri}`);
      const wait = spend(at.thread);
      if (wait !== null) throw new ThreadSaysNo(`you have read ${at.thread} ${budget} times this minute`, "rate_limited", wait);
      const data = await deps.sandboxes.read(source.scope, at.uri);
      return { contents: [{ uri: params.uri, mimeType: "application/json", text: JSON.stringify(data) }] };
    });
    return server;
  }

  const handler = createMcpHandler(factory, { bus: events, maxSubscriptions: MOST_STREAMS });

  function authorized(req: Request) {
    const given = Buffer.from(req.headers.get("authorization") ?? "");
    const want = Buffer.from(`Bearer ${deps.token}`);
    return given.length === want.length && timingSafeEqual(given, want);
  }

  return {
    async fetch(req: Request): Promise<Response> {
      // A web page can't reach this by guessing the port, whatever token it holds.
      const rejected = originValidationResponse(req, localhostAllowedOrigins()) ?? hostHeaderValidationResponse(req, localhostAllowedHostnames());
      if (rejected) return rejected;
      if (!authorized(req)) return Response.json({ error: "this endpoint's own token is required" }, { status: 401 });
      if (!deps.db()) return Response.json({ error: "the database isn't open" }, { status: 503 });
      if (req.method !== "POST") return handler.fetch(req);
      const body = z.object({ method: z.string(), params: z.object({ notifications: z.object({ resourceSubscriptions: z.array(z.string()).optional() }).loose().optional() }).loose().optional() }).loose().safeParse(await req.clone().json().catch(() => null));
      if (!body.success || body.data.method !== "subscriptions/listen" || !body.data.params?.notifications?.resourceSubscriptions) return handler.fetch(req);
      // Only what the bus carries is promised: the rest is left out of the acknowledgment, as MCP says.
      const honoured = body.data.params.notifications.resourceSubscriptions.filter((r) => listenable(r));
      const parsedBody = { ...body.data, params: { ...body.data.params, notifications: { ...body.data.params.notifications, resourceSubscriptions: honoured } } };
      const res = await handler.fetch(req, { parsedBody });
      if (!res.body || !res.headers.get("content-type")?.includes("text/event-stream") || !honoured.length) return res;
      retain(honoured);
      return new Response(guarded(res.body, () => release(honoured)), { status: res.status, headers: res.headers });
    },
    /** What listeners want of each thread, for the host to tell it. */
    wanted(): Map<string, Wanted[]> {
      const out = new Map<string, Wanted[]>();
      for (const l of listening.values()) {
        if (!l.wanted) continue;
        const list = out.get(l.thread) ?? [];
        // Interval is empty on a quote: nothing on the clock is due for it.
        list.push({ interval: "", ...l.wanted });
        out.set(l.thread, list);
      }
      return out;
    },
    intervals: () => [...new Set([...listening.values()].flatMap((l) => (l.wanted && "interval" in l.wanted ? [l.wanted.interval] : [])))],
    close: () => handler.close(),
  };
}
export type McpEndpoint = ReturnType<typeof createMcpEndpoint>;
