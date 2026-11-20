// 6.8b Spike 1: can a composer program in workerd hold rooms open and still be
// stopped by a kill at once? Scratch only. Run: bun context/spikes/6.8b-1/spike.ts
import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../../../host-old/src/infrastructure/database";
import { checkStart, Refused } from "../../../host-old/src/trading/door";
import { raiseKill } from "../../../host-old/src/trading/kills";

const TMP = "/tmp/claude-501/w3-spike1";
const SOCK = join(TMP, "spike.w");
const now = () => performance.now();

// ---------- Phase A: workerd worker holding 5 rooms open ----------
async function phaseA() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  const wasm = readFileSync("packages/composer/dist/composer.wasm");
  console.log(`wasm: ${wasm.length} bytes, imports-none verified at build`);

  writeFileSync(join(TMP, "composer.wasm"), wasm);
  const caseFile = JSON.parse(readFileSync("packages/spec/cases/strategy-trend-trade.json", "utf8"));
  const passing = caseFile.find((c: { refused_by?: string; step?: string }) => !c.refused_by && !c.step);
  if (!passing) throw new Error("no passing trend-trade case");
  const stratB64 = Buffer.from(JSON.stringify(passing.strategy)).toString("base64");
  console.log(`strategy: ${passing.name} (${stratB64.length} b64 chars)`);
  const entry = `// generated spike entry: the real composer.wasm as a worker module (6.1e's mechanism),
// holds streams, loops composer_next
import wasmMod from "./composer.wasm";
const STRAT_B64 = "${stratB64}";
let instance = null, ticks = 0, lastLen = -1, errors = 0, streams = 0, loaded = null;
let loopStarted = false;
function writeStr(s) {
  const bytes = new TextEncoder().encode(s);
  const ptr = instance.exports.composer_alloc(bytes.length);
  new Uint8Array(instance.exports.memory.buffer).set(bytes, ptr);
  return [ptr, bytes.length];
}
function readU64(r) {
  const ptr = Number(r >> 32n), len = Number(r & 0xffffffffn);
  const s = new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer, ptr, len));
  instance.exports.composer_free(ptr, len);
  return [s, len];
}
function ensureBoot() {
  if (instance) return;
  instance = new WebAssembly.Instance(wasmMod, {});
  const bytes = Uint8Array.from(atob(STRAT_B64), (c) => c.charCodeAt(0));
  const [fp, fl] = writeStr(new TextDecoder().decode(bytes));
  const [sp, sl] = writeStr("null");
  const [out] = readU64(instance.exports.composer_load(fp, fl, sp, sl));
  instance.exports.composer_free(fp, fl);
  instance.exports.composer_free(sp, sl);
  loaded = JSON.parse(out);
}
// The deployment loop: composer_next every 25ms, read the answer, free it.
function ensureLoop() {
  if (loopStarted) return;
  loopStarted = true;
  setInterval(() => {
    if (!instance) return;
    try {
      const r = instance.exports.composer_next();
      const ptr = Number(r >> 32n), len = Number(r & 0xffffffffn);
      const mem = new Uint8Array(instance.exports.memory.buffer, ptr, len);
      lastLen = len;
      void mem[0];
      instance.exports.composer_free(ptr, len);
      ticks++;
    } catch { errors++; }
  }, 25);
}
export default {
  async fetch(req) {
    ensureBoot();
    const url = new URL(req.url);
    if (url.pathname === "/room") {
      streams++;
      ensureLoop(); // bound to this request's life: the stream stays open, so the loop lives
      let timer;
      const s = new ReadableStream({
        start(c) {
          c.enqueue("open\\n");
          timer = setInterval(() => { try { c.enqueue("beat\\n"); } catch {} }, 100);
        },
        cancel() { clearInterval(timer); streams--; },
      });
      return new Response(s, { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname === "/stats") return Response.json({ streams, ticks, lastLen, errors, hasWasm: !!instance, rooms: loaded && loaded.rooms ? loaded.rooms.length : null, refused: loaded && loaded.refused ? loaded.refused : null });
    return new Response("no", { status: 404 });
  },
};
`;
  writeFileSync(join(TMP, "composer.js"), entry);
  writeFileSync(
    join(TMP, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .thread)],
  sockets = [(name = "http", address = "unix:${SOCK}", http = (), service = "main")],
);
const thread :Workerd.Worker = (
  modules = [(name = "composer.js", esModule = embed "composer.js"), (name = "composer.wasm", wasm = embed "composer.wasm")],
  compatibilityDate = "2026-08-01",
);
`
  );
  const workerd = "/Users/kelvx/Dev/projects/hackathons/agentix-68b-host/host-old/node_modules/workerd/bin/workerd";
  const tSpawn0 = now();
  const proc = Bun.spawn([workerd, "serve", join(TMP, "config.capnp")], {
    stdout: "ignore",
    stderr: "pipe",
    env: {},
    cwd: TMP,
  });
  let stderr = "";
  (async () => {
    for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
      stderr += new TextDecoder().decode(chunk);
    }
  })();

  const get = (p: string) => fetch(`http://spike${p}`, { unix: SOCK } as Record<string, unknown>);
  const tReady0 = now();
  let stats: { streams: number; ticks: number; lastLen: number; errors: number; hasWasm: boolean; rooms: number | null; refused: unknown } | null = null;
  for (let i = 0; i < 200; i++) {
    if (existsSync(SOCK)) {
      try {
        const r = await get("/stats");
        if (r.ok) {
          stats = (await r.json()) as typeof stats;
          break;
        }
      } catch {}
    }
    await Bun.sleep(100);
  }
  const readyMs = now() - tReady0;
  if (!stats) throw new Error(`worker never ready. stderr: ${stderr.slice(-1500)}`);
  console.log(`worker ready in ${readyMs.toFixed(0)}ms (spawn-to-ready ${(now() - tSpawn0).toFixed(0)}ms):`, JSON.stringify(stats));
  if (!stats?.rooms) throw new Error(`strategy did not load: ${JSON.stringify(stats?.refused)}`);

  // Hold five rooms open: five concurrent streaming fetches, first chunk each.
  const readers = await Promise.all(
    [0, 1, 2, 3, 4].map(async (n) => {
      const r = await get(`/room?n=${n}`);
      if (!r.ok || !r.body) throw new Error(`room ${n}: ${r.status}`);
      const reader = r.body.getReader();
      const first = await reader.read();
      if (first.done) throw new Error(`room ${n} closed at once`);
      return reader;
    })
  );
  const held = (await (await get("/stats")).json()) as typeof stats;
  const t0 = now();
  await Bun.sleep(500);
  const t1 = now();
  const later = (await (await get("/stats")).json()) as typeof stats;
  console.log(`5 streams held open (worker reports streams=${held.streams}); ticks ${held.ticks} -> ${later.ticks} over ${(t1 - t0).toFixed(0)}ms; lastLen=${later.lastLen} errors=${later.errors}`);
  if (held.streams !== 5) throw new Error(`expected 5 held streams, saw ${held.streams}`);
  if (later.ticks <= held.ticks) throw new Error("wasm loop is not running while rooms are held");

  // (a) host stops the worker: SIGTERM, up to 2000ms like stopNow, else SIGKILL.
  const tKill0 = now();
  proc.kill("SIGTERM");
  const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(2000).then(() => false)]);
  let how = "SIGTERM";
  if (!exited) {
    proc.kill("SIGKILL");
    await proc.exited;
    how = "SIGKILL";
  }
  const killMs = now() - tKill0;
  console.log(`stop: ${how} -> gone in ${killMs.toFixed(1)}ms (5 streams cut)`);
  await Promise.all(
    readers.map(async (r) => {
      try {
        await Promise.race([r.read().catch(() => ({ done: true })), Bun.sleep(1500)]);
      } catch {}
      try {
        await r.cancel();
      } catch {}
    })
  );

  // Control: a fresh worker with no rooms held. SIGTERM alone, up to 5s.
  const SOCK2 = join(TMP, "spike2.w");
  writeFileSync(
    join(TMP, "config2.capnp"),
    readFileSync(join(TMP, "config.capnp"), "utf8").replace(SOCK, SOCK2)
  );
  const proc2 = Bun.spawn([workerd, "serve", join(TMP, "config2.capnp")], {
    stdout: "ignore",
    stderr: "ignore",
    env: {},
    cwd: TMP,
  });
  const get2 = (p: string) => fetch(`http://spike${p}`, { unix: SOCK2 } as Record<string, unknown>);
  let ready2 = false;
  for (let i = 0; i < 200; i++) {
    try {
      const r = await get2("/stats");
      if (r.ok) {
        await r.json();
        ready2 = true;
        break;
      }
    } catch {}
    await Bun.sleep(100);
  }
  let idleMs = -1,
    idleHow = "SIGTERM";
  if (ready2) {
    const tIdle0 = now();
    proc2.kill("SIGTERM");
    const idleExited = await Promise.race([proc2.exited.then(() => true), Bun.sleep(5000).then(() => false)]);
    if (!idleExited) {
      proc2.kill("SIGKILL");
      await proc2.exited;
      idleHow = "SIGKILL";
    }
    idleMs = now() - tIdle0;
  } else {
    proc2.kill("SIGKILL");
    await proc2.exited;
    idleHow = "never-ready";
  }
  console.log(`control (no rooms held): ${idleHow} -> gone in ${idleMs.toFixed(1)}ms`);
  return { readyMs, killMs, how, idleMs, idleHow };
}

// ---------- Phase B: flatten kill -> door refuses the next order ----------
function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const t = Date.now();
  const manifest = readFileSync("host-old/tests/fixtures/fault-threads/fault-dex/agx.json", "utf8");
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [t]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [t]);
  db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', ?, 'installed', ?)", ["rel-a", "fault-dex-1", manifest, t]);
  db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (?, ?, ?, 'fault-dex', 'extension', 'attached', ?)", [1, 1, "rel-a", t]);
  return db;
}

function phaseB() {
  const pre = world();
  checkStart(pre, { orb_id: 1, assets: ["x:new", "x:USDC"], mode: "spot" }); // must pass before the kill
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const db = world();
    const t0 = now();
    raiseKill(db, 1, { reason: "pressed", scope: { kind: "orb", id: 1 }, level: "flatten", detail: `spike-${i}`, why: "spike flatten" }, { kind: "user" });
    let threw = false;
    try {
      checkStart(db, { orb_id: 1, assets: ["x:new", "x:USDC"], mode: "spot" });
    } catch (e) {
      if (e instanceof Refused) threw = true;
      else throw e;
    }
    const dt = now() - t0;
    if (!threw) throw new Error("door did not refuse under flatten");
    samples.push(dt);
  }
  samples.sort((a, b) => a - b);
  console.log(`raise flatten + refused next start: ${samples.map((s) => s.toFixed(2)).join(", ")} ms (median ${samples[2]!.toFixed(2)}ms)`);
  return samples[2]!;
}

const a = await phaseA();
const b = phaseB();
console.log("SPIKE DONE", JSON.stringify({ stopMs: +a.killMs.toFixed(1), stopHow: a.how, idleStopMs: +a.idleMs.toFixed(1), idleStopHow: a.idleHow, readyMs: +a.readyMs.toFixed(0), doorRefuseMs: +b.toFixed(2) }));
