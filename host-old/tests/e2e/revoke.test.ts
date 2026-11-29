// Build plan 3.2c, from docs/reference/laws/kill-switch.mdx#revoking-trust: nothing new opens through a
// revoked release, it stays up only to close, then it stops and can't run again.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { Refusal } from "../../src/tradespace/errors";
import { raiseKill } from "../../src/trading/kills";
import { revokeRelease } from "../../src/trading/revoking";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const QTY = { amount: "100000000000000000", asset: "paper:eth", decimals: 18 };
const PAIR = ["paper:eth", "paper:usdc"];
const START = [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }];
const procs: { kill(): void; exited: Promise<number> }[] = [];
let n = 0;
const cmd = () => `cmd-revoke-${Date.now()}-${n++}`;

afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill();
    await p.exited;
  }
});

async function until(check: () => Promise<boolean>, what: string, ms = 12_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
}

async function boot(dir: string, threads: string) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100" }, stdout: "pipe", stderr: "ignore" });
  procs.push(proc);
  let port = 0;
  const reader = proc.stdout.getReader();
  let tail = "";
  while (!(port && tail.includes('"state":"open"'))) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    port = Number(/"port":(\d+)/.exec(tail)?.[1] ?? 0);
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call };
}

/** A paper orb on the shipped threads: `paper-net` for its network, and `paper-dex` trading through it. */
async function world() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-rev-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-revt-"));
  cpSync(join(import.meta.dir, "../../../threads"), threads, { recursive: true });
  const h = await boot(dir, threads);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "paper-net", extensions: ["paper-dex"], starting: START })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  const release = async (name: string) => (await h.call("GET", "/threads")).body.find((t: any) => t.name === name);
  const stateOf = async (hash: string) => (await h.call("GET", "/threads")).body.find((t: any) => t.hash === hash).state;
  const kills = async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[];
  const getOrb = async () => (await h.call("GET", `/orbs/${orb.id}`)).body;
  const open = async () => {
    const m = await startTrade(h, orb, { spot: { assets: PAIR, side: "buy", qty: QTY } });
    await until(async () => (await h.call("GET", `/missions/${m.body.id}`)).body.state === "live", "live");
    return m.body;
  };
  const close = async (id: number) => {
    await h.call("POST", `/missions/${id}/close`, { part: 1 });
    await until(async () => (await h.call("GET", `/missions/${id}`)).body.state === "closed", "closed");
  };
  const sandboxes = async () => (await h.call("GET", "/sandboxes")).body as any[];
  return { ...h, dir, threads, sector, orb, release, stateOf, kills, getOrb, open, close, sandboxes };
}

describe("with nothing open", () => {
  test("an extension is revoked at once: it leaves the orb, which carries on, and no kill stands", async () => {
    const w = await world();
    const { hash } = await w.release("paper-dex");
    const r = await w.call("POST", `/threads/${hash}/revoke`);
    expect([r.status, r.body.state]).toEqual([200, "revoked"]);
    expect(await w.kills()).toEqual([]);
    const o = await w.getOrb();
    expect(o.state).toBe("connected");
    expect(o.threads.find((t: any) => t.name === "paper-dex").state).toBe("detached");
  }, 40_000);

  test("a network thread takes its orb with it, since it can't be swapped, and its record stays", async () => {
    const w = await world();
    const { hash } = await w.release("paper-net");
    expect((await w.call("POST", `/threads/${hash}/revoke`, {})).body.state).toBe("revoked");
    expect((await w.getOrb()).state).toBe("archived");
    expect((await w.sandboxes()).filter((s) => s.orb_id === w.orb.id)).toEqual([]);
    expect((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body.some((e: any) => e.type === "kill" && e.content.reason === "trust_revoked")).toBe(true);
  }, 40_000);

  test("nothing new can use it, and revoking again changes nothing", async () => {
    const w = await world();
    const { hash } = await w.release("paper-dex");
    await w.call("POST", `/threads/${hash}/revoke`);
    expect((await w.call("POST", `/orbs/${w.orb.id}/threads`, { thread: "paper-dex" })).status).toBe(400);
    expect((await w.call("POST", "/orbs", { command_id: cmd(), sector_id: w.sector.id, name: "Two", network: "paper-net", extensions: ["paper-dex"], starting: START })).status).toBe(400);
    expect((await w.call("POST", `/threads/${hash}/revoke`)).body.state).toBe("revoked");
  }, 40_000);
});

describe("with a position open", () => {
  test("nothing new opens, it stays up to close, you can't lift it, and the last close ends it", async () => {
    const w = await world();
    const m = await w.open();
    const { hash } = await w.release("paper-dex");
    expect((await w.call("POST", `/threads/${hash}/revoke`)).body.state).toBe("revoking");
    const [kill] = await w.kills();
    expect([kill.reason, kill.level, kill.scope]).toEqual(["trust_revoked", "reduce", { kind: "release", hash }]);
    // Nothing new opens on its orbs (trust.mdx rule 1). A revoking release is no longer installed (state-machine.mdx:
    // installed → revoking), so a new trade naming it is refused at deploy, by name (codes.mdx connection.missing_trade:
    // "No installed thread trades the named mode"), and no mission starts.
    const started = async () => ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e) => e.type === "mission.started").length;
    const before = await started();
    const refused = await startTrade(w, w.orb, { spot: { assets: PAIR, side: "buy", qty: QTY } });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("no installed thread trades spot as paper-dex");
    await Bun.sleep(2_500); // schedule ticks pass, and still nothing starts
    expect(await started()).toBe(before);
    expect((await w.call("POST", `/sectors/${w.sector.id}/lift`, { id: kill.id })).status).toBeGreaterThanOrEqual(400);
    expect(await w.kills()).toHaveLength(1);
    expect((await w.getOrb()).threads.find((t: any) => t.name === "paper-dex").state).toBe("attached");
    await Bun.sleep(300);
    expect(await w.stateOf(hash)).toBe("revoking");
    await w.close(m.id);
    await until(async () => (await w.stateOf(hash)) === "revoked", "it to end");
    expect(await w.kills()).toEqual([]);
    expect((await w.getOrb()).threads.find((t: any) => t.name === "paper-dex").state).toBe("detached");
  }, 40_000);

  // proves: threads/trust.5
  // 9.3 Q5: GET /threads gains `waiting` for a revoking release, each attached
  // orb that nothingOpen rejects, with that refusal's message; empty means it can finish.
  test("a revoking release lists the orbs it waits on, each with why", async () => {
    const w = await world();
    const m = await w.open();
    const { hash } = await w.release("paper-dex");
    await w.call("POST", `/threads/${hash}/revoke`);
    const r = await w.release("paper-dex");
    expect(r.state).toBe("revoking");
    // Each orb it waits on, with why: the why names that orb and the mission whose position holds it open.
    expect(r.waiting).toEqual([expect.objectContaining({ orb_id: w.orb.id })]);
    expect(r.waiting[0].message).toContain(`orb ${w.orb.id}`);
    expect(r.waiting[0].message).toMatch(new RegExp(`\\b${m.id}\\b`));
    await w.close(m.id);
    await until(async () => (await w.release("paper-dex")).state === "revoked", "it to end");
    const ended = await w.release("paper-dex");
    expect(ended.waiting).toBeUndefined(); // a finished release carries no waiting list.
  }, 40_000);


  test("flatten closes it without you", async () => {
    const w = await world();
    const m = await w.open();
    const { hash } = await w.release("paper-dex");
    await w.call("POST", `/threads/${hash}/revoke`, { flatten: true });
    await until(async () => (await w.call("GET", `/missions/${m.id}`)).body.state === "closed", "the flatten", 20_000);
    await until(async () => (await w.stateOf(hash)) === "revoked", "it to end", 20_000);
    expect(await w.kills()).toEqual([]);
  }, 60_000);

  test("a second revoke moves reduce up to flatten", async () => {
    const w = await world();
    await w.open();
    const { hash } = await w.release("paper-dex");
    await w.call("POST", `/threads/${hash}/revoke`);
    await w.call("POST", `/threads/${hash}/revoke`, { flatten: true });
    expect((await w.kills()).map((k) => k.level).sort()).toEqual(["flatten", "reduce"]);
  }, 40_000);

  test("a network waits for what trades through its extension, then the orb goes", async () => {
    const w = await world();
    const m = await w.open();
    const { hash } = await w.release("paper-net");
    expect((await w.call("POST", `/threads/${hash}/revoke`)).body.state).toBe("revoking");
    expect((await w.getOrb()).state).toBe("connected");
    await w.close(m.id);
    await until(async () => (await w.stateOf(hash)) === "revoked", "it to end");
    expect((await w.getOrb()).state).toBe("archived");
  }, 40_000);

  test("it leaves each orb as that orb clears, and ends with the last", async () => {
    const w = await world();
    const m = await w.open();
    const two = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: w.sector.id, name: "Two", network: "paper-net", extensions: ["paper-dex"], starting: START })).body;
    const { hash } = await w.release("paper-dex");
    await w.call("POST", `/threads/${hash}/revoke`);
    const dexOn = async (id: number) => (await w.call("GET", `/orbs/${id}`)).body.threads.find((t: any) => t.name === "paper-dex").state;
    await until(async () => (await dexOn(two.id)) === "detached", "the clear orb to be left");
    expect(await dexOn(w.orb.id)).toBe("attached");
    expect(await w.stateOf(hash)).toBe("revoking");
    await w.close(m.id);
    await until(async () => (await w.stateOf(hash)) === "revoked", "it to end");
  }, 40_000);

  test("a restart carries on, and a newer version of the name waits for your trust", async () => {
    const w = await world();
    const m = await w.open();
    const { hash } = await w.release("paper-dex");
    await w.call("POST", `/threads/${hash}/revoke`);
    w.proc.kill();
    await w.proc.exited;
    const manifest = join(w.threads, "paper-dex/agx.json");
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), version: "9.0.0" }));
    const again = await boot(w.dir, w.threads);
    const threads = (await again.call("GET", "/threads")).body.filter((t: any) => t.name === "paper-dex");
    expect(threads.map((t: any) => t.state).sort()).toEqual(["revoking", "scanned"]);
    expect((await again.call("GET", `/sectors/${w.sector.id}/kills`)).body.map((k: any) => k.reason)).toContain("trust_revoked");
    await again.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => (await again.call("GET", "/threads")).body.find((t: any) => t.hash === hash).state === "revoked", "it to end", 20_000);
  }, 60_000);
});

describe("the record", () => {
  const db = () => {
    const d = new Database(":memory:", { strict: true });
    d.run("PRAGMA foreign_keys = ON");
    migrate(d);
    return d;
  };
  const add = (d: Database, state: string) => d.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-dex', '1.0.0', ?, ?, 1)", [readFileSync(join(import.meta.dir, "../../../threads/paper-dex/agx.json"), "utf8"), state]);

  test("what never had your trust can't lose it", () => {
    const d = db();
    expect(() => revokeRelease(d, "h", {})).toThrow(Refusal);
    add(d, "scanned");
    expect(() => revokeRelease(d, "h", {})).toThrow("no trust to revoke");
  });

  test("an old release still pinned on an orb can be revoked", () => {
    const d = db();
    add(d, "superseded");
    revokeRelease(d, "h", {});
    expect(d.query("SELECT state FROM thread_registry").get()).toEqual({ state: "revoking" });
  });

  test("only you raise it: no agent or host", () => {
    const d = db();
    d.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    const raise = (kind: "user" | "compliance" | "host") => raiseKill(d, 1, { reason: "trust_revoked", scope: { kind: "release", hash: "h" }, why: "x" }, { kind });
    for (const kind of ["compliance", "host"] as const) expect(() => raise(kind)).toThrow(`${kind} can't raise`);
    expect(raise("user").reason).toBe("trust_revoked");
  });

  test("the migration keeps every release and what points at it", () => {
    const d = new Database(":memory:", { strict: true });
    d.run("PRAGMA foreign_keys = ON");
    migrate(d, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0020-revoking")));
    add(d, "installed");
    d.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    d.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    d.run("INSERT INTO threads (orb_id, release_hash, name, role, state, created_at) VALUES (1, 'h', 'n', 'network', 'attached', 1)");
    migrate(d);
    expect(d.query("SELECT r.state, t.name FROM threads t JOIN thread_registry r ON r.hash = t.release_hash").all()).toEqual([{ state: "installed", name: "n" }]);
    expect(d.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => d.run("INSERT INTO threads (orb_id, release_hash, name, role, state, created_at) VALUES (1, 'gone', 'x', 'extension', 'attached', 1)")).toThrow();
    expect(() => d.run("UPDATE thread_registry SET name = 'other'")).toThrow("never changes");
    d.run("UPDATE thread_registry SET state = 'revoking'");
  });
});
