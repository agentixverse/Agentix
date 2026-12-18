// The Arena's HTTP API (deploy/propstream/server, Worker 4's card m2-arena-server), as this thread calls it.
// Every body is JSON; CKB is shannons as decimal strings. The contract this file assumes is listed in
// context/workers/notes/m3-propstream-thread.md ("Arena contract") for the server to match.
//
// Auth: every player route is signed (deploy/propstream/server/src/http.ts `Ed25519Auth`):
//   x-agx-key (hex raw Ed25519 public key), x-agx-timestamp (ms), x-agx-signature (hex) over
//   `${METHOD}\n${pathname + search}\n${timestamp}\n${body}`. The Arena names the player by that key, never by a body field.
//
// Errors (docs/reference/threads/errors.mdx): an Arena that doesn't answer, answers 5xx, or whose price tape is
// older than its own max_stale_ms says `venue_down`. A 4xx `{ status: "rejected", reason }` is not an error: it
// comes back as `Rejected` so a trade can become a report with `state: "rejected"` (errors rule 4).
import { Says } from "agentix:thread";
import type { ArenaStatus } from "./types";
import type { AuthKey } from "./wallet";

/** The routes a player signs; everything else is a public read. */
export const SIGNED_ROUTES: ReadonlySet<string> = new Set([
  "/api/rounds/join",
  "/api/rounds/confirm",
  "/api/claim",
  "/api/trade",
  "/api/cancel",
  "/api/status",
  "/api/statement",
]);

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export class Rejected {
  constructor(readonly reason: string) {}
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class ArenaClient {
  constructor(
    readonly origin: string,
    private readonly fetchFn: Fetch = (input, init) => fetch(input, init),
    private readonly auth: AuthKey | null = null,
    private readonly now: () => number = Date.now,
  ) {}

  /** The name the Arena knows this player by: the auth key's public half. */
  get player(): string | null {
    return this.auth?.publicKeyHex ?? null;
  }

  async #init(path: string, body?: unknown): Promise<RequestInit> {
    const method = body === undefined ? "GET" : "POST";
    const text = body === undefined ? "" : JSON.stringify(body);
    const headers: Record<string, string> = body === undefined ? {} : { "content-type": "application/json" };
    if (SIGNED_ROUTES.has(path.split("?")[0]!)) {
      if (!this.auth) throw new Says("the thread has no key to sign Arena requests with", { kind: "unauthorized" });
      const ts = String(this.now());
      const sig = await this.auth.sign(new TextEncoder().encode(`${method}\n${path}\n${ts}\n${text}`));
      Object.assign(headers, { "x-agx-key": this.auth.publicKeyHex, "x-agx-timestamp": ts, "x-agx-signature": hex(sig) });
    }
    return { method, headers, ...(body === undefined ? {} : { body: text }) };
  }

  async #call(path: string, body?: unknown): Promise<unknown> {
    const init = await this.#init(path, body);
    let res: Response;
    try {
      res = await this.fetchFn(`${this.origin}${path}`, init);
    } catch (e) {
      throw new Says(`the Arena at ${this.origin} isn't answering: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
    }
    if (res.status === 429) {
      const after = Number(res.headers.get("retry-after"));
      throw new Says("the Arena says wait", { kind: "rate_limited", ...(after > 0 ? { retry_after_ms: after * 1000 } : {}) });
    }
    if (res.status >= 500) throw new Says(`the Arena answered ${res.status}`, { kind: "venue_down" });
    if (res.status === 401) throw new Says("the Arena didn't accept this thread's signature", { kind: "unauthorized" });
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Says(`the Arena answered ${res.status} without JSON`, { kind: "venue_down" });
    }
    if (res.status >= 400) {
      const reason = (json as { reason?: unknown } | null)?.reason;
      if (typeof reason === "string") return new Rejected(reason);
      throw new Says(`the Arena refused (${res.status})`, { kind: "refused" });
    }
    return json;
  }

  async #value(path: string, body?: unknown): Promise<unknown> {
    const out = await this.#call(path, body);
    if (out instanceof Rejected) throw new Says(out.reason, { kind: "refused" });
    return out;
  }

  /** The round and this player's place in it. A tape older than the Arena's own limit says venue_down. */
  async status(): Promise<ArenaStatus> {
    const player = this.player;
    const s = (await this.#value(`/api/arena/status${player ? `?player=${player}` : ""}`)) as ArenaStatus;
    if (!s || typeof s !== "object" || !s.round) throw new Says("the Arena's status has no round", { kind: "venue_down" });
    if (!(s.tape_age_ms <= s.max_stale_ms)) {
      throw new Says(`the Arena's prices are ${s.tape_age_ms} ms old, past its ${s.max_stale_ms} ms limit`, { kind: "venue_down" });
    }
    return s;
  }

  /** An invoice for this round's buy-in, payable until cool-off closes. */
  /** `node_pubkey`: the Fiber node the Arena pays winnings to. */
  async join(node_pubkey: string): Promise<{ round_id: string; invoice: string; amount_shannons: string } | Rejected> {
    const out = await this.#call("/api/rounds/join", { node_pubkey });
    return out as { round_id: string; invoice: string; amount_shannons: string } | Rejected;
  }

  async confirm(round_id: string, payment_hash: string): Promise<{ joined: boolean } | Rejected> {
    return (await this.#call("/api/rounds/confirm", { round_id, payment_hash })) as { joined: boolean } | Rejected;
  }

  /** Collects what the Arena owes this player, paid to a fresh invoice from the thread's own node. */
  async claim(invoice: string): Promise<{ paid_shannons: string; payment_hash: string; round_id: string | null } | Rejected> {
    return (await this.#call("/api/claim", { invoice })) as { paid_shannons: string; payment_hash: string; round_id: string | null } | Rejected;
  }

  /** A venue call that answers in a spec shape: a trade, cancel or status report, or market data. */
  async venue(path: string, body: unknown): Promise<unknown> {
    return this.#call(path, body);
  }

  /** As `venue`, where a rejection is a refusal rather than a report. */
  async read(path: string, body: unknown): Promise<unknown> {
    return this.#value(path, body);
  }
}
