// Spike 3 (build plan 6.6a): fifty copies of a group's state under `each`. Fifty coins, one copy of a group per coin,
// 1,000 cycles of one-minute bars through the composer's calls, as the host drives them: a message per coin, then
// `next()` (a gather of one job per coin), `answer()`, and `next()` (the commit). Measures the state each coin keeps
// (the save, in bytes), the memory the module holds, and the time per cycle.
//
// Decides (plan): copies as full state per coin if under 1 MB and 5 ms per cycle; otherwise the numbers go to 10.2.
//
// The strategy is the fifty-coin breakout of the spec (strategy-breakout-fifty.json) without its `all` wake and its
// ranking block, which are 6.6b's. Its breakout, its order and its function are the same shape: one copy per coin,
// one function called with `{ jobs }`, one buy per copy, bound once. The buy's deadline is a day, so no ask times out
// inside the run.
//
// Run: bun run context/reports/6.6a/spike3-copies.ts   (after `bun run build:composer`)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadavg } from "node:os";

const WASM = process.env.SPIKE_WASM ?? join(import.meta.dir, "../../../packages/composer/dist/composer.wasm");
const COINS = 50;
const CYCLES = Number(process.env.SPIKE_CYCLES ?? 1000); // the recorded run is 1000; the override is for a short check
const WINDOW = 50;

// The profile build (cargo feature `profile`) imports two clocks: the process CPU time and wall time, in µs.
const clocks = {
  cpu_us: () => {
    const u = process.cpuUsage();
    return u.user + u.system;
  },
  wall_us: () => performance.now() * 1000,
};
const wasm = await WebAssembly.instantiate(readFileSync(WASM), { env: clocks });
const exports = wasm.instance.exports as Record<string, any>;
const memory = exports.memory as WebAssembly.Memory;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Reads a call's answer: `pointer << 32 | length`, freed by the module after it is read. */
function take(result: bigint): string {
  const ptr = Number(result >> 32n);
  const len = Number(result & 0xffffffffn);
  const text = dec.decode(new Uint8Array(memory.buffer, ptr, len));
  exports.composer_free(ptr, len);
  return text;
}

/** Writes each text into the module's memory, calls the export, and reads its answer. */
function call(name: string, ...texts: string[]): string {
  const parts = texts.map((text) => {
    const bytes = enc.encode(text);
    const ptr = exports.composer_alloc(bytes.length);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    return { ptr, len: bytes.length };
  });
  const result = exports[name](...parts.flatMap((p) => [p.ptr, p.len]));
  for (const p of parts) exports.composer_free(p.ptr, p.len);
  return take(result);
}

const room = (i: number) => `market.binance.binance:C${String(i).padStart(2, "0")}-binance:USDT.bar.1m`;
const word = (i: number) => `binance:C${String(i).padStart(2, "0")}-binance:USDT`;
const assets = Array.from({ length: COINS }, (_, i) => [`binance:C${String(i).padStart(2, "0")}`, "binance:USDT"]);

/** A deterministic close for coin `i` at bar `b`. */
const close = (i: number, b: number) => 100 + 5 * Math.sin(0.05 * b + 0.3 * i);

const strategy = {
  agentix: 1,
  name: "fifty-copies",
  explore: { every: "1h" },
  directions: "Spike 3: breakout per coin.",
  connections: {
    coins: { room: "market.binance.{assets}.bar.1m", assets, last: WINDOW, wake: "each" },
    sma: { function: "indicators.sma", when: "coins", deadline: "2s", input: `{'values': coins.range.map(b, b.body.close), 'period': ${WINDOW}}` },
    venue: { trade: "binance", mode: "spot", assets: ["binance:C00", "binance:USDT"] },
  },
  tree: {
    type: "line",
    title: "per coin",
    each: "coins",
    children: [
      { type: "logic", title: "breakout", pass: "coins.latest.body.close > sma.latest" },
      { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1d", catch: "up" } },
    ],
  },
};

function message(b: number, i: number) {
  const items = Array.from({ length: WINDOW }, (_, k) => {
    const bar = b - WINDOW + 1 + k;
    return { id: `b${bar}`, time: bar * 60_000, body: { close: close(i, bar) } };
  });
  return JSON.stringify({ kind: "data", id: `m${b}-c${i}`, room: room(i), items });
}

const rssMb = () => Math.round(process.memoryUsage().rss / 1048576);
const loaded = JSON.parse(call("composer_load", JSON.stringify(strategy), ""));
if (loaded.refused) throw new Error(`the strategy was refused: ${loaded.refused.join("; ")}`);
const rooms = loaded.rooms.length;
const mission = JSON.stringify({ kind: "mission", id: "m-start", mission: 1 });
call("composer_take", mission);
call("composer_next");
if (exports.composer_profile_reset) exports.composer_profile_reset();

const times: { total: number; composer: number; build: number; cpu: number }[] = [];
const loadStart = loadavg()[0]!;
const saves: { cycle: number; save: number; wasmMb: number; rssMb: number }[] = [];
let outboxes = 0;
let jobsSeen = 0;
let composerSeconds = 0;

for (let cycle = 1; cycle <= CYCLES; cycle++) {
  const b = cycle + WINDOW - 1; // the newest bar this cycle
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const messages = Array.from({ length: COINS }, (_, i) => message(b, i));
  const t1 = performance.now();
  let composer = 0;
  const timed = (fn: () => string) => {
    const s = performance.now();
    const out = fn();
    composer += performance.now() - s;
    return out;
  };
  for (const m of messages) timed(() => call("composer_take", m));
  const gather = JSON.parse(timed(() => call("composer_next")));
  if (gather.answer !== "gather") throw new Error(`cycle ${cycle}: expected a gather, got ${gather.answer}`);
  const jobs = gather.calls[0].input.jobs as unknown[];
  jobsSeen = jobs.length;
  const answered = b * 60_000 + 500;
  const sma = Array.from({ length: COINS }, (_, i) => {
    let sum = 0;
    for (let bar = b - WINDOW + 1; bar <= b; bar++) sum += close(i, bar);
    return sum / WINDOW;
  });
  const answer = JSON.stringify({ answers: [{ connection: "sma", answered_at: answered, output: { jobs: sma } }] });
  const commit = JSON.parse(timed(() => call("composer_answer", answer)));
  if (commit.answer !== "commit") throw new Error(`cycle ${cycle}: expected a commit, got ${commit.answer}`);
  outboxes += commit.outbox.length;
  if (cycle === 1 || cycle === 100 || cycle === 500 || cycle === CYCLES) {
    saves.push({ cycle, save: JSON.stringify(commit.save).length, wasmMb: Math.round(memory.buffer.byteLength / 1048576), rssMb: rssMb() });
  }
  const idle = JSON.parse(timed(() => call("composer_next")));
  if (idle.answer !== "idle") throw new Error(`cycle ${cycle}: expected idle after the commit, got ${idle.answer}`);
  const t2 = performance.now();
  const cpu = process.cpuUsage(cpu0);
  times.push({ total: t2 - t0, composer, build: t1 - t0, cpu: (cpu.user + cpu.system) / 1000 });
  composerSeconds += composer / 1000;
}

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const pick = (xs: number[], p: number) => sorted(xs)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const total = times.map((t) => t.total);
const composerTime = times.map((t) => t.composer);
const build = times.map((t) => t.build);
const cpuTime = times.map((t) => t.cpu);
console.log(`coins: ${COINS}, copies of the group: ${COINS}, cycles: ${CYCLES}, window: ${WINDOW} bars, rooms joined: ${rooms}`);
console.log(`jobs in each gather: ${jobsSeen}, buys sent in all: ${outboxes}`);
console.log("");
console.log("time per cycle, ms (a cycle: 50 messages, a gather, an answer, a commit, and the idle call)");
console.log(`  total      median ${pick(total, 0.5).toFixed(2)}  p95 ${pick(total, 0.95).toFixed(2)}  max ${Math.max(...total).toFixed(2)}  mean ${mean(total).toFixed(2)}`);
console.log(`  in the module (the calls)   median ${pick(composerTime, 0.5).toFixed(2)}  p95 ${pick(composerTime, 0.95).toFixed(2)}  mean ${mean(composerTime).toFixed(2)}`);
console.log(`  process CPU (user + system) median ${pick(cpuTime, 0.5).toFixed(2)}  p95 ${pick(cpuTime, 0.95).toFixed(2)}  mean ${mean(cpuTime).toFixed(2)}`);
console.log(`  building the messages in JS median ${pick(build, 0.5).toFixed(2)}`);
console.log(`  machine load (1 min) at start ${loadStart.toFixed(1)}, at end ${loadavg()[0]!.toFixed(1)}; this machine has ${navigator.hardwareConcurrency} cores, so wall time is only as steady as the load`);
console.log(`  module time over the run: ${composerSeconds.toFixed(2)} s`);
console.log("");
console.log("state each coin keeps (the commit's save, in bytes of JSON)");
for (const s of saves) console.log(`  after cycle ${s.cycle}: save ${s.save} bytes (${(s.save / COINS).toFixed(0)} per coin), wasm memory ${s.wasmMb} MB, process RSS ${s.rssMb} MB`);
console.log("");
const last = saves[saves.length - 1]!;
console.log(`under 1 MB of state: ${last.save < 1_048_576 ? "yes" : "no"}; median under 5 ms per cycle: ${pick(total, 0.5) < 5 ? "yes" : "no"}; median CPU under 5 ms: ${pick(cpuTime, 0.5) < 5 ? "yes" : "no"}`);

// The profile build's spans and counts, per cycle, after the run (profile.rs). Spans are inclusive.
if (exports.composer_profile) {
  const report = JSON.parse(take(exports.composer_profile()));
  type Span = { cpu_us: number; wall_us: number; calls: number };
  const spans = Object.entries(report.spans as Record<string, Span>).sort((a, b) => b[1].cpu_us - a[1].cpu_us);
  console.log("");
  console.log(`profile per cycle over ${CYCLES} cycles (spans are inclusive; CPU from process.cpuUsage, wall from performance.now)`);
  console.log(`  ${"span".padEnd(12)}${"calls".padStart(9)}${"CPU µs".padStart(12)}${"wall µs".padStart(12)}`);
  for (const [name, span] of spans) {
    console.log(`  ${name.padEnd(12)}${(span.calls / CYCLES).toFixed(1).padStart(9)}${(span.cpu_us / CYCLES).toFixed(0).padStart(12)}${(span.wall_us / CYCLES).toFixed(0).padStart(12)}`);
  }
  console.log("counts per cycle");
  for (const [name, n] of Object.entries(report.counts as Record<string, number>)) {
    console.log(`  ${name.padEnd(14)}${(n / CYCLES).toFixed(1).padStart(12)}`);
  }
}
