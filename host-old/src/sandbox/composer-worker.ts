import type { ComposerBindingName } from "./config";

const bindingModule = (name: ComposerBindingName) => `export default function (env) {
  return {
    async call(payload) {
      const res = await env.host.fetch("http://host/${name}", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(text || "host ${name} error " + res.status);
      return text ? JSON.parse(text) : null;
    },
  };
}
`;

/** The four internal workerd binding modules for the composer (`env.bus`, `env.trade`, `env.storage`, `env.agent`). */
export const COMPOSER_BINDINGS: Record<ComposerBindingName, string> = {
  bus: bindingModule("bus"),
  trade: bindingModule("trade"),
  storage: bindingModule("storage"),
  agent: bindingModule("agent"),
};

/**
 * The workerd entry written to `logic/composer.js` inside each deployment's sandbox folder.
 * Instantiates `composer.wasm` lazily inside the first request handler (Spike 1: workerd disallows
 * global-scope async work and dynamic WebAssembly.instantiate(bytes)).
 */
export const COMPOSER_JS = `import wasmModule from "./composer.wasm";

let instance = null;
const enc = new TextEncoder();
const dec = new TextDecoder();

async function wasm() {
  if (!instance) instance = await WebAssembly.instantiate(wasmModule, {});
  return instance.exports;
}

function writeStr(ex, s) {
  const bytes = enc.encode(s);
  const ptr = ex.composer_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

function readPacked(ex, packed) {
  const v = typeof packed === "bigint" ? packed : BigInt(packed);
  const ptr = Number((v >> 32n) & 0xffffffffn);
  const len = Number(v & 0xffffffffn);
  const out = dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  ex.composer_free(ptr, len);
  return out;
}

function call0(ex, fn) {
  return readPacked(ex, ex[fn]());
}

function call1(ex, fn, a) {
  const [pa, la] = writeStr(ex, a);
  try {
    return readPacked(ex, ex[fn](pa, la));
  } finally {
    ex.composer_free(pa, la);
  }
}

function call2(ex, fn, a, b) {
  const [pa, la] = writeStr(ex, a);
  const [pb, lb] = writeStr(ex, b);
  try {
    return readPacked(ex, ex[fn](pa, la, pb, lb));
  } finally {
    ex.composer_free(pa, la);
    ex.composer_free(pb, lb);
  }
}

function call3(ex, fn, a, b, c) {
  const [pa, la] = writeStr(ex, a);
  const [pb, lb] = writeStr(ex, b);
  const [pc, lc] = writeStr(ex, c);
  try {
    return readPacked(ex, ex[fn](pa, la, pb, lb, pc, lc));
  } finally {
    ex.composer_free(pa, la);
    ex.composer_free(pb, lb);
    ex.composer_free(pc, lc);
  }
}

function call4(ex, fn, a, b, c, d) {
  const [pa, la] = writeStr(ex, a);
  const [pb, lb] = writeStr(ex, b);
  const [pc, lc] = writeStr(ex, c);
  const [pd, ld] = writeStr(ex, d);
  try {
    return readPacked(ex, ex[fn](pa, la, pb, lb, pc, lc, pd, ld));
  } finally {
    ex.composer_free(pa, la);
    ex.composer_free(pb, lb);
    ex.composer_free(pc, lc);
    ex.composer_free(pd, ld);
  }
}

const json = (body, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/health") return json({ ok: true });
      const ex = await wasm();
      if (url.pathname === "/check") {
        const { file, surface } = await req.json();
        return json(call2(ex, "composer_check", file, surface));
      }
      if (url.pathname === "/load") {
        const { file, saved, surface, context } = await req.json();
        // The run context (its sys values) when the host gives one (composer/system.ts).
        if (typeof context === "string") return json(call4(ex, "composer_load_with_context", file, saved, surface ?? "", context));
        return json(call3(ex, "composer_load", file, saved, surface ?? ""));
      }
      if (url.pathname === "/load-version") {
        const { file, saved, surface } = await req.json();
        return json(call3(ex, "composer_load_version", file, saved, surface ?? ""));
      }
      if (url.pathname === "/take") {
        const { event } = await req.json();
        return json(call1(ex, "composer_take", typeof event === "string" ? event : JSON.stringify(event)));
      }
      if (url.pathname === "/next") {
        return json(call0(ex, "composer_next"));
      }
      if (url.pathname === "/answer") {
        const { answers } = await req.json();
        return json(call1(ex, "composer_answer", typeof answers === "string" ? answers : JSON.stringify(answers)));
      }
      if (url.pathname.startsWith("/binding/")) {
        const name = url.pathname.slice("/binding/".length);
        if (!env[name]) return json({ error: "binding not granted: " + name }, 403);
        const payload = await req.json();
        const out = await env[name].call(payload);
        return json(out);
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  },
};
`;
