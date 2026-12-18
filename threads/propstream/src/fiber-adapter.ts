// The in-thread Fiber node: one interface over fiber-wasm's exports, and its store kept in env.store.
//
// The wasm is built remotely (deploy/modal/build_fiber.py) from nervosnetwork/fiber@1705ddcb plus
// deploy/propstream/fiber-workerd.patch, which gives fiber-store a single-threaded BTreeMap backend with
// import_snapshot / export_snapshot / take_dirty — no Worker, SharedArrayBuffer or IndexedDB.
// Until logic/fiber_wasm.js + logic/fiber_wasm_bg.wasm exist, worker.ts hands `fiberFromWasm` nothing and the
// node is `fiber_not_built`: no payment is ever pretended.

import { fromHexU, hexU } from "./types";

export type PaymentStatus = "created" | "inflight" | "success" | "failed";
export type Payment = { payment_hash: string; status: PaymentStatus; error?: string };
export type Channel = { channel_id: string; local_balance: bigint; ready: boolean };

/** fiber-wasm's surface, as this thread uses it. Method names follow the wasm exports one to one. */
export interface FiberNode {
  /** Before `start` only: the store as it was. */
  importSnapshot(bytes: Uint8Array): void;
  start(opts: { config: string; seed: Uint8Array; ckbKey: Uint8Array }): Promise<void>;
  nodeInfo(): Promise<{ pubkey: string }>;
  newInvoice(opts: { amount_shannons: bigint; description: string; expiry_s: number }): Promise<{ invoice: string; payment_hash: string }>;
  sendPayment(opts: { invoice: string }): Promise<Payment>;
  getPayment(opts: { payment_hash: string }): Promise<Payment>;
  listChannels(): Promise<Channel[]>;
  exportSnapshot(): Uint8Array;
  /** The writes since the last call (bincode BTreeMap<key, Option<value>>), then forgets them. */
  takeDirty(): Uint8Array;
  stop(): Promise<void>;
}

/** What `import * as fiber from "./fiber_wasm.js"` gives (wasm-bindgen --target web, 0.2.130). */
export type FiberWasm = {
  initSync(opts: { module: unknown }): unknown;
  fiber(config: string, logLevel: string, spec?: string, fiberKeyPair?: Uint8Array, ckbSecretKey?: Uint8Array, databasePrefix?: string): Promise<void>;
  stop(): Promise<void>;
  node_info(): Promise<unknown>;
  new_invoice(params: unknown): Promise<unknown>;
  send_payment(params: unknown): Promise<unknown>;
  get_payment(params: unknown): Promise<unknown>;
  list_channels(params: unknown): Promise<unknown>;
  import_snapshot(bytes: Uint8Array): void;
  export_snapshot(): Uint8Array;
  take_dirty(): Uint8Array;
};

const obj = (v: unknown, what: string): Record<string, unknown> => {
  if (!v || typeof v !== "object") throw new Error(`fiber: ${what} answered ${JSON.stringify(v)}`);
  return v as Record<string, unknown>;
};

function paymentOf(raw: unknown): Payment {
  const r = obj(raw, "payment");
  const status = String(r.status ?? "").toLowerCase();
  const known: PaymentStatus[] = ["created", "inflight", "success", "failed"];
  if (!known.includes(status as PaymentStatus)) throw new Error(`fiber: unknown payment status ${JSON.stringify(r.status)}`);
  return {
    payment_hash: String(r.payment_hash),
    status: status as PaymentStatus,
    ...(r.failed_error ? { error: String(r.failed_error) } : {}),
  };
}

/** Binds the real wasm exports (fnn's JSON-RPC param and result shapes) to `FiberNode`. */
export function fiberFromWasm(wasm: FiberWasm, module: unknown, opts: { currency?: string; logLevel?: string } = {}): FiberNode {
  wasm.initSync({ module });
  const currency = opts.currency ?? "Fibt"; // testnet invoices
  return {
    importSnapshot: (bytes) => wasm.import_snapshot(bytes),
    start: ({ config, seed, ckbKey }) => wasm.fiber(config, opts.logLevel ?? "info", undefined, seed, ckbKey, undefined),
    async nodeInfo() {
      const r = obj(await wasm.node_info(), "node_info");
      const pubkey = r.pubkey ?? r.node_id;
      if (typeof pubkey !== "string") throw new Error("fiber: node_info has no pubkey");
      return { pubkey };
    },
    async newInvoice({ amount_shannons, description, expiry_s }) {
      const r = obj(
        await wasm.new_invoice({ amount: hexU(amount_shannons), currency, description, expiry: hexU(BigInt(expiry_s)), hash_algorithm: "sha256" }),
        "new_invoice",
      );
      const inv = obj(r.invoice, "new_invoice.invoice");
      const data = obj(inv.data, "new_invoice.invoice.data");
      return { invoice: String(r.invoice_address), payment_hash: String(data.payment_hash) };
    },
    sendPayment: async ({ invoice }) => paymentOf(await wasm.send_payment({ invoice })),
    getPayment: async ({ payment_hash }) => paymentOf(await wasm.get_payment({ payment_hash })),
    async listChannels() {
      const r = obj(await wasm.list_channels({}), "list_channels");
      const channels = Array.isArray(r.channels) ? r.channels : [];
      return channels.map((c) => {
        const ch = obj(c, "channel");
        const state = obj(ch.state ?? {}, "channel.state");
        return {
          channel_id: String(ch.channel_id),
          local_balance: fromHexU(ch.local_balance),
          ready: /ready/i.test(String(state.state_name ?? "")),
        };
      });
    },
    exportSnapshot: () => wasm.export_snapshot(),
    takeDirty: () => wasm.take_dirty(),
    stop: () => wasm.stop(),
  };
}

// ── bincode 1.x maps, as the patch writes them: u64 LE count, then per entry u64 LE length + bytes. ──

type Map_ = Map<string, Uint8Array | null>;
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

export function decodeMap(bytes: Uint8Array, valueIsOption: boolean): Map_ {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const u64 = () => {
    if (at + 8 > bytes.length) throw new Error("bincode map: truncated");
    const n = view.getBigUint64(at, true);
    at += 8;
    return Number(n);
  };
  const vec = () => {
    const n = u64();
    if (at + n > bytes.length) throw new Error("bincode map: truncated");
    const v = bytes.slice(at, at + n);
    at += n;
    return v;
  };
  const out: Map_ = new Map();
  for (let i = u64(); i > 0; i--) {
    const key = hex(vec());
    if (valueIsOption) {
      const tag = bytes[at++];
      if (tag !== 0 && tag !== 1) throw new Error("bincode map: bad option tag");
      out.set(key, tag === 1 ? vec() : null);
    } else out.set(key, vec());
  }
  if (at !== bytes.length) throw new Error(`bincode map: ${bytes.length - at} trailing bytes`);
  return out;
}

export function encodeMap(map: Map<string, Uint8Array>): Uint8Array {
  const keys = [...map.keys()].sort(); // hex sorts as the bytes do: BTreeMap order
  const parts: Uint8Array[] = [];
  const u64 = (n: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
    parts.push(b);
  };
  u64(keys.length);
  for (const k of keys) {
    const kb = unhex(k);
    const v = map.get(k)!;
    u64(kb.length);
    parts.push(kb);
    u64(v.length);
    parts.push(v);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// ── The node's store, kept in env.store: one snapshot plus numbered deltas, compacted every COMPACT_EVERY. ──

export const SNAPSHOT_KEY = "fiber/snapshot";
export const DIRTY_PREFIX = "fiber/dirty/";
export const COMPACT_EVERY = 20;

/** env.store as the binding gives it (packages/sandbox/src/bindings/host.ts). */
export type Store = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, version?: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
};

/**
 * Isolates one player's keys inside Agentix's thread-scoped `env.store` (`thread_store` is keyed by thread name,
 * not instance_id, whereas `env.secrets` is per instance). Prefixing by the instance's derived auth pubkey lets
 * multiple Propstream orbs run on one host without colliding on Fiber snapshots or budget state.
 */
export function scopedStore(store: Store, scope: string): Store {
  const head = `p/${scope}/`;
  return {
    get: (key) => store.get(head + key),
    put: (key, value, version) => store.put(head + key, value, version),
    delete: (key) => store.delete(head + key),
    list: async (prefix = "") => (await store.list(head + prefix)).map((k) => k.slice(head.length)),
  };
}

const seqOf = (key: string) => Number(key.slice(DIRTY_PREFIX.length));
const dirtyKey = (n: number) => `${DIRTY_PREFIX}${String(n).padStart(12, "0")}`;

/** The store as last flushed: the snapshot with every delta laid over it, in order. Null when nothing was ever kept. */
export async function hydrate(store: Store): Promise<Uint8Array | null> {
  const snap = await store.get(SNAPSHOT_KEY);
  const deltas = (await store.list(DIRTY_PREFIX)).sort((a, b) => seqOf(a) - seqOf(b));
  if (snap === null && deltas.length === 0) return null;
  const map = new Map<string, Uint8Array>();
  if (snap !== null) for (const [k, v] of decodeMap(fromBase64(snap), false)) map.set(k, v!);
  for (const key of deltas) {
    const text = await store.get(key);
    if (text === null) continue;
    for (const [k, v] of decodeMap(fromBase64(text), true)) {
      if (v === null) map.delete(k);
      else map.set(k, v);
    }
  }
  return encodeMap(map);
}

/**
 * Keeps what the node wrote since the last flush. A delta that can't be kept is not lost: the next flush writes
 * the whole store instead (the node still holds it), and only then drops the deltas it replaces.
 */
export class StoreKeeper {
  #full = false;
  constructor(private readonly store: Store) {}

  async flush(node: FiberNode): Promise<"none" | "delta" | "snapshot"> {
    const dirty = node.takeDirty();
    const deltas = (await this.store.list(DIRTY_PREFIX)).sort((a, b) => seqOf(a) - seqOf(b));
    if (!this.#full && deltas.length < COMPACT_EVERY) {
      if (decodeMap(dirty, true).size === 0) return "none";
      const next = deltas.length ? seqOf(deltas[deltas.length - 1]!) + 1 : 1;
      try {
        await this.store.put(dirtyKey(next), toBase64(dirty));
        return "delta";
      } catch {
        this.#full = true; // its writes are in the node; the snapshot below carries them
      }
    }
    await this.store.put(SNAPSHOT_KEY, toBase64(node.exportSnapshot()));
    for (const key of deltas) await this.store.delete(key);
    this.#full = false;
    return "snapshot";
  }
}
