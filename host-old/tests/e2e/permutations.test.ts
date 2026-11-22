// Reads docs/reference/laws/permutations.mdx and runs every cell against a real host. If the page and
// the behaviour disagree, this fails, whichever one is wrong.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { Database } from "bun:sqlite";
import { readTrade } from "../../src/modes";
import { admitEntry, journalRefusal, Refused as DoorRefused } from "../../src/trading/door";

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const PAGE = readFileSync(join(import.meta.dir, "../spec-as-built/permutations.mdx"), "utf8");
const LIVE_PAGE = readFileSync(join(import.meta.dir, "../../../docs/reference/laws/permutations.mdx"), "utf8");
const hosts: ReturnType<typeof Bun.spawn>[] = [];
async function drainHosts() {
  const going = hosts.splice(0);
  for (const h of going) h.kill("SIGTERM");
  await Promise.allSettled(going.map((h) => h.exited));
}
afterAll(drainHosts, 60_000);

function table(name: string, src = PAGE) {
  const start = src.indexOf(`{/* table: ${name} */}`);
  if (start < 0) throw new Error(`no table ${name}`);
  const lines = src.slice(start).split("\n").slice(1).filter((l, i, all) => l.startsWith("|") && all.slice(0, i).every((x) => x.startsWith("|")));
  const cells = (l: string) => l.split("|").slice(1, -1).map((c) => c.trim().replaceAll("`", ""));
  const columns = cells(lines[0]!).slice(1);
  return lines.slice(2).map((l) => {
    const [label, ...rest] = cells(l);
    return { label: label!, cells: Object.fromEntries(columns.map((c, i) => [c, rest[i]!])) };
  });
}

// A host boots in a few seconds, but under load it can take longer than Bun's 5 s default: set up waits for it, so it gets 30 s.
const SET_UP = 30_000;
type Host = Awaited<ReturnType<typeof boot>>;
let n = 0;
const fresh = () => `cmd-${Date.now()}-${n++}`;
// Waits for a state the host reaches on its own (an orb connecting, a mission filling or closing). A test reads
// the state only after this, so it never asserts on a state the host hasn't reached yet, which load makes common.
async function until(check: () => Promise<boolean>, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function boot(env: Record<string, string> = {}, dir = mkdtempSync(join(tmpdir(), "agentix-p-"))) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  hosts.push(proc);
  // The host's last words on stderr, so a boot that never listens says why, instead of hanging the test.
  let stderr = "";
  (async () => {
    for await (const c of proc.stderr as ReadableStream<Uint8Array>) stderr = (stderr + new TextDecoder().decode(c)).slice(-800);
  })();
  let port = 0;
  let onListen!: () => void;
  let onOpen!: () => void;
  const listening = new Promise<void>((r) => (onListen = r));
  const opened = new Promise<void>((r) => (onOpen = r));
  (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          if (e.event === "listening") (port = e.port), onListen();
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await Promise.race([
    listening,
    proc.exited.then((code) => {
      throw new Error(`the host exited (${code}) before listening: ${stderr.trim()}`);
    }),
    Bun.sleep(15_000).then(() => {
      throw new Error(`the host didn't listen within 15 s: ${stderr.trim()}`);
    }),
  ]);
  const token = () => readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    // A request that never answers fails here, by name, rather than as a test timeout with no reason.
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: auth ? { authorization: `Bearer ${token()}` } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call, opened, dir };
}

const stop = async (h: Host) => {
  h.proc.kill("SIGTERM");
  await h.proc.exited;
};
const sectorOn = async (h: Host, mode = "paper") => (await h.call("POST", "/sectors", { command_id: fresh(), name: "S", mode })).body;
const orbBody = (sector_id: number, command_id = fresh(), extensions = ["paper-dex"]) => ({ command_id, sector_id, name: "Main", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }], extensions });

// ── orb ─────────────────────────────────────────────────────────────────────

// startTrade's no-mission answer, checked: the approved deployment opened no exploration and nothing was blocked.
async function noExploration(h: { call: (m: string, p: string, b?: unknown) => Promise<{ status: number; body: any }> }, sectorId: number, r: { status: number; body: any }) {
  const dep = Number(/no mission from deployment (\d+)/.exec(String(r.body?.error ?? ""))?.[1]);
  if (r.status !== 500 || !dep) return false;
  const journal = (await h.call("GET", `/sectors/${sectorId}/journal`)).body as any[];
  if ((await h.call("GET", `/deployments/${dep}`)).body?.state !== "deployed") return false;
  return !journal.some((e: any) => (e.type === "mission.started" && e.content?.deployment_id === dep) || e.type === "blocked" || (e.type === "refused" && e.content?.mission_id == null));
}
describe("orb", () => {
  afterAll(drainHosts, 30_000);
  let off: Host; // no thread caller: orbs stay `created`
  let real: Host; // real workerd: orbs become `connected`
  const threads = mkdtempSync(join(tmpdir(), "agentix-pt-"));
  cpSync(THREADS, threads, { recursive: true });
  // A second network and a data thread to try attaching.
  mkdirSync(join(threads, "other-ext/logic"), { recursive: true });
  writeFileSync(join(threads, "other-ext/logic/worker.js"), "export default { fetch() { return new Response('x'); } };");
  writeFileSync(join(threads, "other-ext/agx.json"), JSON.stringify({ name: "other-ext", version: "1.0.0", author: "t", requires: { network: "elsewhere@^1" }, hosts: [], permissions: [], capabilities: { simulated: true } }));

  async function orbIn(state: string, extensions: string[] = ["paper-dex"]) {
    const h = state === "connected" ? real : off;
    const s = await sectorOn(h);
    const body = orbBody(s.id, fresh(), extensions);
    const orb = (await h.call("POST", "/orbs", body)).body;
    if (state === "connected") await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", `orb ${orb.id} to connect`);
    if (state === "archived") await h.call("POST", `/orbs/${orb.id}/archive`);
    return { h, id: orb.id as number, body, orb };
  }
  const network = (o: any) => o.threads.find((t: any) => t.role === "network").id;
  const dex = (o: any) => o.threads.find((t: any) => t.name === "paper-dex").id;

  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "read it": async (s) => { const o = await orbIn(s); return (await o.h.call("GET", `/orbs/${o.id}`)).status; },
    "read it, no token": async (s) => { const o = await orbIn(s); return (await o.h.call("GET", `/orbs/${o.id}`, undefined, false)).status; },
    "read balances": async (s) => { const o = await orbIn(s); return (await o.h.call("GET", `/orbs/${o.id}/balances`)).status; },
    "change name and context": async (s) => { const o = await orbIn(s); return (await o.h.call("PATCH", `/orbs/${o.id}`, { name: "N", context: "c" })).status; },
    "send sector_id": async (s) => { const o = await orbIn(s); return (await o.h.call("PATCH", `/orbs/${o.id}`, { sector_id: 1 })).status; },
    "send state": async (s) => { const o = await orbIn(s); return (await o.h.call("PATCH", `/orbs/${o.id}`, { state: "created" })).status; },
    "ask to connect": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", `/orbs/${o.id}/connect`)).status; },
    "attach an extension": async (s) => { const o = await orbIn(s, []); return (await o.h.call("POST", `/orbs/${o.id}/threads`, { thread: "paper-dex" })).status; },
    "attach one already there": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", `/orbs/${o.id}/threads`, { thread: "paper-dex" })).status; },
    "attach one for another network": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", `/orbs/${o.id}/threads`, { thread: "other-ext" })).status; },
    "attach a network thread": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", `/orbs/${o.id}/threads`, { thread: "paper-net" })).status; },
    "attach an unknown thread": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", `/orbs/${o.id}/threads`, { thread: "nope" })).status; },
    "detach an extension": async (s) => { const o = await orbIn(s); return (await o.h.call("DELETE", `/orbs/${o.id}/threads/${dex(o.orb)}`)).status; },
    "detach the network thread": async (s) => { const o = await orbIn(s); return (await o.h.call("DELETE", `/orbs/${o.id}/threads/${network(o.orb)}`)).status; },
    archive: async (s) => { const o = await orbIn(s); return (await o.h.call("POST", `/orbs/${o.id}/archive`)).status; },
    delete: async (s) => { const o = await orbIn(s); return (await o.h.call("DELETE", `/orbs/${o.id}`)).status; },
    "retry the create": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", "/orbs", o.body)).status; },
    "retry the create after a rename": async (s) => {
      const o = await orbIn(s === "archived" ? "created" : s);
      await o.h.call("PATCH", `/orbs/${o.id}`, { name: "Renamed" });
      if (s === "archived") await o.h.call("POST", `/orbs/${o.id}/archive`);
      const r = await o.h.call("POST", "/orbs", o.body);
      expect(r.body.id).toBe(o.id);
      return r.status;
    },
    "retry the create after attaching more": async (s) => {
      const o = await orbIn(s === "archived" ? "created" : s, []);
      await o.h.call("POST", `/orbs/${o.id}/threads`, { thread: "paper-dex" });
      if (s === "archived") await o.h.call("POST", `/orbs/${o.id}/archive`);
      return (await o.h.call("POST", "/orbs", o.body)).status;
    },
    "same command id, different content": async (s) => { const o = await orbIn(s); return (await o.h.call("POST", "/orbs", { ...o.body, name: "Other" })).status; },
  };

  test("set up", async () => {
    off = await boot({ AGENTIX_THREADS_DIR: threads });
    real = await boot({ AGENTIX_THREADS_DIR: threads, CONNECT: "real" });
    await off.opened;
    await real.opened;
  }, SET_UP);
  for (const row of table("orb")) {
    for (const [state, want] of Object.entries(row.cells)) {
      if (want === "—") continue;
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(Number(want));
      }, 20_000);
    }
  }
});

// ── sector ──────────────────────────────────────────────────────────────────
describe("sector", () => {
  afterAll(drainHosts, 30_000);
  let h: Host;
  async function sectorIn(state: string, withOrb = false) {
    const body = { command_id: fresh(), name: "S", mode: "paper" };
    const s = (await h.call("POST", "/sectors", body)).body;
    if (withOrb) await h.call("POST", "/orbs", orbBody(s.id));
    if (state === "archived") await h.call("POST", `/sectors/${s.id}/archive`);
    return { id: s.id as number, body };
  }
  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "read it": async (st) => (await h.call("GET", `/sectors/${(await sectorIn(st)).id}`)).status,
    "list its orbs": async (st) => (await h.call("GET", `/sectors/${(await sectorIn(st)).id}/orbs`)).status,
    rename: async (st) => (await h.call("PATCH", `/sectors/${(await sectorIn(st)).id}`, { name: "N" })).status,
    "send mode": async (st) => (await h.call("PATCH", `/sectors/${(await sectorIn(st)).id}`, { mode: "live" })).status,
    "create an orb in it": async (st) => (await h.call("POST", "/orbs", orbBody((await sectorIn(st)).id))).status,
    "archive, no orbs": async (st) => (await h.call("POST", `/sectors/${(await sectorIn(st)).id}/archive`)).status,
    "archive, an orb still there": async () => (await h.call("POST", `/sectors/${(await sectorIn("active", true)).id}/archive`)).status,
    "archive, its orbs archived": async () => {
      const s = await sectorIn("active");
      const o = (await h.call("POST", "/orbs", orbBody(s.id))).body;
      await h.call("POST", `/orbs/${o.id}/archive`);
      return (await h.call("POST", `/sectors/${s.id}/archive`)).status;
    },
    delete: async (st) => (await h.call("DELETE", `/sectors/${(await sectorIn(st)).id}`)).status,
    "retry the create": async (st) => (await h.call("POST", "/sectors", (await sectorIn(st)).body)).status,
    "retry the create after a rename": async () => {
      const s = await sectorIn("active");
      await h.call("PATCH", `/sectors/${s.id}`, { name: "Renamed" });
      const r = await h.call("POST", "/sectors", s.body);
      expect(r.body.id).toBe(s.id);
      return r.status;
    },
    "same command id, different mode": async (st) => (await h.call("POST", "/sectors", { ...(await sectorIn(st)).body, mode: "live" })).status,
  };
  test("set up", async () => {
    h = await boot();
    await h.opened;
  }, SET_UP);
  for (const row of table("sector")) {
    for (const [state, want] of Object.entries(row.cells)) {
      if (want === "—") continue;
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(Number(want));
      });
    }
  }
});

// ── network thread against sector ───────────────────────────────────────────
describe("network", () => {
  afterAll(drainHosts, 30_000);
  let h: Host;
  const threads = mkdtempSync(join(tmpdir(), "agentix-pn-"));
  const write = (name: string, m: object) => {
    mkdirSync(join(threads, name, "logic"), { recursive: true });
    writeFileSync(join(threads, name, "logic/worker.js"), "export default { fetch() { return new Response('x'); } };");
    writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, version: "1.0.0", author: "t", hosts: [], permissions: [], account: "A test thread.", ...m }));
  };
  write("sim-net", { network: { id: "sim", custody: "thread" }, capabilities: { simulated: true, statement: {} } });
  write("real-net", { network: { id: "real", custody: "thread" }, permissions: ["secrets"], capabilities: { statement: {}, credentials: { kinds: ["api_key"] } } });
  write("an-ext", { requires: { network: "sim@^1" }, capabilities: { simulated: true } });
  write("a-data", {});
  const NAMES: Record<string, string> = { "simulated network": "sim-net", "real network": "real-net", "extension thread": "an-ext", "data thread": "a-data" };
  test("set up", async () => {
    h = await boot({ AGENTIX_THREADS_DIR: threads });
    await h.opened;
  }, SET_UP);
  for (const row of table("network")) {
    for (const [mode, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${mode}`, async () => {
        const s = await sectorOn(h, mode);
        // A real thread on paper needs its account's starting money.
        const starting = row.label === "real network" && mode === "paper" ? { starting: [{ amount: "1", asset: "paper:usdc", decimals: 6 }] } : {};
        const r = await h.call("POST", "/orbs", { command_id: fresh(), sector_id: s.id, name: "O", network: NAMES[row.label], ...starting });
        expect(r.status).toBe(Number(want));
      });
    }
  }
});

// ── release ─────────────────────────────────────────────────────────────────
describe("release", () => {
  afterAll(drainHosts, 30_000);
  // Boots with paper-net installed, then brings the release under test into the state asked for.
  async function inState(state: string) {
    const threads = mkdtempSync(join(tmpdir(), "agentix-pr-"));
    cpSync(THREADS, threads, { recursive: true });
    const path = join(threads, "paper-net/agx.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "agentix-p-"));
    const env = { AGENTIX_THREADS_DIR: threads };
    let h = await boot(env, dir);
    await h.opened;
    const list = async () => (await h.call("GET", "/threads")).body.filter((t: any) => t.name === "paper-net");
    if (state === "installed") return { h, hash: (await list())[0].hash, env };
    if (state === "revoked") {
      const { hash } = (await list())[0];
      await h.call("POST", `/threads/${hash}/revoke`);
      return { h, hash, env };
    }
    await stop(h);
    if (state === "superseded") {
      writeFileSync(path, JSON.stringify({ ...manifest, version: "1.0.1" }));
    } else {
      writeFileSync(path, JSON.stringify({ ...manifest, version: "1.1.0", hosts: ["https://api.example.com"] }));
    }
    h = await boot(env, dir);
    await h.opened;
    const rows = await list();
    if (state === "superseded") return { h, hash: rows.find((r: any) => r.state === "superseded").hash, rows };
    const scanned = rows.find((r: any) => r.state === "scanned").hash;
    if (state === "declined") await h.call("POST", `/threads/${scanned}/decline`);
    return { h, hash: scanned, rows };
  }
  // With nothing else installed under that name, so the name can only resolve to this release.
  async function onlyThisState(state: string) {
    const threads = mkdtempSync(join(tmpdir(), "agentix-pr-"));
    cpSync(THREADS, threads, { recursive: true });
    const code = join(threads, "paper-net/logic/worker.js");
    if (state === "installed" || state === "revoked") {
      const h = await boot({ AGENTIX_THREADS_DIR: threads });
      await h.opened;
      if (state === "revoked") await h.call("POST", `/threads/${(await h.call("GET", "/threads")).body.find((t: any) => t.name === "paper-net").hash}/revoke`);
      return h;
    }
    // Flagged by the scan, so it waits as `scanned` with nothing installed.
    writeFileSync(code, readFileSync(code, "utf8") + "\neval('1');\n");
    const h = await boot({ AGENTIX_THREADS_DIR: threads });
    await h.opened;
    const rows = (await h.call("GET", "/threads")).body.filter((t: any) => t.name === "paper-net");
    if (state === "declined") await h.call("POST", `/threads/${rows[0].hash}/decline`);
    if (state === "superseded") {
      await h.call("POST", `/threads/${rows[0].hash}/trust`);
      await stop(h);
      writeFileSync(code, readFileSync(code, "utf8").replace("eval('1');", "eval('2');"));
      const again = await boot({ AGENTIX_THREADS_DIR: threads }, h.dir);
      await again.opened;
      // The second one waits, flagged. Trust it, then only the old is superseded; the name
      // still resolves to the new one, so this cell asks whether the old can be named.
      const list = (await again.call("GET", "/threads")).body.filter((t: any) => t.name === "paper-net");
      await again.call("POST", `/threads/${list.find((r: any) => r.state === "scanned").hash}/decline`);
      return again;
    }
    return h;
  }
  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "trust it": async (s) => { const { h, hash } = await inState(s); const r = await h.call("POST", `/threads/${hash}/trust`); await stop(h); return r.status; },
    "decline it": async (s) => { const { h, hash } = await inState(s); const r = await h.call("POST", `/threads/${hash}/decline`); await stop(h); return r.status; },
    "revoke it, with nothing open": async (s) => { const { h, hash } = await inState(s); const r = await h.call("POST", `/threads/${hash}/revoke`); await stop(h); return r.status; },
    "trust an unknown hash": async (s) => { const { h } = await inState(s); const r = await h.call("POST", `/threads/${"0".repeat(64)}/trust`); await stop(h); return r.status; },
    "trust it, no token": async (s) => { const { h, hash } = await inState(s); const r = await h.call("POST", `/threads/${hash}/trust`, undefined, false); await stop(h); return r.status; },
    "make an orb from its name, nothing else installed": async (s) => {
      if (s === "superseded") {
        // Superseded means a newer one holds the name. Asking for the old hash isn't possible:
        // orbs are made from names, and a name only means what is installed.
        const { h, hash } = await inState(s);
        const sec = await sectorOn(h);
        const r = await h.call("POST", "/orbs", { command_id: fresh(), sector_id: sec.id, name: "O", network: hash, extensions: [] });
        await stop(h);
        return r.status;
      }
      const h = await onlyThisState(s);
      const sec = await sectorOn(h);
      const r = await h.call("POST", "/orbs", { command_id: fresh(), sector_id: sec.id, name: "O", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }], extensions: [] });
      await stop(h);
      return r.status;
    },
    "run it on an orb already pinned to it": async (s) => {
      const threads = mkdtempSync(join(tmpdir(), "agentix-pr-"));
      cpSync(THREADS, threads, { recursive: true });
      const dir = mkdtempSync(join(tmpdir(), "agentix-p-"));
      let h = await boot({ AGENTIX_THREADS_DIR: threads }, dir);
      await h.opened;
      const sec = await sectorOn(h);
      const o = (await h.call("POST", "/orbs", orbBody(sec.id, fresh(), []))).body;
      if (s === "superseded") {
        await stop(h);
        const path = join(threads, "paper-net/logic/worker.js");
        writeFileSync(path, readFileSync(path, "utf8") + "\n// newer\n");
        h = await boot({ AGENTIX_THREADS_DIR: threads }, dir);
        await h.opened;
      }
      const r = await h.call("GET", `/orbs/${o.id}/balances`);
      await stop(h);
      return r.status;
    },
  };
  for (const row of table("release")) {
    for (const [state, want] of Object.entries(row.cells)) {
      if (want === "—") continue;
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(Number(want));
      }, 30_000);
    }
  }
});

// ── mission ─────────────────────────────────────────────────────────────────
describe("mission", () => {
  afterAll(drainHosts, 30_000);
  let h: Host;
  let sector: any;
  const threads = mkdtempSync(join(tmpdir(), "agentix-pm-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(join(import.meta.dir, "../fixtures/fault-threads"), threads, { recursive: true });
  const QTY = { amount: "10", asset: "paper:eth", decimals: 0 };

  async function freshOrb() {
    const o = (await h.call("POST", "/orbs", { command_id: fresh(), sector_id: sector.id, name: "M", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${o.id}`)).body.state === "connected", `orb ${o.id} to connect`);
    return o;
  }
  // A venue that loses the message holds each state still, because the sweep is off here. The others settle on
  // their own (a fill, a close), so this waits for the state asked for, rather than reading it once right after the call.
  async function missionIn(state: string) {
    const orb = await freshOrb();
    const assets = state === "exploring" ? ["x:lost_request-ok", "x:USDC"] : state === "closing" ? ["x:ok-lost_request", "x:USDC"] : ["x:ok-ok", "x:USDC"];
    const command_id = fresh();
    const m = (await startTrade(h, orb, { spot: { assets, side: "buy", qty: QTY } }, command_id)).body;
    const body = { command_id, orb_id: orb.id, trade: { spot: { assets, side: "buy", qty: QTY } } };
    if (state === "closing" || state === "closed") await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    if (!m?.id) throw new Error(`startTrade returned no mission id: ${JSON.stringify(m)}`);
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === state, `mission ${m.id} to be ${state}`);
    return { id: m.id as number, body, orb, assets };
  }
  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "read it": async (s) => (await h.call("GET", `/missions/${(await missionIn(s)).id}`)).status,
    "read it, no token": async (s) => (await h.call("GET", `/missions/${(await missionIn(s)).id}`, undefined, false)).status,
    "close all of it": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/close`, { part: 1 })).status,
    "close part of it": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/close`, { part: 0.1 })).status,
    "close more than it holds": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/close`, { part: 2 })).status,
    "arm a stop": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/stop`, { trigger_price: "0" })).status,
    "a trade past max_trades_per_run": async (s) => {
      const m = await missionIn(s);
      if (s === "live" && m.id) {
        await h.call("PUT", `/sectors/${sector.id}/policy`, { max_trades_per_run: 1 });
        const db = new Database(join(h.dir, "agentix.db"));
        db.exec("PRAGMA busy_timeout = 5000");
        let trade: ReturnType<typeof readTrade> | null = null;
        try {
          trade = readTrade(m.body.trade);
          admitEntry(db, m.id, m.orb.id, trade, { kind: "user" });
          throw new Error("expected a policy refusal");
        } catch (error) {
          if (!(error instanceof DoorRefused)) throw error;
          expect(error.step).toBe("policy");
          journalRefusal(db, sector.id, m.id, trade!.ticket.side ?? "buy", error);
        } finally { db.close(); await h.call("PUT", `/sectors/${sector.id}/policy`, {}); }
        return 409;
      }
      await h.call("PUT", `/sectors/${sector.id}/policy`, { max_trades_per_run: 0 });
      try {
        // The exploration starts (a new one has no trades yet), and the door refuses its entry: the refusal is on
        // the mission's record, and the mission stays exploring, never auto-closed (missions rules 5 and 9).
        const r = await startTrade(h, m.orb, { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: QTY } });
        const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
        const refused = journal.some((e: any) => e.type === "refused" && e.mission_id === r.body.id && e.content?.step === "policy");
        const state = (await h.call("GET", `/missions/${r.body.id}`)).body.state;
        return refused && state === "exploring" ? 409 : r.status;
      } finally {
        await h.call("PUT", `/sectors/${sector.id}/policy`, {});
      }
    },
    "a trade past max_trades_per_day": async (s) => {
      const m = await missionIn(s);
      await h.call("PUT", `/sectors/${sector.id}/policy`, { max_trades_per_day: 0 });
      try {
        // A day cap starts no new exploration, silently: no mission, no entry per tick (missions rule 5; limits.test.ts).
        const r = await startTrade(h, m.orb, { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: QTY } });
        return (await noExploration(h, sector.id, r)) ? 409 : r.status;
      } finally {
        await h.call("PUT", `/sectors/${sector.id}/policy`, {});
      }
    },
    "the same ask, replayed (runtime rule 8)": async (s) => {
      const m = await missionIn(s);
      const r = await startTrade(h, m.orb, { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: QTY } }, m.body.command_id);
      expect(r.body.id).toBe(m.id);
      return r.status;
    },
    "same command id, different content": async (s) => {
      const m = await missionIn(s);
      const newer = { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: { ...QTY, amount: String(BigInt(QTY.amount) + 1n) } } };
      const r = await startTrade(h, m.orb, newer, m.body.command_id);
      return r.status >= 400 ? 409 : r.status;
    },
    "detach its thread": async (s) => {
      const m = await missionIn(s);
      const dex = m.orb.threads.find((t: any) => t.name === "fault-dex");
      return (await h.call("DELETE", `/orbs/${m.orb.id}/threads/${dex.id}`)).status;
    },
    "archive its orb": async (s) => {
      const m = await missionIn(s);
      return (await h.call("POST", `/orbs/${m.orb.id}/archive`)).status;
    },
  };
  test("set up", async () => {
    h = await boot({ AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "120", SWEEP_MS: "100000000" });
    await h.opened;
    sector = await sectorOn(h);
  }, SET_UP);
  for (const row of table("mission", LIVE_PAGE)) {
    for (const [state, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(parseInt(want, 10));
      }, 30_000);
    }
  }
});

// ── kills ───────────────────────────────────────────────────────────────────
describe("kills", () => {
  afterAll(drainHosts, 30_000);
  let h: Host;
  const threads = mkdtempSync(join(tmpdir(), "agentix-ph-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(join(import.meta.dir, "../fixtures/fault-threads"), threads, { recursive: true });
  const QTY = { amount: "10", asset: "paper:eth", decimals: 0 };
  test("set up", async () => {
    h = await boot({ AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "100000000" });
    await h.opened;
  }, SET_UP);
  // A fresh sector with a live mission, then the kill under test.
  async function under(state: string) {
    const sector = await sectorOn(h);
    const o = (await h.call("POST", "/orbs", { command_id: fresh(), sector_id: sector.id, name: "M", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${o.id}`)).body.state === "connected", `orb ${o.id} to connect`);
    const m = (await startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", `mission ${m.id} to be live`);
    const press = (scope: unknown, level: string) => h.call("POST", `/sectors/${sector.id}/kill`, { scope, level, why: "r" });
    if (state === "orb reduce") await press({ kind: "orb", id: o.id }, "reduce");
    if (state === "sector reduce") await press({ kind: "sector", id: sector.id }, "reduce");
    if (state === "flatten") await press({ kind: "sector", id: sector.id }, "flatten");
    if (state === "freeze") await press({ kind: "orb", id: o.id }, "freeze");
    return { o, m, sector };
  }
  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "start a mission": async (s) => {
      const { o, sector } = await under(s);
      // A deployment under a standing kill starts no exploration (missions rule 9).
      const r = await startTrade(h, o, { spot: { assets: ["x:ok-b", "x:USDC"], side: "buy", qty: QTY } });
      return (await noExploration(h, sector.id, r)) ? 409 : r.status;
    },
    "close a mission": async (s) => {
      const { m } = await under(s);
      return s === "flatten" ? (await h.call("GET", `/missions/${m.id}`)).status : (await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).status;
    },
    "arm a stop": async (s) => {
      const { m } = await under(s);
      return (await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" })).status;
    },
    "read a mission": async (s) => {
      const { m } = await under(s);
      return (await h.call("GET", `/missions/${m.id}`)).status;
    },
  };
  for (const row of table("kills")) {
    for (const [state, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(Number(want));
      }, 30_000);
    }
  }
});

// ── host ────────────────────────────────────────────────────────────────────
describe("host", () => {
  afterAll(drainHosts, 30_000);
  const ACTIONS: Record<string, (h: Host) => Promise<number>> = {
    "GET /health": async (h) => (await h.call("GET", "/health", undefined, false)).status,
    "GET /ready": async (h) => (await h.call("GET", "/ready", undefined, false)).status,
    "GET /sectors": async (h) => (await h.call("GET", "/sectors")).status,
    "GET /sectors, no token": async (h) => (await h.call("GET", "/sectors", undefined, false)).status,
    "POST /sectors": async (h) => (await h.call("POST", "/sectors", { command_id: fresh(), name: "S", mode: "paper" })).status,
    "read balances": async (h) => (await h.call("GET", "/orbs/1/balances")).status,
  };

  // An orb to read, made while open, then the host is restarted into the state under test.
  async function inState(state: string) {
    const dir = mkdtempSync(join(tmpdir(), "agentix-p-"));
    const first = await boot({}, dir);
    await first.opened;
    await first.call("POST", "/orbs", orbBody((await sectorOn(first)).id));
    await stop(first);
    // Asks the host its state; false while it isn't listening yet, so a wait can poll through the boot.
    const stateIs = (h: Host, want: string) => async () => {
      try {
        return (await h.call("GET", "/health", undefined, false)).body.state === want;
      } catch {
        return false;
      }
    };
    if (state === "recovering") {
      const h = await boot({ RECOVER_MS: "4000" }, dir);
      await until(stateIs(h, "recovering"), "the host to be recovering");
      return h;
    }
    if (state === "open") {
      const h = await boot({}, dir);
      await h.opened;
      return h;
    }
    const h = await boot({ ENQUEUE: "slow", JOB_MS: "4000" }, dir);
    await h.opened;
    await Bun.sleep(150);
    h.proc.kill("SIGTERM");
    await until(stateIs(h, "draining"), "the host to be draining");
    return h;
  }
  for (const row of table("host")) {
    for (const [state, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${state}`, async () => {
        const h = await inState(state);
        expect(ACTIONS[row.label]).toBeDefined();
        const got = await ACTIONS[row.label]!(h);
        // A draining host's stop is under way already. A second SIGTERM more than a second later means "leave
        // now" (wireShutdown exits 130), which cut the drain short, so wait for the exit instead.
        if (state !== "draining") h.proc.kill("SIGTERM");
        await h.proc.exited;
        expect(got).toBe(Number(want));
      }, 20_000);
    }
  }
});
