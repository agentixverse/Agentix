/**
 * `agx test`: does a thread do what it declares (docs/reference/threads/conformance.mdx)? It starts the
 * thread in the real sandbox, in a throwaway world, and uses it as anything would, with the two verbs:
 * `call` for its tools and `subscribe` for its rooms (build plan 6.2d). It never sends an order unless
 * told to, and a check it can't run is reported as that, never as a pass.
 */
import { installSectorThread } from "../tradespace/sector-threads";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { SHAPES } from "@agentix/spec";
import { declaresOrder, modeOf, type Exit, type OrderType, type Ticket } from "../modes";
import { AssetList, AssetsRefused, assetsSubject, assetsText, readAssets, sameAssets } from "../modes/assets";
import { createBus } from "../infrastructure/bus";
import { migrate, openDatabase } from "../infrastructure/database";
import { impliedRooms, impliedTools } from "../infrastructure/declared";
import type { RoomMessage, Rooms } from "../infrastructure/rooms";
import { CallFailed, type Caller, type Tools } from "../infrastructure/tools";
import { intervalMs } from "../reflex/bars";
import { sandboxesWithKit } from "../sandbox/kit-host";
import { Statement, type Sandboxes, type Scope } from "../sandbox/sandboxes";
import { createSecrets } from "../sandbox/secrets";
import { DataItems, Instrument, Quote } from "../threads/market";
import { Manifest, MONEY_TOOLS } from "../threads/manifest";
import { onPaper } from "../threads/paper";
import { discoverReleases, installedRelease, listReleases, trustRelease } from "../threads/releases";
import { createOrb } from "../tradespace/orbs";
import { createSector } from "../tradespace/sectors";
import { Report } from "../trading/trading";

export type Check = { name: string; status: "pass" | "fail" | "warn" | "not_checked"; detail?: string };
export type TestReport = { thread: string; passed: boolean; checks: Check[] };
export type TestOptions = { paper?: boolean; orders?: boolean; testnet?: string; assets?: AssetList; secrets?: Record<string, string>; checkMs?: number; hearMs?: number };

const FRESH_MS = 60_000;
const Bars = z.object({ items: z.array(z.object({ time: z.number(), visible_at: z.number().optional(), body: z.unknown() })), simulated: z.boolean().optional() });
const Hello = z.object({ tools: z.array(z.string()), serves: z.array(z.string()) });
// What the paper venue in front answers itself, on a paper orb (paper venue; threads/kit/paper-kit.js).
const PAPER_ANSWERS = ["trade", "cancel", "status", "statement", "open_account", "deposit", "drill"];

/** Unreachable isn't wrong: it says the venue couldn't be asked, not that the thread failed. */
const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
/** It needs what it wasn't given, or its venue is out of reach: neither says the thread is wrong. */
const unreachable = (e: unknown) => (e instanceof CallFailed && (e.error.kind === "venue_down" || e.error.kind === "rate_limited" || e.error.kind === "unauthorized")) || /fetch failed|unable to connect|network|internal error/i.test(said(e));

export async function testThread(folder: string, o: TestOptions = {}): Promise<TestReport> {
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], detail?: string) => void checks.push({ name, status, ...(detail ? { detail } : {}) });
  const path = resolve(folder);
  const manifestFile = join(path, "agx.json");
  const finish = (thread: string): TestReport => {
    // Whatever went wrong, a secret you gave it doesn't come out in the report.
    const secrets = Object.values(o.secrets ?? {}).filter(Boolean);
    const clean = (t?: string) => (t ? secrets.reduce((all, s) => all.replaceAll(s, "[a secret]"), t) : t);
    const all = checks.map((c) => ({ ...c, ...(c.detail ? { detail: clean(c.detail)! } : {}) }));
    return { thread, passed: !all.some((c) => c.status === "fail"), checks: all };
  };
  if (!existsSync(manifestFile)) {
    add("manifest", "fail", `no agx.json in ${path}`);
    return finish(basename(path));
  }
  const parsed = Manifest.safeParse(JSON.parse(readFileSync(manifestFile, "utf8")));
  if (!parsed.success) {
    add("manifest", "fail", parsed.error.issues.map((i) => i.message).join("; "));
    return finish(basename(path));
  }
  add("manifest", "pass");
  const m = parsed.data;
  const c = m.capabilities;
  const simulated = c.simulated === true;

  const root = mkdtempSync(join(tmpdir(), "agx-test-"));
  const worlds: { sb: Sandboxes; close(): void }[] = [];
  const startWorld = async (name: string, offline: boolean) => {
    const dataDir = join(root, name);
    const threads = join(root, `${name}-threads`);
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(threads, { recursive: true });
    cpSync(path, join(threads, m.name), { recursive: true });
    const db = openDatabase(join(dataDir, "agentix.db"));
    migrate(db);
    discoverReleases(db, threads, dataDir, () => {});
    // A flagged release waits for you at install. Here you asked for it to be tested, and the flags are reported.
    for (const r of listReleases(db)) if (r.state === "scanned") trustRelease(db, r.hash);
    const bus = createBus({ log: () => {} });
    const secrets = createSecrets({ db: () => db, masterKey: async () => randomBytes(32) });
    const refused: string[] = [];
    const log = (event: string, detail?: Record<string, unknown>) => {
      if (event === "kit-publish-refused") refused.push(`${String(detail?.room)}: ${String(detail?.reason)}`);
    };
    const { sandboxes: sb, rooms, tools } = sandboxesWithKit({ dataDir, db: () => db, log, secrets, offline, storeReadOnly: offline });
    worlds.push({ sb, close: () => db.close() });
    const needsPaperSector = o.paper || simulated;
    const { sector } = createSector(db, { command_id: "agx-sector", name: "agx", mode: needsPaperSector ? "paper" : "live" });
    const networkName = m.name;
    const paperAccount = o.paper || (simulated && !c.statement);
    // The agx world installs what it runs, as a user would (host-issues-threads M4).
    const installed = installSectorThread(db, sector.id, networkName);
    let instanceId: number;
    let orbId: number | null = null;
    let entry = false;
    if (m.network) {
      const { orb } = createOrb(db, {
        command_id: "agx-orb", sector_id: sector.id, name: "agx", network: networkName,
        ...(paperAccount || (simulated && !installedRelease(db, networkName)?.manifest.capabilities.statement) ? { starting: [{ amount: "1000000000000", asset: "agx:usd", decimals: 6 }] } : {}),
      });
      instanceId = orb.instance_id!;
      orbId = orb.id;
      entry = onPaper(db, orb.id);
    } else {
      instanceId = installed.instance_id!;
    }
    const scope: Scope = { kind: "instance", instance_id: instanceId, thread: m.name, orb_id: orbId, sector_id: sector.id, release_hash: installedRelease(db, m.name)!.hash };
    const owner = { instance_id: instanceId };
    for (const [k, v] of Object.entries(o.secrets ?? {})) await secrets.put(owner, k, v);
    return { sb, rooms, tools, scope, refused, flags: installedRelease(db, m.name)?.scan?.flags ?? [], entry };
  };

  try {
    const world = await startWorld("main", false);
    const { sb, rooms, tools, scope, entry } = world;
    const flags = world.flags;
    for (const f of flags) add("scan", "warn", f);
    if (entry) add("paper", "pass", "orders and the statement here are the paper venue's, not this thread's");
    const ms = o.checkMs ?? 8_000;
    const target: import("../infrastructure/tools").CallTarget = { kind: "instance", instanceId: scope.instance_id!, sectorId: scope.sector_id!, thread: scope.thread, releaseHash: scope.release_hash, orbId: scope.orb_id ?? null };
    const host: Caller = { host: true, target };
    const ask = (tool: string, input: unknown, t: Pick<Tools, "call"> = tools) => t.call(`${m.name}.${tool}`, input, host, { deadlineMs: ms });
    /** One check. A venue it can't reach makes it not checked, not failed. */
    const check = async (name: string, work: () => Promise<string | void>) => {
      try {
        const problem = await work();
        add(name, problem ? "fail" : "pass", problem || undefined);
      } catch (e) {
        add(name, unreachable(e) ? "not_checked" : "fail", said(e));
      }
    };

    // ── what answers: every declared tool, and nothing else (conformance row 1) ──
    const declared = [...new Set([...impliedTools(m), ...Object.keys(m.tools ?? {})])];
    try {
      const { socket, kit } = await sb.get(scope);
      if (!kit) throw new Error("it doesn't import agentix:thread");
      const hello = Hello.parse(await (await fetch("http://thread/kit/hello", { unix: socket })).json());
      add("speaks agentix:thread", "pass");
      const answers = new Set([...hello.tools, ...hello.serves]);
      // On a paper orb the paper venue answers for the account and its orders, in front of the thread.
      const theirs = (t: string) => entry && PAPER_ANSWERS.includes(t);
      const optionalSignTool = (t: string) => t === "add_network" && (c.sign?.chains?.length ?? 0) > 0;
      const missing = declared.filter((t) => !answers.has(t) && !theirs(t));
      const extra = [...answers].filter((t) => !declared.includes(t) && !theirs(t) && !optionalSignTool(t));
      add("declares what answers", missing.length || extra.length ? "fail" : "pass", [missing.length ? `declares and doesn't answer: ${missing.join(", ")}` : "", extra.length ? `answers and doesn't declare: ${extra.join(", ")}` : ""].filter(Boolean).join("; ") || undefined);
    } catch (e) {
      add("speaks agentix:thread", "fail", said(e));
    }

    // ── what it declares ────────────────────────────────
    let assets: AssetList | null = null;
    let sample: Instrument | null = null;
    const listedAssets: AssetList[] = [];
    if (c.instruments) {
      let assetItems: Array<{ asset: string; network: string | null }> = [];
      await check("assets", async () => {
        const AssetItem = z.object({
          asset: z.string().min(1),
          network: z.string().min(1).nullable(),
          symbol: z.string().min(1),
          name: z.string().min(1),
          decimals: z.number().int().min(0),
          logo: z.string().nullable(),
        });
        const AssetsReply = z.object({
          items: z.array(AssetItem),
          next: z.string().nullable(),
          as_of: z.number().int(),
        });
        const parsedReply = AssetsReply.safeParse(await ask("assets", { limit: 20 }));
        if (!parsedReply.success) {
          return `assets isn't in the spec's shape: ${parsedReply.error.issues[0]?.path.join(".")}: ${parsedReply.error.issues[0]?.message}`;
        }
        const allowedChains: readonly string[] = c.sign?.chains ?? [];
        for (const item of parsedReply.data.items) {
          if (item.network !== null && allowedChains.length > 0 && !allowedChains.includes(item.network)) {
            return `asset ${item.asset} names network ${item.network}, which is not in sign.chains`;
          }
          if (item.logo !== null && !item.logo.startsWith("https://")) {
            return `asset ${item.asset} logo must be null or https://`;
          }
        }
        assetItems = parsedReply.data.items;
        const first = parsedReply.data.items[0];
        if (first) {
          const lookup = AssetsReply.safeParse(await ask("assets", { assets: [first.asset] }));
          if (!lookup.success) return `assets exact lookup failed shape check: ${lookup.error.issues[0]?.message}`;
          if (!lookup.data.items.some((x) => x.asset === first.asset)) {
            return `assets exact lookup for ${first.asset} did not return it`;
          }
        }
      });

      await check("instruments", async () => {
        const checkOne = (raw: unknown): { ok: true; data: z.infer<typeof Instrument> } | { ok: false; err: string } => {
          const i = Instrument.safeParse(raw);
          if (!i.success) return { ok: false, err: `an instrument isn't in the spec's shape: ${i.error.issues[0]?.path.join(".")}: ${i.error.issues[0]?.message}` };
          if (!c.instruments!.kinds.includes(i.data.kind)) return { ok: false, err: `${i.data.display} is ${i.data.kind}, which it doesn't declare` };
          const mode = modeOf(i.data.kind);
          if (mode) {
            try {
              readAssets(mode.name, mode.assets, i.data.assets);
            } catch (error) {
              if (error instanceof AssetsRefused) return { ok: false, err: `${i.data.display}'s assets don't fit ${mode.name}: ${error.message}` };
              throw error;
            }
          }
          return { ok: true, data: i.data };
        };

        const pairFromAssets = (): AssetList | undefined => {
          if (o.assets && o.assets.length >= 2) return o.assets;
          const byNet = new Map<string, string[]>();
          for (const item of assetItems) {
            const key = item.network ?? "";
            const list = byNet.get(key) ?? [];
            list.push(item.asset);
            byNet.set(key, list);
            if (list.length >= 2) return [list[0]!, list[1]!];
          }
          return undefined;
        };

        const all = await ask("instruments", o.assets ? { assets: o.assets } : {});
        if (Array.isArray(all)) {
          for (const raw of all) {
            const checked = checkOne(raw);
            if (!checked.ok) return checked.err;
            if (listedAssets.length < 5) listedAssets.push(checked.data.assets);
          }
          const chosen = o.assets ? all.find((p) => { const a = z.object({ assets: AssetList }).safeParse(p).data?.assets; return !!a && sameAssets(a, o.assets!); }) : all[0];
          const first = Instrument.safeParse(chosen);
          if (first.success) [assets, sample] = [first.data.assets, first.data];
          if (!assets) {
            const pair = pairFromAssets();
            if (pair) {
              const direct = await ask("instruments", { assets: pair });
              if (direct && typeof direct === "object" && !Array.isArray(direct)) {
                const checked = checkOne(direct);
                if (!checked.ok) return checked.err;
                [assets, sample] = [checked.data.assets, checked.data];
              }
            }
          }
          if (!assets) return o.assets ? `it lists no ${assetsText(o.assets)}` : "it lists nothing";
        } else if (all && typeof all === "object") {
          const checked = checkOne(all);
          if (!checked.ok) return checked.err;
          [assets, sample] = [checked.data.assets, checked.data];
          if (listedAssets.length < 5) listedAssets.push(checked.data.assets);
        } else {
          return "instruments isn't a list or instrument";
        }
      });
    }
    const quotes = c.market_data?.quotes || c.market_data?.sized_quotes;
    if (quotes) {
      if (!assets) add("quotes", "not_checked", "it lists nothing to ask about");
      else
        await check("quotes", async () => {
          const q = Quote.safeParse(await ask("quote", { assets }));
          if (!q.success) return `a quote isn't in the spec's shape: ${q.error.issues[0]?.path.join(".")}: ${q.error.issues[0]?.message}`;
          const { bid, ask: offer, as_of, closed } = q.data;
          if (bid !== null && offer !== null && Number(bid) > Number(offer)) return `crossed: bid ${bid} is over ask ${offer}`;
          if (!closed && Date.now() - as_of > FRESH_MS) return `it is ${Date.now() - as_of} ms old, and doesn't say its market is closed`;
          if (as_of > Date.now() + 5_000) return "its as_of is in the future";

          const batch = z
            .object({
              items: z.array(
                z.object({
                  assets: AssetList,
                  quote: Quote.optional(),
                  error: z.string().optional(),
                }),
              ),
            })
            .safeParse(await ask("quotes", { lists: [assets] }));
          if (!batch.success) return `batch quotes isn't in the spec's shape: ${batch.error.issues[0]?.path.join(".")}: ${batch.error.issues[0]?.message}`;
          if (batch.data.items.length !== 1) return `batch quotes answered ${batch.data.items.length} items for 1 list`;
          const firstItem = batch.data.items[0]!;
          if (!firstItem.quote) return `batch quotes refused the sample asset: ${firstItem.error ?? "no quote"}`;
          if (firstItem.quote.bid !== null && firstItem.quote.ask !== null && Number(firstItem.quote.bid) > Number(firstItem.quote.ask)) {
            return `batch quote crossed: bid ${firstItem.quote.bid} is over ask ${firstItem.quote.ask}`;
          }
          if (!firstItem.quote.closed && Date.now() - firstItem.quote.as_of > FRESH_MS) {
            return `batch quote is ${Date.now() - firstItem.quote.as_of} ms old, and doesn't say its market is closed`;
          }
          if (firstItem.quote.as_of > Date.now() + 5_000) return "batch quote as_of is in the future";
        });
    }
    if (c.market_data?.marks) {
      if (!assets) add("mark", "not_checked", "it lists nothing to ask about");
      else
        await check("mark", async () => {
          const reply = SHAPES["tool.mark.output"]!.safeParse(await ask("mark", { assets }));
          if (!reply.success) return `mark isn't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
          const parsedMark = z.object({ mark: z.string(), as_of: z.number() }).parse(reply.data);
          if (!(Number(parsedMark.mark) > 0)) return `mark price ${parsedMark.mark} must be positive`;
          if (Date.now() - parsedMark.as_of > FRESH_MS) return `mark is ${Date.now() - parsedMark.as_of} ms old`;
          if (parsedMark.as_of > Date.now() + 5_000) return "mark as_of is in the future";
        });
    }
    if (c.market_data?.funding) {
      if (!assets) add("funding", "not_checked", "it lists nothing to ask about");
      else
        await check("funding", async () => {
          const to = Date.now();
          const reply = SHAPES["tool.funding.output"]!.safeParse(await ask("funding", { assets, from: to - 86_400_000, to }));
          if (!reply.success) return `funding isn't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
          const parsedFunding = z.object({
            next: z.object({ rate: z.string(), interval_ms: z.number() }),
            past: z.array(z.object({ rate: z.string(), at: z.number() })),
          }).parse(reply.data);
          if (!(parsedFunding.next.interval_ms > 0)) return `funding next.interval_ms must be positive`;
          if (!/^-?\d+(\.\d{1,18})?$/.test(parsedFunding.next.rate)) return `funding next.rate ${parsedFunding.next.rate} isn't a signed decimal`;
          for (const p of parsedFunding.past) {
            if (!(p.at > 0)) return `funding past timestamp ${p.at} must be positive epoch ms`;
          }
        });
    }
    if (impliedTools(m).includes("margin")) {
      const toCheck = listedAssets.length > 0 ? listedAssets : (assets ? [assets] : []);
      if (toCheck.length === 0) add("margin", "not_checked", "it lists nothing to ask about");
      else
        await check("margin", async () => {
          for (const pair of toCheck) {
            const reply = SHAPES["tool.margin.output"]!.safeParse(await ask("margin", { assets: pair }));
            if (!reply.success) return `margin for ${assetsText(pair)} isn't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
            const parsedMargin = z.object({
              tiers: z.array(z.object({ max_leverage: z.number(), maintenance_rate: z.number() })).min(1),
            }).parse(reply.data);
            for (const tier of parsedMargin.tiers) {
              if (!(tier.max_leverage > 0)) return `margin tier max_leverage ${tier.max_leverage} must be positive`;
              if (!(tier.maintenance_rate >= 0)) return `margin tier maintenance_rate ${tier.maintenance_rate} must be non-negative`;
            }
          }
        });
    }
    const interval = c.market_data?.intervals?.slice().sort((a, b) => intervalMs(a) - intervalMs(b))[0];
    if (interval) {
      if (!assets) add("bars", "not_checked", "it lists nothing to ask about");
      else
        await check("bars", async () => {
          const step = intervalMs(interval);
          const now = Date.now();
          const bars = (from: number, to: number) => ask("bars", { assets, interval, from, to });
          const reply = Bars.safeParse(await bars(now - 20 * step, now + step));
          if (!reply.success) return `bars aren't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
          const seen = Date.now();
          for (const b of reply.data.items) if (b.time + step > seen) return `a bar that hasn't closed: ${b.time}`;
          for (let i = 1; i < reply.data.items.length; i++) if (reply.data.items[i]!.time >= reply.data.items[i - 1]!.time) return "bars aren't newest first";
          const [from, to] = [Math.floor(now / step) * step - 15 * step, Math.floor(now / step) * step - 5 * step];
          const past = Bars.parse(await bars(from, to));
          for (const b of past.items) if (b.time < from || b.time >= to) return `asked for ${from} to ${to}, and it answered a bar at ${b.time}`;
        });
    }
    for (const t of c.data?.topics ?? []) {
      await check(`data: ${t.name}`, async () => {
        const to = Date.now();
        const reply = DataItems.safeParse(await ask("items", { topic: t.name, from: to - 86_400_000, to }));
        if (!reply.success) return `items aren't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
        for (const i of reply.data.items) {
          // Left out, `visible_at` is `time` (docs/reference/threads/tools/bars.mdx).
          const seen = i.visible_at ?? i.time;
          if (seen > to) return `an item isn't visible yet: ${i.time}`;
          if (seen < i.time) return `an item was visible before it happened: ${i.time}`;
        }
      });
    }
    if (c.statement && !entry) {
      await check("statement", async () => {
        const began = Date.now();
        const reply = Statement.safeParse(await ask("statement", {}));
        if (!reply.success) return `it isn't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
        const s = reply.data;
        const held = s.balances.map((b) => b.asset);
        if (new Set(held).size !== held.length) return "one asset appears twice in its balances";
        const ids = (s.lines ?? []).map((l) => l.id);
        if (new Set(ids).size !== ids.length) return "a line's id repeats";
        if (s.as_of > Date.now() + 5_000) return `its as_of is ${s.as_of - began} ms ahead of when it was asked`;
        if (s.next !== undefined && s.next !== "") {
          const after = Statement.parse(await ask("statement", { after: s.next }));
          for (const l of after.lines ?? []) if (ids.includes(l.id)) return `after ${s.next} it repeated line ${l.id}`;
        }
      });
    }

    // ── a pure tool answers the same twice (conformance row 3) ──
    const pure: [string, unknown][] = [];
    if (interval && assets) {
      const step = intervalMs(interval);
      const end = Math.floor(Date.now() / step) * step - 5 * step;
      pure.push(["bars", { assets, interval, from: end - 10 * step, to: end }]);
    }
    for (const t of c.data?.topics ?? []) pure.push(["items", { topic: t.name, from: Date.now() - 86_400_000 * 2, to: Date.now() - 86_400_000 }]);
    for (const [tool, input] of pure) {
      await check(`pure: ${tool}`, async () => {
        const first = JSON.stringify(await ask(tool, input));
        if (JSON.stringify(await ask(tool, input)) !== first) return `the same input twice gave two answers`;
      });
    }
    for (const [name, spec] of Object.entries(m.tools ?? {})) if (spec.pure) add(`pure: ${name}`, "not_checked", "agx test can't make up an input for a tool of its own");

    // ── its rooms: what it declares, published when the clock arrives; a room agrees with its history ──
    await broadcasts(rooms, tools, scope, m, entry, assets, interval, add, o.hearMs ?? 12_000, ms);
    if (world.refused.length) add("publishes only what it declares", "fail", world.refused.slice(0, 3).join("; "));
    else add("publishes only what it declares", "pass");

    // ── orders ──────────────────────────────────────────
    if (c.trade) {
      const allowed = entry || simulated || (o.testnet && m.hosts.includes(o.testnet));
      // sample is narrowed by the ladder below (TS sees its assignments elsewhere) — widen once;
      const narrowKind = (value: Instrument | null) => value?.kind ?? null;
      const kind = narrowKind(sample);
      if (!o.orders) add("orders", "not_checked", "no orders were sent: pass --orders to test them");
      else if (!allowed) add("orders", "not_checked", `refused: ${m.name} is a real thread. Name the test venue it reaches with --testnet, one of its hosts: ${m.hosts.join(", ") || "none"}`);
      else if (!assets || !sample) add("orders", "not_checked", "it lists nothing to order");
      else if (!kind) add("orders", "not_checked", "it lists nothing to order");
      else {
        const mode = modeOf(kind);
        if (!mode) add("orders", "not_checked", `no built mode trades the ${kind} kind: its orders need a built mode`);
        else if (!mode.test) add("orders", "not_checked", `${mode.name} has no test part: it goes to simulation only`);
        else if (!mode.sampleOpen) add("orders", "not_checked", `${mode.name} has no sample open: its orders need one`);
        else await orders(tools, m.name, target, assets, sample, (['limit', 'stop_loss', 'stop_loss_limit', 'take_profit', 'take_profit_limit', 'oco'] as const).filter((t) => declaresOrder(c.trade!, t)), check, ms);
      }
    }

    // ── with its venue down ─────────────────────────────
    if (m.hosts.length) {
      const off = await startWorld("offline", true);
      const asks: [string, unknown][] = [...(quotes && assets ? [["quote", { assets }] as [string, unknown]] : []), ...(c.statement && !off.entry ? [["statement", {}] as [string, unknown]] : [])];
      if (!asks.length) add("with its venue down", "not_checked", "it declares no quote or statement to ask for");
      for (const [tool, input] of asks) {
        await ask(tool, input, off.tools).then(
          () => add("with its venue down", "fail", `with no network, ${tool} still answered: that is made up, or stale`),
          () => add("with its venue down", "pass", `${tool} says it can't answer`)
        );
      }
    }
    add("each error kind", "not_checked", "a thread can't be made to rate limit from outside: the host's handling of each kind is tested in Agentix itself");
    add("account", "not_checked", "whether its sentence agrees with its capabilities takes reading it");
  } catch (e) {
    add("starting it", "fail", said(e));
  } finally {
    for (const w of worlds) {
      await w.sb.stopAll().catch(() => {});
      w.close();
    }
    rmSync(root, { recursive: true, force: true });
  }
  return finish(m.name);
}


// How many of a market or data room's last items the test joins for.
const BAR_ROOM_LAST = 5;

async function broadcasts(rooms: Rooms, tools: Pick<Tools, "call">, scope: Scope, m: Manifest, entry: boolean, assets: AssetList | null, interval: string | undefined, add: (n: string, s: Check["status"], d?: string) => void, hearMs: number, ms: number) {
  const c = m.capabilities;
  const word = assets ? assetsSubject(assets) : "";
  const expect = new Map<string, string>();
  const statementRoom = `statement.${m.name}`;
  if (c.statement && !entry) expect.set("broadcasts its statement", statementRoom);
  if (assets && interval) expect.set("broadcasts bars", `market.${m.name}.${word}.bar.${interval}`);
  if (assets && c.market_data?.quotes) expect.set("broadcasts quotes", `market.${m.name}.${word}.quote`);
  const topics = (c.data?.topics ?? []).map((t) => `data.${m.name}.${t.name}`);
  if (!expect.size && !topics.length) return;
  const heard = new Map<string, RoomMessage[]>();
  const at = new Map<string, number>();
  const hear = (room: string) => (msg: RoomMessage) => {
    heard.set(room, [...(heard.get(room) ?? []), msg]);
    if (!at.has(room)) at.set(room, Date.now());
  };
  const offs: (() => void)[] = [];
  for (const room of [...expect.values(), ...topics]) {
    // An orb's statement is said whether anyone joined; a market or data room is published once somebody joins it.
    if (room === statementRoom) offs.push(rooms.watch(room, { name: "agx" }, (msg, inst) => { if (inst === scope.instance_id) hear(room)(msg); }));
    else offs.push(rooms.subscribe(room, { instanceId: scope.instance_id, last: BAR_ROOM_LAST, who: "host", name: "agx" }, hear(room)));
  }
  // The clock rooms it listens to, and its bar interval's, as the host's clock would say them.
  const clocks = [...new Set([...(m.listens ?? []).map((r) => r.room).filter((r) => r.startsWith("clock.")), ...(interval ? [`clock.${interval}`] : [])])];
  // A venue that pushes its bars, as Binance's stream does, publishes when a bar closes, not when the clock
  // arrives: one that doesn't listen to its bar's clock is heard until the next close.
  const pushed = interval && !(m.listens ?? []).some((r) => r.room === `clock.${interval}`);
  const nextClose = interval ? Math.ceil(Date.now() / intervalMs(interval)) * intervalMs(interval) + 5_000 - Date.now() : 0;
  const watchedFrom = Date.now();
  const end = watchedFrom + (pushed ? Math.max(hearMs, nextClose) : hearMs);
  while (Date.now() < end && [...expect.values()].some((r) => !heard.has(r))) {
    for (const room of clocks) {
      const step = intervalMs(room.slice("clock.".length));
      const t = Math.floor(Date.now() / step) * step;
      rooms.publish({ thread: "host", instanceId: null, source: "host" }, room, [{ interval: room.slice("clock.".length), time: t }], { time: t });
    }
    await Bun.sleep(250);
  }
  for (const [name, room] of expect) {
    const got = heard.get(room);
    // A thread saying why it can't publish has spoken, and whether it can is another question.
    const why = got?.find((x) => "error" in x && x.error);
    if (why && "error" in why) { add(name, "not_checked", `it said ${why.error?.kind}`); continue; }
    if (!got && name === "broadcasts bars" && assets && interval) {
      // A venue with no trade in an interval has no bar for it (a pool's price moves only on a swap): silence is
      // right only when its own `bars` has nothing in the last bars the room was joined for.
      const step = intervalMs(interval);
      try {
        const past = Bars.parse(await tools.call(`${m.name}.bars`, { assets, interval, from: watchedFrom - BAR_ROOM_LAST * step, to: Date.now() }, { host: true, target: { kind: "instance", instanceId: scope.instance_id!, sectorId: scope.sector_id!, thread: scope.thread, releaseHash: scope.release_hash, orbId: scope.orb_id ?? null } }, { deadlineMs: ms }));
        if (!past.items.length) { add(name, "not_checked", `no trade closed a ${interval} bar in the last ${BAR_ROOM_LAST}`); continue; }
      } catch (e) {
        if (unreachable(e)) { add(name, "not_checked", said(e)); continue; }
      }
    }
    add(name, got ? "pass" : "fail", got ? undefined : `it declares this, and said nothing in ${room} when the clock arrived`);
  }
  const statement = heard.get(statementRoom)?.[0];
  if (statement && "body" in statement) {
    const asOf = z.object({ as_of: z.number().optional() }).safeParse(statement.body[0]).data?.as_of;
    const when = at.get(statementRoom)!;
    add("a statement's as_of is no later than its read", typeof asOf === "number" && asOf > when ? "fail" : "pass", typeof asOf === "number" && asOf > when ? `as_of ${asOf} is after it was even heard, at ${when}` : undefined);
  }
  if (topics.length) add("broadcasts its data", topics.some((r) => heard.has(r)) ? "pass" : "warn", topics.some((r) => heard.has(r)) ? undefined : "nothing new was said while it was watched");

  // A room's lists agree with its `history` tool, and no item's body changes between lists (conformance row 2).
  // A bar is known by its `time`; a data topic's newest item by its message's `time`.
  for (const r of impliedRooms(m).filter((x) => x.history)) {
    const room = r.pattern.includes("{assets}") ? (assets && interval ? `market.${m.name}.${word}.bar.${interval}` : null) : r.pattern;
    if (!room) continue;
    const isBars = r.history === "bars";
    const lists = (heard.get(room) ?? []).flatMap((x): { time: number; body: unknown }[][] => {
      if (!("body" in x)) return [];
      if (!isBars) return x.body.length ? [[{ time: x.time, body: x.body[0] }]] : [];
      return [x.body.flatMap((b) => {
        if (typeof b !== "object" || b === null || !("time" in b) || typeof b.time !== "number") return [];
        const { time, ...bar } = b;
        return [{ time, body: bar }];
      })];
    });
    const name = `${room} agrees with ${r.history}`;
    if (!lists.length) {
      add(name, "not_checked", "it published nothing to compare");
      continue;
    }
    const byTime = new Map<number, string>();
    let changed: number | null = null;
    for (const list of lists) for (const i of list) {
      const body = JSON.stringify(i.body);
      if (byTime.has(i.time) && byTime.get(i.time) !== body) changed ??= i.time;
      byTime.set(i.time, body);
    }
    if (changed) {
      add(name, "fail", `item ${changed}'s body changed between two lists`);
      continue;
    }
    try {
      const times = lists.flat().map((i) => i.time);
      const step = interval ? intervalMs(interval) : 1;
      const input = r.history === "bars" ? { assets, interval, from: Math.min(...times), to: Math.max(...times) + step } : { topic: room.split(".").at(-1), from: 0, to: Date.now() + 1 };
      const past = Bars.parse(await tools.call(`${m.name}.${r.history}`, input, { host: true, target: { kind: "instance", instanceId: scope.instance_id!, sectorId: scope.sector_id!, thread: scope.thread, releaseHash: scope.release_hash, orbId: scope.orb_id ?? null } }, { deadlineMs: ms }));
      const kept = new Map(past.items.map((i) => [i.time, JSON.stringify(i.body)]));
      const differs = [...byTime].find(([time, body]) => kept.get(time) !== body);
      add(name, differs ? "fail" : "pass", differs ? `item ${differs[0]} in the room isn't what ${r.history} answers` : undefined);
    } catch (e) {
      add(name, unreachable(e) ? "not_checked" : "fail", said(e));
    }
  }
  for (const off of offs) off();
}

async function orders(tools: Pick<Tools, "call">, thread: string, target: import("../infrastructure/tools").CallTarget, assets: AssetList, i: Instrument, resting: readonly OrderType[], check: (n: string, w: () => Promise<string | void>) => Promise<void>, ms: number) {
  // As the door sends them: through `call`, in the tools' own shapes (tools/trade, tools/cancel; build plan 6.2e).
  const door: Caller = { door: true, target };
  const tool = (name: string, args: object) => tools.call(`${thread}.${name}`, args, door, { deadlineMs: ms });
  const status = async (action_id: string) => Report.parse(await tool("status", { action_id }));
  const id = () => `act_${randomBytes(14).toString("hex")}`;
  const decimals = 18;
  // Enough to clear the venue's own minimum, on its lot, by what it quotes.
  const ask = Quote.safeParse(await tool("quote", { assets }).catch(() => null)).data?.ask ?? null;
  const wanted = Math.max(Number(i.min_qty), ask && i.min_notional ? (Number(i.min_notional) * 1.2) / Number(ask) : 0);
  const lots = Math.ceil(wanted / Number(i.lot_step));
  const smallest = String(BigInt(Math.round(lots * Number(i.lot_step) * 10 ** 8)) * 10n ** 10n);
  const qty = { amount: smallest, asset: i.qty_asset, decimals };
  // A trade is its mode's JSON. These checks speak the mode's own sample open, through its test part: a mode with none goes to simulation only.
  const mode = modeOf(i.kind);
  if (!mode || !mode.test) return;
  const sampleOpen = mode.sampleOpen;
  if (!sampleOpen) return;
  const open: Ticket = sampleOpen(assets, qty);
  const order = (action_id: string, t: Ticket = open) => ({ action_id, [mode.name]: t });
  await check("one id twice is one order", async () => {
    const a = id();
    const first = Report.safeParse(await tool("trade", order(a)));
    if (!first.success) return `its report isn't in the spec's shape: ${first.error.issues[0]?.path.join(".")}: ${first.error.issues[0]?.message}`;
    const again = Report.parse(await tool("trade", order(a)));
    if (first.data.action_id !== a) return `it reported ${first.data.action_id} for ${a}`;
    if (again.state !== first.data.state || again.filled?.amount !== first.data.filled?.amount) return `asked twice with one id, it answered ${first.data.state}, then ${again.state}`;
    const now = await status(a);
    if (now.state !== first.data.state && now.state !== "filled") return `status says ${now.state}, and the order said ${first.data.state}`;
  });
  await check('"not found" burns an id', async () => {
    const a = id();
    const asked = await status(a);
    if (asked.state !== "not_found") return `an id it never saw is ${asked.state}`;
    const late = Report.parse(await tool("trade", order(a)));
    if (late.state !== "rejected" && late.state !== "not_found") return `an id answered as not found then went through as ${late.state}`;
  });
  // Each resting type it declares, placed far from the quote so it rests, then cancelled.
  const tickPlaces = (i.tick_size.split(".")[1] ?? "").length;
  const far = (mult: number) => {
    const ref = ask ? Number(ask) : NaN;
    if (!ref || !Number.isFinite(ref)) return mult < 1 ? "0.000001" : "1000000";
    const tick = Number(i.tick_size) || 0;
    const snapped = tick > 0 ? Math.max(tick, Math.round((ref * mult) / tick) * tick) : ref * mult;
    return snapped.toFixed(tickPlaces);
  };
  const exits: Record<OrderType, Exit> = {
    market: { type: "market" },
    limit: { type: "limit", price: far(1.2) },
    stop_loss: { type: "stop_loss", trigger_price: far(0.8) },
    stop_loss_limit: { type: "stop_loss_limit", trigger_price: far(0.8), price: far(0.79) },
    take_profit: { type: "take_profit", trigger_price: far(1.2) },
    take_profit_limit: { type: "take_profit_limit", trigger_price: far(1.2), price: far(1.19) },
    oco: { type: "oco", stop_loss: { trigger_price: far(0.8) }, take_profit: { trigger_price: far(1.2) } },
  };
  for (const type of resting) {
    await check(type === "stop_loss" ? "a cancel takes a resting stop off" : `a cancel takes a resting ${type} off`, async () => {
      const a = id();
      const placed = Report.parse(await tool("trade", order(a, mode.close(open, qty, exits[type]))));
      if (placed.state !== "resting") return; // it can't rest here, as a sell with nothing held may not
      const cancelled = Report.parse(await tool("cancel", { action_id: id(), target: a }));
      if (cancelled.state !== "filled") return `the cancel answered ${cancelled.state}`;
      const after = await status(a);
      if (after.state !== "cancelled") return `the ${type} is ${after.state}, after its cancel`;
    });
  }
}
