// Worker module for node-a and node-b in boot.capnp (exports only fetch, so workerd test only runs tester's test()).
import * as fiber from "./fiber_wasm.js";
import wasm from "./fiber_wasm_bg.wasm";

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
services:
  - fiber
  - ckb
`;

const unhex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let started = false;

async function boot(req) {
  const { seed, ckbKey, snapshot, createInvoice, checkInvoiceHash } = await req.json();
  fiber.initSync({ module: wasm });
  if (snapshot) fiber.import_snapshot(unb64(snapshot));
  await fiber.fiber(TESTNET_CONFIG, "info", undefined, unhex(seed), ckbKey ? unhex(ckbKey) : undefined, undefined);
  started = true;
  const info = await fiber.node_info();
  const channels = await fiber.list_channels({});

  let invoice = null;
  if (createInvoice) {
    invoice = await fiber.new_invoice({
      amount: "0x5f5e100",
      currency: "Fibt",
      description: "Propstream workerd boot check",
      expiry: "0xe10",
      hash_algorithm: "sha256",
    });
  }

  let restoredInvoice = null;
  if (checkInvoiceHash) {
    restoredInvoice = await fiber.get_invoice({ payment_hash: checkInvoiceHash });
  }

  let lateImport = null;
  try {
    fiber.import_snapshot(fiber.export_snapshot());
  } catch (e) {
    lateImport = String(e);
  }
  const dirty = fiber.take_dirty();
  const snap = fiber.export_snapshot();
  return Response.json({ info, channels, invoice, restoredInvoice, dirty: b64(dirty), snapshot: b64(snap), lateImport });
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
};
