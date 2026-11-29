// Permutations (part 1/3): orb, sector, network, release.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { THREADS, LIVE_PAGE, SET_UP, type Host, drainHosts, table, fresh, until, boot, stop, sectorOn, orbBody, noExploration } from "../fixtures/permutations-harness";
import { installEverythingOver } from "../fixtures/install";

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
    await installEverythingOver(h.call, s.id);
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