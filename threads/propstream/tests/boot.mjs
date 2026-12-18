// Tester module for boot.capnp: drives two independent workerd isolates (node-a, node-b)
// running the real patched fiber.wasm, proving deterministic pubkey derivation, invoice creation,
// list_channels, dirty tracking, late-import refusal, and full invoice + store persistence across isolate restarts.

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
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

export default {
  async test(_ctrl, env) {
    const seedBytes = crypto.getRandomValues(new Uint8Array(32));
    const ckbDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...seedBytes, ...new TextEncoder().encode("propstream:ckb")])));
    const seed = hex(seedBytes);
    const ckbKey = hex(ckbDigest);

    const call = async (node, body) => {
      const r = await node.fetch("http://node/boot", { method: "POST", body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`boot failed (${r.status}): ${await r.text()}`);
      return r.json();
    };

    const a = await call(env.A, { seed, ckbKey, createInvoice: true });
    const aStore = decodeMap(unb64(a.snapshot), false);
    const aDirty = decodeMap(unb64(a.dirty), true);
    if (aStore.size === 0) throw new Error("node-a booted with an empty store: migrations wrote nothing");
    if (aDirty.size === 0) throw new Error("take_dirty saw none of node-a's writes");
    if (!a.lateImport) throw new Error("import_snapshot after start was accepted; it must be refused");
    if (!Array.isArray(a.channels?.channels)) throw new Error(`unexpected list_channels shape: ${JSON.stringify(a.channels)}`);
    const paymentHash = a.invoice?.invoice?.data?.payment_hash;
    if (!a.invoice?.invoice_address || !paymentHash) {
      throw new Error(`new_invoice returned unexpected shape: ${JSON.stringify(a.invoice)}`);
    }

    const b = await call(env.B, { seed, ckbKey, snapshot: a.snapshot, checkInvoiceHash: paymentHash });
    const bStore = decodeMap(unb64(b.snapshot), false);
    const pub = (i) => i?.pubkey ?? i?.node_id ?? i?.public_key;
    if (!pub(a.info) || pub(a.info) !== pub(b.info)) {
      throw new Error(`node pubkey changed: ${JSON.stringify(a.info)} vs ${JSON.stringify(b.info)}`);
    }
    if (b.restoredInvoice?.invoice_address !== a.invoice.invoice_address) {
      throw new Error(`invoice did not survive isolate restart: ${JSON.stringify(b.restoredInvoice)}`);
    }
    const missing = [...aStore.keys()].filter((k) => !bStore.has(k));
    if (missing.length) throw new Error(`node-b lost ${missing.length} of node-a's ${aStore.size} keys`);
    const changed = [...aStore].filter(([k, v]) => bStore.get(k) !== v).length;
    console.log(
      `fiber boot ok: pubkey ${pub(a.info)}, invoice ${paymentHash.slice(0, 14)}… restored, ${aStore.size} keys (${changed} rewritten), ${aDirty.size} dirty`,
    );
  },
};
