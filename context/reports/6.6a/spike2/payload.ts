// Spike 2 of build plan 6.6a: the commit a cycle writes, built by the composer itself. Fifty missions, each with one
// buy that asks the door, are taken one after another, and each `next()` gives its commit. The storage value is the
// last commit's save (every mission's state, the posted messages, the answers) with the outbox of all fifty asks.
// Writes `payload.json` beside this file. Run after `bun run build:composer`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WASM = join(import.meta.dir, "../../../../packages/composer/dist/composer.wasm");
const MISSIONS = 50;
const wasm = await WebAssembly.instantiate(readFileSync(WASM), {});
const ex = wasm.instance.exports as Record<string, any>;
const mem = ex.memory as WebAssembly.Memory;
const enc = new TextEncoder();
const dec = new TextDecoder();

function take(result: bigint): string {
  const ptr = Number(result >> 32n);
  const len = Number(result & 0xffffffffn);
  const text = dec.decode(new Uint8Array(mem.buffer, ptr, len));
  ex.composer_free(ptr, len);
  return text;
}
function call(name: string, ...texts: string[]): string {
  const parts = texts.map((text) => {
    const bytes = enc.encode(text);
    const ptr = ex.composer_alloc(bytes.length);
    new Uint8Array(mem.buffer, ptr, bytes.length).set(bytes);
    return { ptr, len: bytes.length };
  });
  const result = ex[name](...parts.flatMap((p) => [p.ptr, p.len]));
  for (const p of parts) ex.composer_free(p.ptr, p.len);
  return take(result);
}

// One line, one buy: a trade connection the order goes through, and a buy that asks the door once it passes.
const strategy = {
  agentix: 1,
  name: "spike2-missions",
  explore: { every: "1h" },
  directions: "Spike 2: one buy per mission.",
  connections: {
    bars: { room: "market.binance.binance:BTC-binance:USDT.bar.1m", last: 5, wake: "each" },
    venue: { trade: "binance", mode: "spot", assets: ["binance:BTC", "binance:USDT"] },
  },
  tree: {
    type: "line",
    title: "buy",
    children: [
      {
        type: "order",
        title: "buy",
        via: "venue",
        bound: "once",
        fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
        ask: { deadline: "1d", catch: "up" },
      },
    ],
  },
};

const loaded = JSON.parse(call("composer_load", JSON.stringify(strategy), ""));
if (loaded.refused) throw new Error(`refused: ${loaded.refused.join("; ")}`);

const outbox: unknown[] = [];
let last: any = null;
for (let m = 1; m <= MISSIONS; m++) {
  call("composer_take", JSON.stringify({ kind: "mission", id: `m-${m}`, mission: m }));
  const step = JSON.parse(call("composer_next"));
  if (step.answer !== "commit") throw new Error(`mission ${m}: expected a commit, got ${step.answer}`);
  outbox.push(...step.outbox);
  last = step;
}
// The save of the last commit holds all fifty missions; its outbox is each commit's asks, in order.
const save = { ...last.save, outbox };
const missions = Object.keys(save.missions ?? {}).length;
writeFileSync(join(import.meta.dir, "payload.json"), JSON.stringify(save));
console.log(JSON.stringify({ missions, asks: outbox.length, bytes: JSON.stringify(save).length, first_ask: outbox[0] }, null, 1));
