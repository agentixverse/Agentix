// The arena's HTTP API, in the contract threads/propstream/src/arena-client.ts calls:
// - Public: GET /health, GET /api/arena/status?player=, and the market reads (POST with the spec's input, or GET ?pair=).
// - A player's own: rounds/join, rounds/confirm, claim, trade, cancel, status, statement (POST; GET statement too).
// - A business rejection is HTTP 409 `{ status: "rejected", reason }`; bad input is 400. An order the venue can't
//   place is not an error: it is a spec trade report with `state: "rejected"` (docs errors rule 4), HTTP 200.
//
// The player is an Ed25519 key that signs each request to a player's route (`Ed25519Auth`, the contract
// threads/propstream/src/arena-client.ts signs by): x-agx-key / x-agx-timestamp / x-agx-signature over
// `${METHOD}\n${path+query}\n${timestamp}\n${body}`, once per signature inside a time window. The player is that key,
// never a body field. `Auth` stays an interface so another scheme can stand in without touching the routes.
import type { Arena } from "./arena";
import { BadInput, barsOf, instrumentOf, pairOf, readSpecOrder, reportOf, statementOf } from "./contract";
import { fromE18, Rejected } from "./types";

export interface Auth {
  /** The player this request is from, or null. */
  verify(req: Request, body: string): Promise<string | null>;
}

/** A Fiber node pubkey (compressed secp256k1, hex, 0x optional), where payouts go. */
const PUBKEY = /^(0x)?[0-9a-fA-F]{2,130}$/;

const message = (method: string, path: string, ts: string, body: string) => new TextEncoder().encode(`${method}\n${path}\n${ts}\n${body}`);
const fromHex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

export class Ed25519Auth implements Auth {
  private readonly seen = new Map<string, number>();
  constructor(private readonly now: () => number = () => Date.now(), private readonly skewMs = 5 * 60_000) {}

  async verify(req: Request, body: string): Promise<string | null> {
    const key = req.headers.get("x-agx-key");
    const ts = req.headers.get("x-agx-timestamp");
    const sig = req.headers.get("x-agx-signature");
    if (!key || !ts || !sig || !/^[0-9a-f]{64}$/.test(key) || !/^[0-9a-f]{128}$/.test(sig) || !/^\d+$/.test(ts)) return null;
    const now = this.now();
    if (Math.abs(now - Number(ts)) > this.skewMs) return null;
    for (const [s, at] of this.seen) if (now - at > this.skewMs * 2) this.seen.delete(s);
    if (this.seen.has(sig)) return null;
    const url = new URL(req.url);
    try {
      const pub = await crypto.subtle.importKey("raw", fromHex(key), { name: "Ed25519" }, false, ["verify"]);
      if (!(await crypto.subtle.verify({ name: "Ed25519" }, pub, fromHex(sig), message(req.method, url.pathname + url.search, ts, body)))) return null;
    } catch {
      return null;
    }
    this.seen.set(sig, now);
    return key;
  }
}

/** Headers for a signed request (Ed25519Auth). */
export async function signRequest(privateKey: CryptoKey, publicKeyHex: string, method: string, path: string, body: string, ts: number): Promise<Record<string, string>> {
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message(method, path, String(ts), body));
  return { "content-type": "application/json", "x-agx-key": publicKeyHex, "x-agx-timestamp": String(ts), "x-agx-signature": Buffer.from(sig).toString("hex") };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), { status, headers: { "content-type": "application/json" } });
const rejected = (reason: string, status = 409) => json({ status: "rejected", reason }, status);

export function createHandler(arena: Arena, auth: Auth): (req: Request) => Promise<Response> {
  const cfg = arena.config;
  const tape = arena.tape;

  return async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      const text = req.method === "GET" ? "" : await req.text();
      const input = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      if (typeof input !== "object" || input === null || Array.isArray(input)) throw new BadInput("the body is a JSON object");
      // A market read names its pair by the spec's asset list (POST) or ?pair= (GET).
      const pair = () => {
        const p = req.method === "GET" ? url.searchParams.get("pair") : pairOf(cfg, input.assets);
        if (!p || !cfg.pairs.includes(p)) throw new BadInput(`assets is one of ${cfg.pairs.map((x) => `[coingecko:${x}, arena:vusd]`).join(", ")}`);
        return p;
      };
      const latest = (p: string) => {
        const t = tape.latest(p);
        if (!t) throw new Rejected("no_price");
        return t;
      };

      switch (path) {
        case "/health":
          return json({ ok: true });
        case "/api/arena/status":
          return json(arena.arenaStatus(url.searchParams.get("player")));
        case "/api/instruments": {
          if (input.assets === undefined && !url.searchParams.get("pair")) return json(cfg.pairs.map((p) => instrumentOf(p, cfg)));
          const p = req.method === "GET" ? url.searchParams.get("pair") : pairOf(cfg, input.assets);
          return json(p && cfg.pairs.includes(p) ? instrumentOf(p, cfg) : null); // spec: an unknown list is null
        }
        case "/api/quote": {
          const t = latest(pair());
          return json({ bid: fromE18(t.price), ask: fromE18(t.price), as_of: t.at, simulated: true });
        }
        case "/api/mark": {
          const t = latest(pair());
          return json({ mark: fromE18(t.price), index: null, as_of: t.at });
        }
        case "/api/funding": {
          pair();
          return json({ next: { rate: fromE18(cfg.funding_rate), at: arena.nextFundingAt(), interval_ms: cfg.funding_interval_ms }, past: [] });
        }
        case "/api/margin": {
          pair();
          return json({ unit: "notional", tiers: [{ up_to: Number.MAX_SAFE_INTEGER, maintenance_rate: Number(fromE18(cfg.maintenance_rate)), deduction: 0, max_leverage: cfg.max_leverage }] });
        }
        case "/api/bars": {
          const p = pair();
          const q = (k: string) => (req.method === "GET" ? url.searchParams.get(k) : input[k]);
          const interval = String(q("interval") ?? "1m");
          const from = Number(q("from") ?? 0);
          const to = Number(q("to") ?? Number.MAX_SAFE_INTEGER);
          if (!Number.isFinite(from) || !Number.isFinite(to)) throw new BadInput("from and to are epoch ms");
          return json(barsOf(tape.history(p), interval, from, to));
        }
      }

      const player = await auth.verify(req, text);
      if (!player) return rejected("unauthorized", 401);

      switch (`${req.method} ${path}`) {
        case "POST /api/rounds/join": {
          const node = input.node_pubkey;
          if (typeof node !== "string" || !PUBKEY.test(node)) throw new BadInput("node_pubkey: your Fiber node's public key, where payouts go");
          const j = await arena.join(player, node);
          return json({ round_id: String(j.round_id), invoice: j.invoice, amount_shannons: j.amount_shannons, payment_hash: j.payment_hash, expires_at: j.expires_at });
        }
        case "POST /api/rounds/confirm": {
          const c = await arena.confirm(player, typeof input.payment_hash === "string" ? input.payment_hash : undefined);
          return json({ joined: c.status === "paid" });
        }
        case "POST /api/claim": {
          if (typeof input.invoice !== "string" || !input.invoice) throw new BadInput("invoice: a fresh Fiber invoice for what you are owed");
          const c = await arena.claim(player, input.invoice);
          if (c.status === "paid") return json({ paid_shannons: c.amount_shannons, payment_hash: c.payment_hash, round_id: String(c.round_id) });
          // in flight: reconcile settles it, and nothing is claimable meanwhile
          return rejected("reason" in c ? c.reason : "claim_pending");
        }
        case "POST /api/trade": {
          const { action_id, spec, order } = readSpecOrder(cfg, input);
          if (order.kind === "refused") return json({ action_id, state: "rejected", reason: order.reason });
          const placed =
            order.kind === "market"
              ? arena.trade(player, { pair: order.pair, side: order.side, qty: order.qty, ...(order.leverage !== undefined ? { leverage: order.leverage } : {}), ...(order.reduce_only !== undefined ? { reduce_only: order.reduce_only } : {}) }, action_id, spec)
              : arena.arm(player, { pair: order.pair, kind: order.kind, side: order.side, qty: order.qty, trigger: order.trigger }, action_id, spec);
          if (placed.status === "rejected") return json({ action_id, state: "rejected", reason: placed.reason });
          return json(reportOf(arena.orderOf(player, action_id)!, cfg));
        }
        case "POST /api/cancel": {
          const target = input.target;
          if (typeof input.action_id !== "string" || typeof target !== "string") throw new BadInput("cancel is { action_id, target }");
          const row = arena.cancelAction(player, target);
          return json(row ? reportOf(row, cfg) : { action_id: target, state: "not_found" });
        }
        case "POST /api/status": {
          if (typeof input.action_id !== "string") throw new BadInput("status is { action_id }");
          const row = arena.orderOf(player, input.action_id);
          return json(row ? reportOf(row, cfg) : { action_id: input.action_id, state: "not_found" });
        }
        case "GET /api/statement":
        case "POST /api/statement": {
          const after = req.method === "GET" ? url.searchParams.get("after") : input.after;
          if (after !== undefined && after !== null && (typeof after !== "string" || !/^\d+$/.test(after))) throw new BadInput("after is the `next` of an earlier statement");
          return json(statementOf(arena.statementData(player, after ? Number(after) : undefined)));
        }
      }
      return rejected("not_found", 404);
    } catch (error) {
      if (error instanceof Rejected) return rejected(error.reason);
      if (error instanceof BadInput || error instanceof SyntaxError) return json({ status: "rejected", reason: "bad_request", message: error.message }, 400);
      return json({ status: "error", message: "internal error" }, 500);
    }
  };
}
