import type { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Bus } from "../infrastructure/bus";
import type { Part } from "../composition/readiness";
import { type HostState, TEST_CANCELLABLE } from "../lifecycle/machines";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { BlockInput, type Cel, EntryInput } from "../reflex/blocks";
import { Needs, requireDeclared } from "../reflex/needs";
import { issueMachine } from "../lifecycle/machines";
import { stateSchema } from "@agentix/kernel";
import { approveAdjustment, closeReview, issuesList, rejectAdjustment } from "../reflex/adjustments";
import type { Officer } from "../agents/compliance";
import type { Sandboxes } from "../sandbox/sandboxes";
import { AssetId, isOneOf, Money, MoneyWire, stopIfBroken } from "@agentix/kernel";
import { NoValue, priceSource, setPriceSource, type Valuation } from "../trading/valuation";
import { approveDeployment, createDeployment, createTemplate, declineDeployment, fitDeployment, namedValues, readDeployment, readVersion } from "../reflex/commands";
import { COSTS, createTest, type CostSettings, moveTest, sweepCombinations } from "../reflex/studio";
import { kindOf } from "../threads/manifest";
import { PAPER_VENUE, venueScope } from "../threads/paper";
import { append } from "../trading/journal";
import { getMission } from "../trading/positions";
import { declineRelease, listReleases, trustRelease, type Release } from "../threads/releases";
import { OrbPolicy, Refused, SectorPolicy } from "../trading/door";
import { KillRefused, LEVELS, standingKills } from "../trading/kills";
import { KillScope, readJournal } from "../trading/journal";
import type { Trading } from "../trading/trading";
import type { Managers } from "../agents/managers";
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
  starting: z.array(MoneyWire).min(1).max(50).optional(),
  costs: z.strictObject({ fee_bps: z.number().int().min(0).max(10_000).optional(), slippage_bps: z.number().int().min(0).max(10_000).optional(), delay_ms: z.number().int().min(0).max(5_000).optional(), volume_share_bps: z.number().int().min(1).max(10_000).optional(), fee_in: z.enum(["received", "quote"]).optional() }).optional(),
});
const Deposit = z.strictObject({ command_id: commandId, money: z.array(MoneyWire).min(1).max(50) });
const OutsideCare = z.strictObject({ pair: text });
const Drill = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("lose_reply") }),
  z.strictObject({ kind: z.literal("reject_next") }),
  z.strictObject({ kind: z.literal("change_balance"), money: MoneyWire }),
  z.strictObject({ kind: z.literal("close_position"), pair: text, explained: z.boolean() }),
  z.strictObject({ kind: z.literal("foreign_position"), pair: text, qty: MoneyWire }),
  z.strictObject({ kind: z.literal("silence"), on: z.boolean() }),
  z.strictObject({ kind: z.literal("rate_limit"), retry_after_ms: z.number().int().positive().max(300_000) }),
]);
const UpdateOrb = z.strictObject({ name: text.optional(), context: z.string().max(20_000).optional() });
const Attach = z.strictObject({ thread: text });
const Qty = z.strictObject({ amount: z.string().regex(/^[1-9]\d*$/), asset: AssetId, decimals: z.number().int().min(0).max(36) });
const StartMission = z.strictObject({ command_id: commandId, orb_id: z.number().int().positive(), pair: text, side: z.enum(["buy", "sell"]), qty: Qty });
const CloseMission = z.strictObject({ qty: z.string().regex(/^[1-9]\d*$/).optional() });
const ArmStop = z.strictObject({ trigger_price: z.string().regex(/^\d+(\.\d+)?$/) });
const Reject = z.strictObject({ note: z.string().trim().min(1).max(1000).optional() });
const Chat = z.strictObject({ text: z.string().trim().min(1).max(4000) });
const WriteOff = z.strictObject({ note: z.string().trim().min(1).max(2000) });
const Blocks = z.array(BlockInput).min(1).max(50);
const RESERVED = new Set(["open", "high", "low", "close", "volume", "position", "entry_price", "bars_held", "open_missions", "fills", "realized", "pairs", "interval", "qty", "true", "false", "null", "data", "quote"]);
// What a template states for itself; a deployment takes these unless you give your own.
// The rest are named numbers, which go into its blocks.
const ValueName = z.string().regex(/^[a-z_][a-z0-9_]*$/).refine((n) => !RESERVED.has(n), "that name means something already");
const NamedValues = z.record(ValueName, z.number().finite());
const Defaults = z.object({ pairs: z.array(text).min(1).optional(), interval: text.optional(), qty: Qty.optional() }).catchall(z.number().finite());
const CreateTemplate = z.strictObject({ command_id: commandId, name: text, blocks: Blocks, entry: EntryInput.optional(), values: Defaults.optional(), needs: Needs.optional() });
const CreateDeployment = z.strictObject({ command_id: commandId, version_id: z.number().int().positive(), orb_id: z.number().int().positive(), pair: text.optional(), interval: text.optional(), qty: Qty.optional(), values: NamedValues.optional() });
const Approve = z.strictObject({ values_hash: z.string().min(1) });
const CostValue = z.number().int().min(0).max(100_000);
const CreateTest = z.strictObject({
  command_id: commandId,
  version_id: z.number().int().positive(),
  thread: text,
  pair: text,
  interval: text,
  from: z.number().int().positive(),
  to: z.number().int().positive(),
  qty: Qty,
  // Each one value, or a range the test runs once per. Left out, each takes a default the report names.
  costs: z.strictObject(Object.fromEntries(COSTS.map((c) => [c, z.union([CostValue, z.array(CostValue).min(1).max(32)]).optional()]))).optional(),
  starting: z.array(MoneyWire).min(1).max(50).optional(),
  orb_id: z.number().int().positive().optional(),
  deployment_id: z.number().int().positive().optional(),
  fee_in: z.enum(["received", "quote"]).optional(),
  values: NamedValues.optional(),
  // Each name's range: the test runs once per combination, and ranks them.
  sweep: z.record(ValueName, z.array(z.number().finite()).min(1).max(32)).optional(),
});
// You press the kill switch: a scope in that sector, a level, and why.
const Kill = z.strictObject({ scope: KillScope, level: z.enum(LEVELS), why: z.string().trim().min(1).max(2000) });
const Lift = z.strictObject({ id: text });
const PriceSource = z.strictObject({ thread: text });
const ValueOf = z.strictObject({ money: MoneyWire, at: z.number().int().positive().optional() });

export type Api = {
  port: number;
  token: string;
  status: () => Status;
  /** Which parts of the host work right now, and why not. */
  parts: () => Record<string, Part>;
  db: () => Database | null;
  trading: () => Trading | null;
  bus: () => Bus | null;
  /** The endpoint for outside assistants, with its own token. Null until it exists. */
  mcp: () => { fetch(req: Request): Promise<Response> } | null;
  valuation: () => Valuation | null;
  managers: () => Pick<Managers, "chat" | "conversation">;
  officer: () => Pick<Officer, "chat" | "view">;
  sandboxesForIssues: () => Pick<Sandboxes, "statementOf">;
  studio: () => { dataDir: string; cel: Cel; enqueueTest: (id: number) => Promise<void>; accept: (orb: { id: number; sector_id: number }) => Promise<void>; acceptPosition: (missionId: number) => Promise<void>; outsideCare: (orb: { id: number; sector_id: number }, pair: string) => void; drill: (orbId: number, drill: unknown) => Promise<unknown> } | null;
  sandboxes: () => unknown;
  stopSandboxes: (orbId: number, thread?: string) => Promise<void>;
  balances: (orbId: number) => Promise<unknown>;
  deposit: (orbId: number, id: string, money: unknown[]) => Promise<unknown>;
  /** Called after a new orb commits. A crash in between is covered by boot recovery. */
  onOrbCreated: (orbId: number) => Promise<void>;
};

function testView(db: Database, id: number) {
  const t = db.query("SELECT id, version_id, state, report, reason FROM tests WHERE id = ?").get(id) as { id: number; version_id: number; state: string; report: string | null; reason: string | null } | null;
  if (!t) throw new Refusal(404, `no test ${id}`);
  return { ...t, report: t.report ? JSON.parse(t.report) : null };
}

const publicRelease = (r: Release) => ({
  hash: r.hash,
  name: r.name,
  version: r.version,
  state: r.state,
  trusted_by: r.trusted_by,
  scan: r.scan,
  kind: kindOf(r.manifest),
  hosts: r.manifest.hosts,
  permissions: r.manifest.permissions,
  account: r.manifest.account ?? null,
  capabilities: r.manifest.capabilities,
  custody: r.manifest.network?.custody ?? null,
});

function authorized(req: Request, token: string): boolean {
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** The sector's journal as it happens: the app hears each entry instead of asking again. */
function stream(api: Api, sectorId: number) {
  const bus = api.bus();
  if (!bus) throw new Refusal(503, "the host isn't running its bus");
  let off = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const encoder = new TextEncoder();
      c.enqueue(encoder.encode(": connected\n\n"));
      off = bus.subscribe(`journal.${sectorId}.*`, (m) => c.enqueue(encoder.encode(`event: ${m.type}\ndata: ${JSON.stringify(m.body)}\n\n`)), `stream:${sectorId}`);
    },
    cancel: () => off(),
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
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
        return json({ ready: s.state === "open", state: s.state, parts: api.parts() }, s.state === "open" ? 200 : 503);
      }
    }

    if (pathname === "/mcp") {
      const mcp = api.mcp();
      return mcp ? mcp.fetch(req) : json({ error: "the host isn't ready" }, 503);
    }
    if (!authorized(req, api.token)) return json({ error: "a valid token is required" }, 401);
    const db = api.db();
    if (!db) return json({ error: "the database isn't open" }, 503);
    const trading = () => {
      const t = api.trading();
      if (!t) throw new Refusal(409, "the door needs the sandbox, which is off");
      return t;
    };
    const requireStudio = () => {
      const s = api.studio();
      if (!s) throw new Refusal(409, "the reflex needs the sandbox, which is off");
      return s;
    };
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

    const issueState = () => {
      const state = stateSchema(issueMachine).safeParse(new URL(req.url).searchParams.get("state"));
      return state.success ? { state: state.data } : {};
    };
    switch (`${method} /${parts[0] ?? ""}${parts[1] ? "/:id" : ""}${parts[2] ? `/${parts[2]}` : ""}${parts[3] ? "/:sub" : ""}`) {
      case "POST /templates": {
        const asked = await body(CreateTemplate);
        const { cel } = requireStudio();
        const values = namedValues(asked.values ?? {});
        for (const name of Object.keys(values)) ValueName.parse(name);
        const blocks = await cel.checked(asked.blocks, values);
        const entry = asked.entry ? await cel.checkedEntry(asked.entry, values) : undefined;
        requireDeclared(blocks, entry ?? {}, asked.needs ?? {});
        const r = createTemplate(db, { ...asked, blocks, ...(entry ? { entry } : {}) });
        return json(r.template, r.created ? 201 : 200);
      }
      case "POST /deployments": {
        const asked = await body(CreateDeployment);
        const r = createDeployment(db, asked, await fitDeployment(db, requireStudio().cel, asked));
        return json(r.deployment, r.created ? 201 : 200);
      }
      case "GET /deployments/:id":
        return json(readDeployment(db, num(parts[1])));
      case "POST /deployments/:id/approve":
        return json(approveDeployment(db, num(parts[1]), (await body(Approve)).values_hash));
      case "POST /deployments/:id/decline":
        return json(declineDeployment(db, num(parts[1])));
      case "POST /tests": {
        const asked = await body(CreateTest);
        // Every value it would run under is checked as any block is: one that can't run is refused here, to you.
        const { cel } = requireStudio();
        const version = readVersion(db, asked.version_id);
        if (version) {
          const stated = namedValues(version.defaults);
          for (const name of [...Object.keys(asked.values ?? {}), ...Object.keys(asked.sweep ?? {})]) if (!(name in stated)) throw new Refusal(400, `this template states no value called ${name}`);
          const base = { ...stated, ...asked.values };
          for (const v of [base, ...sweepCombinations(base, asked.sweep)]) {
            await cel.checked(version.blocks, v);
            await cel.checkedEntry(version.entry, v);
          }
        }
        const r = createTest(db, { ...asked, ...(asked.costs ? { costs: asked.costs as CostSettings } : {}) });
        if (r.created) await requireStudio().enqueueTest(r.id);
        return json(testView(db, r.id), r.created ? 201 : 200);
      }
      case "GET /tests/:id":
        return json(testView(db, num(parts[1])));
      case "POST /tests/:id/cancel": {
        const t = testView(db, num(parts[1]));
        if (!isOneOf(TEST_CANCELLABLE, t.state)) throw new Refusal(409, `test ${t.id} is ${t.state}`);
        moveTest(db, t.id, t.state, "cancelled");
        return json(testView(db, t.id));
      }
      case "POST /orbs/:id/accept_balances": {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(parts[1])));
        await requireStudio().accept(orb);
        return json(standingKills(db, orb.sector_id));
      }
      case "POST /missions/:id/accept_position": {
        const id = num(parts[1]);
        if (!getMission(db, id)) throw new Refusal(404, `no mission ${id}`);
        await requireStudio().acceptPosition(id);
        return json(trading().view(getMission(db, id)!));
      }
      case "POST /orbs/:id/outside_care": {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(parts[1])));
        requireStudio().outsideCare(orb, (await body(OutsideCare)).pair);
        return json(standingKills(db, orb.sector_id));
      }
      case "POST /orbs/:id/drills": {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(parts[1])));
        const drill = await body(Drill);
        if (!venueScope(db, orb.id)) throw new Refusal(409, "only a paper orb on the paper venue runs drills");
        append(db, { sector_id: orb.sector_id, type: "drill", by: { kind: "user" }, content: { orb_id: orb.id, drill } });
        await requireStudio().drill(orb.id, drill);
        return json({ ok: true });
      }
      case "POST /missions": {
        const { mission, created } = await trading().startMission(await body(StartMission));
        return json(trading().view(mission), created ? 201 : 200);
      }
      case "GET /missions/:id": {
        const m = getMission(db, num(parts[1]));
        if (!m) throw new Refusal(404, `no mission ${parts[1]}`);
        return json(trading().view(m));
      }
      case "POST /missions/:id/close":
        return json(trading().view(await trading().close(num(parts[1]), (await body(CloseMission)).qty)));
      case "GET /sectors/:id/issues":
        return json(issuesList(db, { sectorId: num(parts[1]), ...issueState() }));
      case "GET /issues":
        return json(issuesList(db, issueState()));
      case "GET /issues/:id":
        return json(api.officer().view(num(parts[1])));
      case "POST /issues/:id/chat":
        return json({ seq: api.officer().chat(num(parts[1]), (await body(Chat)).text) }, 202);
      case "POST /issues/:id/dismiss":
        closeReview(db, num(parts[1]), "you looked and waved it away", { kind: "user" });
        return json(api.officer().view(num(parts[1])));
      case "POST /adjustments/:id/approve":
        return json(await approveAdjustment(db, api.sandboxesForIssues(), num(parts[1])));
      case "POST /adjustments/:id/reject":
        return json(rejectAdjustment(db, num(parts[1]), (await body(Reject)).note));
      case "POST /missions/:id/chat":
        return json({ seq: api.managers().chat(num(parts[1]), (await body(Chat)).text) }, 202);
      case "GET /missions/:id/chat":
        return json(api.managers().conversation(num(parts[1])));
      case "POST /missions/:id/stop":
        return json(trading().view(await trading().armStop(num(parts[1]), (await body(ArmStop)).trigger_price)));
      case "POST /actions/:id/write_off":
        return json(trading().writeOff(parts[1]!, (await body(WriteOff)).note));
      case "GET /sectors/:id/journal":
        return json(readJournal(db, sectors.getSector(db, num(parts[1])).id, Number(new URL(req.url).searchParams.get("after") ?? 0)));
      case "GET /sectors/:id/stream":
        return stream(api, sectors.getSector(db, num(parts[1])).id);
      case "GET /price_source":
        return json({ thread: priceSource(db) });
      case "PUT /price_source": {
        const { thread } = await body(PriceSource);
        setPriceSource(db, thread);
        return json({ thread });
      }
      case "POST /sectors/:id/value": {
        const sector = sectors.getSector(db, num(parts[1]));
        const b = await body(ValueOf);
        const v = api.valuation();
        if (!v) throw new Refusal(503, "the host isn't running threads, so nothing can be priced");
        try {
          const r = await v.value(Money.from(b.money), { mode: sector.mode === "paper" ? "sector" : "live", at: b.at });
          return json({ usd: r.usd.toWire(), as_of: r.as_of, source: r.source, closed: r.closed });
        } catch (error) {
          if (error instanceof NoValue) throw new Refusal(409, error.message);
          throw error;
        }
      }
      case "GET /bus":
        return json(api.bus()?.stats() ?? { subjects: {}, subscribers: [] });
      case "GET /sectors/:id/kills":
        return json(standingKills(db, sectors.getSector(db, num(parts[1])).id));
      case "POST /sectors/:id/kill": {
        const id = sectors.getSector(db, num(parts[1])).id;
        const b = await body(Kill);
        return json(await trading().kill(id, b.scope, b.level, b.why), 201);
      }
      case "POST /sectors/:id/lift":
        return json(trading().lift(sectors.getSector(db, num(parts[1])).id, (await body(Lift)).id));
      case "PUT /sectors/:id/policy": {
        const id = sectors.getSector(db, num(parts[1])).id;
        const policy = await body(SectorPolicy);
        // Checked when they change, so one that can't run is refused here, to you, instead of
        // failing on every check after.
        for (const t of policy.thresholds ?? []) await requireStudio().cel.check("threshold", t.id, t.code);
        return json(sectors.setPolicy(db, id, policy));
      }
      case "PUT /orbs/:id/policy": {
        const orb = orbs.getOrb(db, num(parts[1]));
        return json(orbs.setPolicy(db, orb, await body(OrbPolicy)));
      }
      case "GET /threads":
        return json(listReleases(db).filter((r) => r.name !== PAPER_VENUE).map(publicRelease));
      case "GET /sandboxes":
        return json(api.sandboxes());
      case "GET /orbs/:id/balances": {
        // It can start a worker, so like any other work it waits for the door.
        const state = api.status().state;
        if (state !== "open") return json({ error: `the host is ${state}` }, 503);
        return json(await api.balances(orbs.requireNotArchived(orbs.getOrb(db, num(parts[1]))).id));
      }
      case "GET /sectors":
        return json(sectors.listSectors(db));
      case "POST /sectors": {
        const { sector, created } = sectors.createSector(db, await body(CreateSector));
        return json(sector, created ? 201 : 200);
      }
      case "GET /sectors/:id":
        return json(sectors.getSector(db, num(parts[1])));
      case "PATCH /sectors/:id":
        return json(sectors.updateSector(db, num(parts[1]), await body(UpdateSector)));
      case "POST /sectors/:id/archive":
        return json(sectors.archiveSector(db, num(parts[1])));
      case "GET /sectors/:id/orbs":
        return json(orbs.listOrbs(db, sectors.getSector(db, num(parts[1])).id));
      case "POST /orbs": {
        const { orb, created } = orbs.createOrb(db, await body(CreateOrb));
        // The orb is committed. A failure here must not report that it wasn't: the next boot,
        // or asking to connect, picks it up (10 F04).
        if (orb.state === "created") await api.onOrbCreated(orb.id).catch((e) => console.error(`[orbs] ${e.message}`));
        return json(orb, created ? 201 : 200);
      }
      case "GET /orbs/:id":
        return json(orbs.getOrb(db, num(parts[1])));
      case "PATCH /orbs/:id":
        return json(orbs.updateOrb(db, num(parts[1]), await body(UpdateOrb)));
      case "POST /orbs/:id/connect": {
        // Automatic retries give up eventually. This asks again, and it is safe to repeat.
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(parts[1])));
        if (orb.state === "created") await api.onOrbCreated(orb.id);
        return json(orb);
      }
      case "POST /orbs/:id/archive": {
        const orb = orbs.archiveOrb(db, num(parts[1]));
        await api.stopSandboxes(orb.id); // nothing may run for an archived orb
        return json(orb);
      }
      case "POST /orbs/:id/deposit": {
        const orb = orbs.getOrb(db, num(parts[1]));
        const { command_id, money } = await body(Deposit);
        return json(await api.deposit(orb.id, command_id, money));
      }
      case "POST /orbs/:id/threads":
        return json(orbs.attachExtension(db, num(parts[1]), (await body(Attach)).thread));
      case "DELETE /orbs/:id/threads/:sub": {
        const orb = orbs.detachExtension(db, num(parts[1]), num(parts[3]));
        await api.stopSandboxes(orb.id, orb.threads.find((t) => t.id === num(parts[3]))!.name);
        return json(orb);
      }
      case "POST /threads/:id/trust":
        return json(publicRelease(trustRelease(db, parts[1]!)));
      case "POST /threads/:id/decline":
        return json(publicRelease(declineRelease(db, parts[1]!)));
      default:
        return json({ error: "not found" }, 404);
    }
  }

  return Bun.serve({
    hostname: "127.0.0.1",
    port: api.port,
    idleTimeout: 0, // a stream may be quiet for as long as nothing happens
    async fetch(req) {
      try {
        return await route(req);
      } catch (error) {
        if (error instanceof Refusal) return json({ error: error.message }, error.status);
        if (error instanceof Refused) return json({ error: error.message, step: error.step }, 409);
        if (error instanceof KillRefused) return json({ error: error.message }, 409);
        if (error instanceof ThreadUnavailable) return json({ error: error.message }, 502);
        stopIfBroken(error);
        console.error(error);
        return json({ error: "internal error" }, 500);
      }
    },
  });
}
