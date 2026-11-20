import { thread, Says } from "agentix:thread";
import wasmModule from "./indicators.wasm";
import { TOOLS } from "./tools.js";

let instance = null;
const enc = new TextEncoder();
const dec = new TextDecoder();

async function wasm() {
  if (!instance) instance = await WebAssembly.instantiate(wasmModule, {});
  return instance.exports;
}

function writeStr(ex, s) {
  const bytes = enc.encode(s);
  const ptr = ex.indicators_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

function readPacked(ex, packed) {
  const v = typeof packed === "bigint" ? packed : BigInt(packed);
  const ptr = Number((v >> 32n) & 0xffffffffn);
  const len = Number(v & 0xffffffffn);
  const out = dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  ex.indicators_free(ptr, len);
  return out;
}

function callOne(ex, tool, input) {
  const [pt, lt] = writeStr(ex, tool);
  const [pi, li] = writeStr(ex, JSON.stringify(input ?? {}));
  try {
    return JSON.parse(readPacked(ex, ex.indicators_call(pt, lt, pi, li)));
  } finally {
    ex.indicators_free(pt, lt);
    ex.indicators_free(pi, li);
  }
}

const tools = Object.fromEntries(
  TOOLS.map((name) => [
    name,
    async (input) => {
      const ex = await wasm();
      if (input && typeof input === "object" && Array.isArray(input.jobs)) {
        return { jobs: input.jobs.map((job) => {
          const res = callOne(ex, name, job);
          return res.error ? { error: res.error } : res.ok;
        }) };
      }
      const res = callOne(ex, name, input);
      if (res.error) throw new Says(res.error.message, { kind: res.error.kind });
      return res.ok;
    },
  ])
);

export default thread({ tools });
