// The workerd boot test's one module: a node's `fetch` boots fiber, and the tester's `test` drives two nodes.
// See boot.capnp. Loading follows upstream crates/fiber-wasm/index.ts: initSync on the static wasm module,
// because workerd won't compile wasm from bytes at runtime.
import * as fiber from "./fiber_wasm.js";
import wasm from "./fiber_wasm_bg.wasm";

// From nervosnetwork/fiber@1705ddcb config/testnet/config.yml: its fiber.scripts and ckb blocks, unchanged.
// Differences, all because a wasm node has no sockets of its own: services drop `rpc` (no server to bind),
// and bootnode_addrs is empty (the testnet bootnodes are plain TCP). The boot test needs only the store and the CKB RPC.
const TESTNET_CONFIG = `
fiber:
  listening_addr: "/ip4/0.0.0.0/tcp/8228"
  bootnode_addrs: []
  announce_listening_addr: false
  chain: testnet
  scripts:
    - name: FundingLock
      script:
        code_hash: 0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x3cb7c0304fe53f75bb5727e2484d0beae4bd99d979813c6fc97c3cca569f10f6
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code
    - name: CommitmentLock
      script:
        code_hash: 0x740dee83f87c6f309824d8fd3fbdd3c8380ee6fc9acc90b1a748438afcdf81d8
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0xf7e458887495cf70dd30d1543cad47dc1dfe9d874177bf19291e4db478d5751b
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code
ckb:
  rpc_url: "https://testnet.ckbapp.dev/"
  udt_whitelist:
    - name: RUSD
      script:
        code_hash: 0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a
        hash_type: type
        args: 0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x97d30b723c0b2c66e9cb8d4d0df4ab5d7222cbb00d4a9a2055ce2e5d7f0d8b0f
      auto_accept_amount: 1000000000
services:
  - fiber
  - ckb
`;

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const b64 = (b) => btoa(String.fromCharCode(...b));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** bincode 1.x of BTreeMap<Vec<u8>, V>: u64 LE count, then per entry u64 LE length + bytes for the key, then V. */
export function decodeMap(bytes, valueIsOption) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const u64 = () => {
    const n = view.getBigUint64(at, true);
    at += 8;
    return Number(n);
  };
  const vec = () => {
    const n = u64();
    const v = bytes.subarray(at, at + n);
    at += n;
    return v;
  };
  const out = new Map();
  for (let i = u64(); i > 0; i--) {
    const key = hex(vec());
    if (valueIsOption) {
      const tag = bytes[at++];
      out.set(key, tag === 1 ? hex(vec()) : null);
    } else out.set(key, hex(vec()));
  }
  if (at !== bytes.length) throw new Error(`bincode map: ${bytes.length - at} trailing bytes`);
  return out;
}

let started = false;

async function boot(req) {
  const { seed, snapshot } = await req.json();
  fiber.initSync({ module: wasm });
  if (snapshot) fiber.import_snapshot(unb64(snapshot));
  await fiber.fiber(TESTNET_CONFIG, "info", undefined, unhex(seed), undefined, undefined);
  started = true;
  const info = await fiber.node_info();
  let lateImport = null;
  try {
    fiber.import_snapshot(fiber.export_snapshot());
  } catch (e) {
    lateImport = String(e);
  }
  const dirty = fiber.take_dirty();
  const snap = fiber.export_snapshot();
  return Response.json({ info, dirty: b64(dirty), snapshot: b64(snap), lateImport });
}

export default {
  async fetch(req) {
    try {
      if (started) return new Response("already booted in this isolate", { status: 409 });
      return await boot(req);
    } catch (e) {
      return new Response(String(e?.stack ?? e), { status: 500 });
    }
  },

  async test(_ctrl, env) {
    const seed = hex(crypto.getRandomValues(new Uint8Array(32)));
    const call = async (node, body) => {
      const r = await node.fetch("http://node/boot", { method: "POST", body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`boot failed (${r.status}): ${await r.text()}`);
      return r.json();
    };

    const a = await call(env.A, { seed });
    const aStore = decodeMap(unb64(a.snapshot), false);
    const aDirty = decodeMap(unb64(a.dirty), true);
    if (aStore.size === 0) throw new Error("node-a booted with an empty store: migrations wrote nothing");
    if (aDirty.size === 0) throw new Error("take_dirty saw none of node-a's writes");
    if (!a.lateImport) throw new Error("import_snapshot after start was accepted; it must be refused");

    const b = await call(env.B, { seed, snapshot: a.snapshot });
    const bStore = decodeMap(unb64(b.snapshot), false);
    const pub = (i) => i?.node_id ?? i?.pubkey ?? i?.public_key;
    if (!pub(a.info) || pub(a.info) !== pub(b.info)) {
      throw new Error(`node pubkey changed: ${JSON.stringify(a.info)} vs ${JSON.stringify(b.info)}`);
    }
    const missing = [...aStore.keys()].filter((k) => !bStore.has(k));
    if (missing.length) throw new Error(`node-b lost ${missing.length} of node-a's ${aStore.size} keys`);
    const changed = [...aStore].filter(([k, v]) => bStore.get(k) !== v).length;
    console.log(`fiber boot ok: pubkey ${pub(a.info)}, ${aStore.size} keys restored (${changed} rewritten at boot), ${aDirty.size} dirty`);
  },
};
