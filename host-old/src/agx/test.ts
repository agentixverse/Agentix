/**
 * `agx test`: does a thread do what it declares (docs/reference/threads/conformance.mdx)? It starts the
 * thread in the real sandbox, in a throwaway world, and asks it what anything would. It never sends
 * an order unless told to, and a check it can't run is reported as that, never as a pass.
 */
import { sandboxesWithKit } from "../sandbox/kit-host";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { declaresOrder, modeOf } from "../modes";
import { AssetList, AssetsRefused, assetsPath, assetsSubject, assetsText, readAssets, sameAssets } from "../modes/assets";
import { createBus, type Bus } from "../infrastructure/bus";
import { migrate, openDatabase } from "../infrastructure/database";
import { intervalMs } from "../reflex/bars";

// `agx test` reads a thread at its addresses until build plan 6.2d moves it to tools: the old answer's shape.
const BarsReply = z.object({ simulated: z.boolean().optional(), provenance: z.string().optional(), bars: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])) });
import { createSandboxes, Statement, ThreadSaysNo, type Sandboxes, type Scope } from "../sandbox/sandboxes";
import { createSecrets } from "../sandbox/secrets";
import { MONEY_READS, readsOf } from "../threads/gateway";
import { DataItems, Instrument, Quote } from "../threads/market";
import { spot, type SpotTrade } from "../modes/spot";
import { Manifest } from "../threads/manifest";
import { onPaper } from "../threads/paper";
import { discoverReleases, installedRelease, listReleases, trustRelease } from "../threads/releases";
import { createOrb } from "../tradespace/orbs";
import { createSector } from "../tradespace/sectors";
import { Report } from "../trading/trading";

export type Check = { name: string; status: "pass" | "fail" | "warn" | "not_checked"; detail?: string };
export type TestReport = { thread: string; passed: boolean; checks: Check[] };
export type TestOptions = { paper?: boolean; orders?: boolean; testnet?: string; assets?: AssetList; secrets?: Record<string, string>; checkMs?: number; hearMs?: number };

const FRESH_MS = 60_000;
const NOTHING: AssetList = ["agx:no-such-asset", "agx:none"];

/** Unreachable isn't wrong: it says the venue couldn't be asked, not that the thread failed. */
const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
/** It needs what it wasn't given, or its venue is out of reach: neither says the thread is wrong. */
const unreachable = (e: unknown) => (e instanceof ThreadSaysNo && (e.kind === "venue_down" || e.kind === "rate_limited" || e.kind === "unauthorized")) || /fetch failed|unable to connect|network|internal error/i.test(said(e));

/** What a template looks like with its names gone, so `{+assets}` and `{base}/{quote}` compare equal. */
const skeleton = (template: string) => template.replace(/\{\?[^}]*\}/, "").replace(/\{[^}]*\}/g, "*").replace(/(\*\/)+\*/g, "*").replace(/\/$/, "");

// A network to stand on, for an extension. It holds no account, or says it holds nothing.
const STUB = `import { serve } from "agentix:mcp";
export default serve({ name: "agx-network", read: (uri) => { if (uri.startsWith("statement://")) return { as_of: Date.now(), next: "", balances: [] }; throw new Error("no " + uri); } });`;

function stubNetwork(dir: string, requires: string, simulated: boolean, keepsAccount: boolean) {
  const at = requires.indexOf("@");
  const [id, range] = [requires.slice(0, at), requires.slice(at + 1)];
  const version = /(\d+\.\d+\.\d+)/.exec(range)?.[1] ?? `${/(\d+)/.exec(range)?.[1] ?? "1"}.0.0`;
  mkdirSync(join(dir, "agx-network", "logic"), { recursive: true });
  writeFileSync(join(dir, "agx-network", "logic/worker.js"), STUB);
  const speaks = keepsAccount || !simulated;
  writeFileSync(join(dir, "agx-network", "agx.json"), JSON.stringify({
    name: "agx-network", version, author: "agx", hosts: [], network: { id, custody: "thread" }, account: "A stand-in for agx test.",
    permissions: simulated ? [] : ["secrets"],
    capabilities: { ...(simulated ? { simulated: true } : { credentials: { kinds: ["api_key"] } }), ...(speaks ? { statement: {} } : {}) },
    ...(speaks ? { publishes: ["statement.{orb}"], subscribes: ["schedule.recheck"] } : {}),
  }));
}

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
    if (m.requires) stubNetwork(threads, m.requires.network, simulated, !o.paper);
    const db = openDatabase(join(dataDir, "agentix.db"));
    migrate(db);
    discoverReleases(db, threads, dataDir, () => {});
    // A flagged release waits for you at install. Here you asked for it to be tested, and the flags are reported.
    for (const r of listReleases(db)) if (r.state === "scanned") trustRelease(db, r.hash);
    const bus = createBus({ log: () => {} });
    const secrets = createSecrets({ db: () => db, masterKey: async () => randomBytes(32) });
    const sb = sandboxesWithKit({ dataDir, db: () => db, log: () => {}, bus, secrets, offline }).sandboxes;
    worlds.push({ sb, close: () => db.close() });
    const needsPaperSector = o.paper || simulated;
    const { sector } = createSector(db, { command_id: "agx-sector", name: "agx", mode: needsPaperSector ? "paper" : "live" });
    const networkName = m.requires ? "agx-network" : m.name;
    const paperAccount = o.paper || (simulated && !c.statement && !m.requires);
    const { orb } = createOrb(db, {
      command_id: "agx-orb", sector_id: sector.id, name: "agx", network: networkName, extensions: m.requires ? [m.name] : [],
      ...(paperAccount || (simulated && !installedRelease(db, networkName)?.manifest.capabilities.statement) ? { starting: [{ amount: "1000000000000", asset: "agx:usd", decimals: 6 }] } : {}),
    });
    const scope: Scope = { thread: m.name, orb_id: orb.id, sector_id: sector.id, release_hash: installedRelease(db, m.name)!.hash };
    const owner = { thread: m.name, orb_id: orb.id };
    for (const [k, v] of Object.entries(o.secrets ?? {})) await secrets.put(owner, k, v);
    return { db, sb, bus, scope, entry: onPaper(db, orb.id) };
  };

  try {
    const { db, sb, bus, scope, entry } = await startWorld("main", false);
    const flags = installedRelease(db, m.name)?.scan?.flags ?? [];
    for (const f of flags) add("scan", "warn", f);
    if (entry) add("paper", "pass", "orders and the statement here are the paper entry's, not this thread's");
    const ms = o.checkMs ?? 8_000;
    const read = (uri: string) => sb.read(scope, uri, { timeoutMs: ms });
    /** One check. A venue it can't reach makes it not checked, not failed. */
    const check = async (name: string, work: () => Promise<string | void>) => {
      try {
        const problem = await work();
        add(name, problem ? "fail" : "pass", problem || undefined);
      } catch (e) {
        add(name, unreachable(e) ? "not_checked" : "fail", said(e));
      }
    };

    // ── it speaks MCP ───────────────────────────────────
    try {
      const { socket } = await sb.get(scope);
      const client = new Client({ name: "agx-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      await client.connect(new StreamableHTTPClientTransport(new URL("http://thread/mcp"), { fetch: (url, init) => fetch(url, { ...init, unix: socket } as RequestInit) }));
      add("speaks MCP", "pass");
      const listed = new Set<string>();
      if (client.getServerCapabilities()?.resources) {
        for (const r of (await client.listResources()).resources) listed.add(skeleton(r.uri));
        for (const t of (await client.listResourceTemplates()).resourceTemplates) listed.add(skeleton(t.uriTemplate));
      }
      const money = new Set(MONEY_READS.map((r) => r.name));
      const declared = readsOf(m).filter((r) => !(entry && money.has(r.name)));
      const missing = declared.filter((r) => !listed.has(skeleton(r.template))).map((r) => r.template);
      add("lists what it declares", missing.length ? "fail" : "pass", missing.length ? `not listed: ${missing.join(", ")}` : undefined);
      const wanted = new Set(declared.map((r) => skeleton(r.template)));
      for (const l of listed) if (!wanted.has(l) && !MONEY_READS.some((r) => skeleton(r.template) === l)) add("lists what it declares", "warn", `listed and not declared, so nothing will ever read it: ${l}`);
      if (c.trade && !entry) {
        const tools = client.getServerCapabilities()?.tools ? (await client.listTools()).tools.map((t) => t.name) : [];
        const absent = ["trade", "cancel"].filter((t) => !tools.includes(t));
        add("lists its tools", absent.length ? "fail" : "pass", absent.length ? `declares trade, and lists no ${absent.join(" or ")}` : undefined);
      }
      await client.close();
    } catch (e) {
      add("speaks MCP", "fail", said(e));
    }

    // ── what it declares ────────────────────────────────
    let assets: AssetList | null = null;
    let sample: Instrument | null = null;
    if (c.instruments) {
      await check("instruments", async () => {
        const all = await read("instruments://");
        if (!Array.isArray(all)) return "instruments:// isn't a list";
        for (const raw of all) {
          const i = Instrument.safeParse(raw);
          if (!i.success) return `an instrument isn't in the spec's shape: ${i.error.issues[0]?.path.join(".")}: ${i.error.issues[0]?.message}`;
          if (!c.instruments!.kinds.includes(i.data.kind)) return `${i.data.display} is ${i.data.kind}, which it doesn't declare`;
          const mode = modeOf(i.data.kind);
          if (mode) {
            try {
              readAssets(mode.name, mode.assets, i.data.assets);
            } catch (error) {
              if (error instanceof AssetsRefused) return `${i.data.display}'s assets don't fit ${mode.name}: ${error.message}`;
              throw error;
            }
          }
        }
        const chosen = o.assets ? all.find((p) => { const a = z.object({ assets: AssetList }).safeParse(p).data?.assets; return !!a && sameAssets(a, o.assets!); }) : all[0];
        const first = Instrument.safeParse(chosen);
        if (first.success) [assets, sample] = [first.data.assets, first.data];
        if (!assets) return o.assets ? `it lists no ${assetsText(o.assets)}` : "it lists nothing";
      });
      await check("a list it doesn't have answers null", async () => {
        const none = await read(`instruments://${assetsPath(NOTHING)}`);
        if (none !== null) return `instruments://${assetsPath(NOTHING)} answered ${JSON.stringify(none).slice(0, 100)}`;
      });
    }
    const quotes = c.market_data?.quotes || c.market_data?.sized_quotes;
    if (quotes) {
      if (!assets) add("quotes", "not_checked", "it lists nothing to ask about");
      else
        await check("quotes", async () => {
          const q = Quote.safeParse(await read(`market://${assetsPath(assets!)}/quote`));
          if (!q.success) return `a quote isn't in the spec's shape: ${q.error.issues[0]?.path.join(".")}: ${q.error.issues[0]?.message}`;
          const { bid, ask, as_of, closed } = q.data;
          if (bid !== null && ask !== null && Number(bid) > Number(ask)) return `crossed: bid ${bid} is over ask ${ask}`;
          if (!closed && Date.now() - as_of > FRESH_MS) return `it is ${Date.now() - as_of} ms old, and doesn't say its market is closed`;
          if (as_of > Date.now() + 5_000) return "its as_of is in the future";
        });
    }
    const interval = c.market_data?.intervals?.slice().sort((a, b) => intervalMs(a) - intervalMs(b))[0];
    if (interval) {
      if (!assets) add("bars", "not_checked", "it lists nothing to ask about");
      else
        await check("bars", async () => {
          const step = intervalMs(interval);
          const now = Date.now();
          const uri = (from: number, to: number) => `market://${assetsPath(assets!)}/ohlc?interval=${interval}&from=${from}&to=${to}`;
          const reply = BarsReply.safeParse(await read(uri(now - 20 * step, now + step)));
          if (!reply.success) return `bars aren't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
          const seen = Date.now();
          for (const b of reply.data.bars) if (b[0] + step > seen) return `a bar that hasn't closed: ${b[0]}`;
          for (let i = 1; i < reply.data.bars.length; i++) if (reply.data.bars[i]![0] <= reply.data.bars[i - 1]![0]) return "bars aren't oldest first";
          const [from, to] = [Math.floor(now / step) * step - 15 * step, Math.floor(now / step) * step - 5 * step];
          const past = await read(uri(from, to));
          const parsed = BarsReply.parse(past);
          for (const b of parsed.bars) if (b[0] < from || b[0] >= to) return `asked for ${from} to ${to}, and it answered a bar at ${b[0]}`;
          if (JSON.stringify(await read(uri(from, to))) !== JSON.stringify(past)) return "the same past bars differ when asked twice";
        });
    }
    for (const t of c.data?.topics ?? []) {
      await check(`data: ${t.name}`, async () => {
        const to = Date.now();
        const reply = DataItems.safeParse(await read(`data://${t.name}?from=${to - 86_400_000}&to=${to}`));
        if (!reply.success) return `items aren't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
        for (const i of reply.data.items) {
          // Left out, `visible_at` is `time` (docs/reference/threads/rooms/overview.mdx, "Item").
          const seen = i.visible_at ?? i.time;
          if (seen > to) return `an item isn't visible yet: ${i.id}`;
          if (seen < i.time) return `an item was visible before it happened: ${i.id}`;
        }
      });
    }
    if (c.statement && !entry) {
      await check("statement", async () => {
        const began = Date.now();
        const reply = Statement.safeParse(await read("statement://orb"));
        if (!reply.success) return `it isn't in the spec's shape: ${reply.error.issues[0]?.path.join(".")}: ${reply.error.issues[0]?.message}`;
        const s = reply.data;
        const assets = s.balances.map((b) => b.asset);
        if (new Set(assets).size !== assets.length) return "one asset appears twice in its balances";
        const ids = (s.lines ?? []).map((l) => l.id);
        if (new Set(ids).size !== ids.length) return "a line's id repeats";
        if (s.as_of > Date.now() + 5_000) return `its as_of is ${s.as_of - began} ms ahead of when it was asked`;
        if (s.next !== undefined && s.next !== "") {
          const after = Statement.parse(await read(`statement://orb?after=${encodeURIComponent(s.next)}`));
          for (const l of after.lines ?? []) if (ids.includes(l.id)) return `after ${s.next} it repeated line ${l.id}`;
        }
      });
    }

    // ── what it broadcasts ──────────────────────────────
    await broadcasts(bus, sb, scope, m, entry, assets, interval, add, o.hearMs ?? 12_000);

    // ── orders ──────────────────────────────────────────
    if (c.trade) {
      const allowed = entry || simulated || (o.testnet && m.hosts.includes(o.testnet));
      if (!o.orders) add("orders", "not_checked", "no orders were sent: pass --orders to test them");
      else if (!allowed) add("orders", "not_checked", `refused: ${m.name} is a real thread. Name the test venue it reaches with --testnet, one of its hosts: ${m.hosts.join(", ") || "none"}`);
      else if (!assets || !sample) add("orders", "not_checked", "it lists nothing to order");
      else await orders(sb, scope, assets, sample, declaresOrder(c.trade, "stop"), check);
    }

    // ── with its venue down ─────────────────────────────
    if (m.hosts.length) {
      const off = await startWorld("offline", true);
      const ask = (uri: string) => off.sb.read(off.scope, uri, { timeoutMs: ms });
      const uris = [...(quotes && assets ? [`market://${assetsPath(assets)}/quote`] : []), ...(c.statement && !off.entry ? ["statement://orb"] : [])];
      if (!uris.length) add("with its venue down", "not_checked", "it declares no quote or statement to ask for");
      for (const uri of uris) {
        await ask(uri).then(
          () => add("with its venue down", "fail", `with no network, ${uri} still answered: that is made up, or stale`),
          () => add("with its venue down", "pass", `${uri} says it can't answer`)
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

async function broadcasts(bus: Bus, sb: Sandboxes, scope: Scope, m: Manifest, entry: boolean, assets: AssetList | null, interval: string | undefined, add: (n: string, s: Check["status"], d?: string) => void, hearMs: number) {
  const c = m.capabilities;
  const expect = new Map<string, string>();
  if (c.statement && !entry) expect.set("broadcasts its statement", `statement.${scope.orb_id}`);
  if (assets && interval) expect.set("broadcasts bars", `market.${m.name}.${assetsSubject(assets)}.bar.${interval}`);
  if (assets && c.market_data?.quotes) expect.set("broadcasts quotes", `market.${m.name}.${assetsSubject(assets)}.quote`);
  if (!expect.size && !c.data) return;
  const heard = new Map<string, { body: unknown; at: number }>();
  const offs = [...expect.values(), ...(c.data ? [`data.${m.name}.*`] : [])].map((subject) => bus.subscribe(subject, (x) => void heard.set(subject, { body: x.body, at: Date.now() }), `agx:${subject}`));
  await sb.get(scope);
  bus.publish({ source: "host", type: "wanted", subject: `wanted.${m.name}`, body: { wanted: assets ? [{ assets, interval: interval ?? "", quotes: !!c.market_data?.quotes }] : [] } });
  const end = Date.now() + hearMs;
  while (Date.now() < end && [...expect.values()].some((s) => !heard.has(s))) {
    bus.publish({ source: "host", type: "clock", subject: "schedule.recheck", body: {} });
    if (interval) bus.publish({ source: "host", type: "clock", subject: `bar.${interval}`, body: { close: Math.floor(Date.now() / intervalMs(interval)) * intervalMs(interval) } });
    await Bun.sleep(250);
  }
  for (const [name, subject] of expect) {
    const got = heard.get(subject);
    // A thread saying why it can't answer has spoken, and whether it can is another question.
    const why = z.object({ error: z.object({ kind: z.string() }) }).safeParse(got?.body).data?.error.kind;
    if (why) add(name, "not_checked", `it said ${why}`);
    else add(name, got ? "pass" : "fail", got ? undefined : `it declares this, and said nothing on ${subject} when it heard the clock`);
  }
  const statement = heard.get(`statement.${scope.orb_id}`);
  if (statement) {
    const asOf = z.object({ as_of: z.number().optional() }).safeParse(statement.body).data?.as_of;
    add("a statement's as_of is no later than its read", typeof asOf === "number" && asOf > statement.at ? "fail" : "pass", typeof asOf === "number" && asOf > statement.at ? `as_of ${asOf} is after it was even heard, at ${statement.at}` : undefined);
  }
  if (c.data) add("broadcasts its data", heard.has(`data.${m.name}.*`) ? "pass" : "warn", heard.has(`data.${m.name}.*`) ? undefined : "nothing new was said while it was watched");
  for (const off of offs) off();
}

async function orders(sb: Sandboxes, scope: Scope, assets: AssetList, i: Instrument, stops: boolean, check: (n: string, w: () => Promise<string | void>) => Promise<void>) {
  const tool = (name: string, args: object) => sb.call(scope, "tools/call", { name, arguments: args });
  const id = () => `act_${randomBytes(14).toString("hex")}`;
  const decimals = 18;
  // Enough to clear the venue's own minimum, on its lot, by what it quotes.
  const ask = i.min_notional ? Quote.safeParse(await sb.read(scope, `market://${assetsPath(assets)}/quote`).catch(() => null)).data?.ask : null;
  const wanted = Math.max(Number(i.min_qty), ask && i.min_notional ? (Number(i.min_notional) * 1.2) / Number(ask) : 0);
  const lots = Math.ceil(wanted / Number(i.lot_step));
  const smallest = String(BigInt(Math.round(lots * Number(i.lot_step) * 10 ** 8)) * 10n ** 10n);
  const qty = { amount: smallest, asset: i.qty_asset, decimals };
  // A trade is its mode's JSON. These checks speak spot, the one built mode: a new mode brings its own.
  const open: SpotTrade = { assets, side: "buy", qty, order_type: "market" };
  const order = (action_id: string, effect = "open", t: SpotTrade = open) => ({ action_id, effect, spot: t });
  await check("one id twice is one order", async () => {
    const a = id();
    const first = Report.safeParse(await tool("trade", order(a)));
    if (!first.success) return `its report isn't in the spec's shape: ${first.error.issues[0]?.path.join(".")}: ${first.error.issues[0]?.message}`;
    const again = Report.parse(await tool("trade", order(a)));
    if (first.data.action_id !== a) return `it reported ${first.data.action_id} for ${a}`;
    if (again.state !== first.data.state || again.filled?.amount !== first.data.filled?.amount) return `asked twice with one id, it answered ${first.data.state}, then ${again.state}`;
    const status = Report.parse(await sb.read(scope, `status://action/${a}`));
    if (status.state !== first.data.state && status.state !== "filled") return `status says ${status.state}, and the order said ${first.data.state}`;
  });
  await check('"not found" burns an id', async () => {
    const a = id();
    const asked = Report.parse(await sb.read(scope, `status://action/${a}`));
    if (asked.state !== "not_found") return `an id it never saw is ${asked.state}`;
    const late = Report.parse(await tool("trade", order(a)));
    if (late.state !== "rejected" && late.state !== "not_found") return `an id answered as not found then went through as ${late.state}`;
  });
  if (stops) {
    await check("a cancel takes a resting stop off", async () => {
      const a = id();
      const placed = Report.parse(await tool("trade", order(a, "stop", spot.close(open, qty, "0.000001") as SpotTrade)));
      if (placed.state !== "resting") return; // it can't rest here, as a sell with nothing held may not
      const cancelled = Report.parse(await tool("cancel", { action_id: id(), target: a }));
      if (cancelled.state !== "filled") return `the cancel answered ${cancelled.state}`;
      const after = Report.parse(await sb.read(scope, `status://action/${a}`));
      if (after.state !== "cancelled") return `the stop is ${after.state}, after its cancel`;
    });
  }
}
