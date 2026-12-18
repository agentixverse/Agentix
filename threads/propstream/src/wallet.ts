// The thread's own wallet: a Fiber node whose seed lives only in env.secrets, and the budget it may spend.
//
// - The seed is 32 random bytes made once (crypto.getRandomValues), kept as hex under `fiber_seed`. It goes to
//   the node and nowhere else: no tool output, panel binding, log line or store key ever holds it.
// - The node's CKB key is derived from the seed (SHA-256 of seed ‖ "propstream:ckb"), so one secret restores both.
// - So is the Arena auth key: Ed25519 from SHA-256(seed ‖ "propstream:auth"), signing every player request
//   (deploy/propstream/server/src/http.ts `Ed25519Auth`). Its public half is the player's name at the Arena.
// - Money guard: a join needs `buy_in + fee_reserve` both under the budget left and in one ready channel.
//   Otherwise the wallet is `paused_insufficient_funds` and nothing is paid; what was won stays where it is.
import { hydrate, scopedStore, StoreKeeper, type Channel, type FiberNode, type Store } from "./fiber-adapter";
import { SEED_SECRET, type State, type WalletState } from "./types";

/** env.secrets as the binding gives it (packages/sandbox/src/bindings/host.ts). */
export type Secrets = {
  get(name: string): Promise<string | null>;
  put(name: string, value: string): Promise<void>;
};

const SEED_RE = /^[0-9a-f]{64}$/;
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

/** The seed, made and kept on first use. A kept value that isn't 64 hex chars is refused, never replaced. */
export async function loadSeed(secrets: Secrets): Promise<Uint8Array> {
  const kept = await secrets.get(SEED_SECRET);
  if (kept !== null && kept !== undefined) {
    if (!SEED_RE.test(kept)) throw new Error("the kept Fiber seed is malformed; refusing to make a new one over it");
    return fromHex(kept);
  }
  const seed = crypto.getRandomValues(new Uint8Array(32));
  await secrets.put(SEED_SECRET, toHex(seed));
  return seed;
}

async function derive(seed: Uint8Array, label: string): Promise<Uint8Array> {
  const tag = new TextEncoder().encode(label);
  const input = new Uint8Array(seed.length + tag.length);
  input.set(seed);
  input.set(tag, seed.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
}

export const ckbKeyOf = (seed: Uint8Array) => derive(seed, "propstream:ckb");

/** Signs Arena requests. Holds the private key as a CryptoKey only; its bytes are never kept or shown. */
export type AuthKey = { publicKeyHex: string; sign(message: Uint8Array): Promise<Uint8Array> };

// RFC 8410: the PKCS#8 wrapping of a raw 32-byte Ed25519 private key.
const ED25519_PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

const fromBase64Url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

export async function authKeyOf(seed: Uint8Array): Promise<AuthKey> {
  const authSeed = await derive(seed, "propstream:auth");
  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + 32);
  pkcs8.set(ED25519_PKCS8_PREFIX);
  pkcs8.set(authSeed, ED25519_PKCS8_PREFIX.length);
  authSeed.fill(0);
  // Extractable only so the public half can be read from the JWK `x` the same way in Bun and workerd.
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  pkcs8.fill(0);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  if (typeof jwk.x !== "string") throw new Error("Ed25519 key has no public half");
  const pub = fromBase64Url(jwk.x);
  if (pub.length !== 32) throw new Error("Ed25519 public key isn't 32 bytes");
  return {
    publicKeyHex: toHex(pub),
    sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, new Uint8Array(message))),
  };
}

/** The most one payment can carry: the largest ready channel's local balance. */
export const spendable = (channels: readonly Channel[]) =>
  channels.filter((c) => c.ready).reduce((m, c) => (c.local_balance > m ? c.local_balance : m), 0n);

export function remainingBudget(state: State): bigint {
  const left = BigInt(state.budget_cap_shannons) - BigInt(state.spent_shannons);
  return left > 0n ? left : 0n;
}

/** Why a join of `buyIn` can't be paid, or null when it can. */
export function shortfall(state: State, channels: readonly Channel[], buyIn: bigint, feeReserve: bigint): string | null {
  const need = buyIn + feeReserve;
  if (remainingBudget(state) < need) return `the budget left can't cover a buy-in of ${buyIn} shannons plus ${feeReserve} for fees`;
  if (spendable(channels) < need) return `no ready Fiber channel holds a buy-in of ${buyIn} shannons plus ${feeReserve} for fees`;
  return null;
}

export type Booted = { auth: AuthKey; store: Store } & (
  | { state: "fiber_not_built" }
  | { state: "fiber_offline"; error: string }
  | { state: "running"; node: FiberNode; pubkey: string; keeper: StoreKeeper }
);

/**
 * Starts the node: seed from env.secrets (made if missing), store from env.store (scoped per auth pubkey so
 * multiple Propstream instances never collide in thread_store), then `fiber()`.
 * `node` null means the wasm isn't in the release yet; the seed is still made so the identity is fixed.
 */
export async function bootWallet(opts: { node: FiberNode | null; secrets: Secrets; store: Store; config: string }): Promise<Booted> {
  const seed = await loadSeed(opts.secrets);
  const auth = await authKeyOf(seed);
  const store = scopedStore(opts.store, auth.publicKeyHex);
  if (!opts.node) return { auth, store, state: "fiber_not_built" };
  try {
    const kept = await hydrate(store);
    if (kept) opts.node.importSnapshot(kept);
    await opts.node.start({ config: opts.config, seed, ckbKey: await ckbKeyOf(seed) });
    const { pubkey } = await opts.node.nodeInfo();
    return { auth, store, state: "running", node: opts.node, pubkey, keeper: new StoreKeeper(store) };
  } catch (e) {
    return { auth, store, state: "fiber_offline", error: e instanceof Error ? e.message : String(e) };
  }
}

/** The wallet's one word for the panel. */
export function walletState(booted: Booted, channels: readonly Channel[], state: State, buyIn: bigint | null, feeReserve: bigint): WalletState {
  if (booted.state === "fiber_not_built") return "fiber_not_built";
  if (booted.state === "fiber_offline") return "fiber_offline";
  if (!channels.some((c) => c.ready) && channels.length > 0) return "channel_opening";
  if (buyIn !== null && shortfall(state, channels, buyIn, feeReserve)) return "paused_insufficient_funds";
  if (buyIn === null && spendable(channels) === 0n) return "paused_insufficient_funds";
  return "ready";
}
