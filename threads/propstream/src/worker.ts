// Propstream: a network thread whose venue is the Propstream Arena (rolling perp::isolated rounds paid in CKB
// over Fiber), with its own Fiber node inside the thread (custody: "thread").
//
// - Panel tools (`manifest.tools`) all answer the same flat view-model (types.ts `View`), the keys ui/*.html bind.
// - Serves: the venue's market data, trade/cancel/status/statement, and margin, passed to the Arena.
//   An order while this player isn't in an active round is a report `{ state: "rejected", reason: "not_in_active_round" }`.
// - Clocks: `clock.5s` keeps the node's store (env.store); `clock.1m` settles a pending join, claims what is owed,
//   and re-joins the next cool-off when auto-renew is on. After the Arena says `rate_limited`, those routine clock
//   reads wait (errors.mdx rules 7, 8, 11): the venue's Retry-After capped at 5 minutes, else 1 s doubling to 60 s,
//   starting again once a call succeeds. Panel tools, trades and closes never wait on it.
import { Says, thread } from "agentix:thread";
import { ArenaClient, Rejected } from "./arena-client";
import type { FiberNode, Store } from "./fiber-adapter";
import { bootWallet, remainingBudget, shortfall, spendable, walletState, type Booted, type Secrets } from "./wallet";
import { ckb, emptyState, shannonsOf, STATE_KEY, type ArenaStatus, type State, type View, type WalletState } from "./types";

export const DEFAULT_ARENA = "http://127.0.0.1:4949";
export const NOT_IN_ROUND = "not_in_active_round";

/** nervosnetwork/fiber@1705ddcb config/testnet/config.yml, with only what a node with no sockets of its own can run. */
export const FIBER_TESTNET_CONFIG = `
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

type Env = {
  secrets: Secrets;
  store: Store;
  THREAD_ENV?: Record<string, unknown>;
};

export type Options = {
  /** Makes the node, or null while the release has no fiber.wasm (the wallet is then `fiber_not_built`). */
  fiber: () => FiberNode | null;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
};

type Settings = { arena: string; budgetCap: bigint; feeReserve: bigint };

function settingsOf(env: Env): Settings {
  const te = env.THREAD_ENV ?? {};
  const text = (k: string) => (typeof te[k] === "string" ? (te[k] as string) : undefined);
  return {
    arena: text("PROPSTREAM_ARENA_URL") ?? DEFAULT_ARENA,
    // No budget set means nothing may be spent: a join waits as paused_insufficient_funds until one is given.
    budgetCap: shannonsOf(text("PROPSTREAM_BUDGET_CKB") ?? "0"),
    feeReserve: shannonsOf(text("PROPSTREAM_FEE_RESERVE_CKB") ?? "0.01"),
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const pct = (fraction: string) => {
  const n = Number(fraction) * 100;
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
};

const WALLET_LABEL: Record<WalletState, string> = {
  ready: "Ready",
  paused_insufficient_funds: "Paused: not enough funds",
  channel_opening: "Channel opening",
  fiber_offline: "Fiber offline",
  fiber_not_built: "Fiber not built yet",
};

const OUTCOME_LABEL: Record<string, string> = {
  won: "Won",
  claimable: "Claimable",
  lost: "Finished",
  finished: "Finished",
  refunded: "Refunded",
};

export function createPropstream(opts: Options) {
  const now = opts.now ?? Date.now;
  let booted: Promise<Booted> | null = null;

  const boot = (env: Env) => {
    booted ??= bootWallet({ node: opts.fiber(), secrets: env.secrets, store: env.store, config: FIBER_TESTNET_CONFIG });
    return booted;
  };

  async function readState(env: Env, s: Settings): Promise<{ state: State; version: string | undefined }> {
    const text = await env.store.get(STATE_KEY);
    if (text === null) return { state: emptyState(s.budgetCap), version: undefined };
    const state = JSON.parse(text) as State;
    // The cap is the operator's setting; what was spent is the thread's own record.
    state.budget_cap_shannons = s.budgetCap.toString();
    return { state, version: undefined };
  }
  const writeState = (env: Env, state: State) => env.store.put(STATE_KEY, JSON.stringify(state));

  const arenaOf = (s: Settings, b: Booted) => new ArenaClient(s.arena, opts.fetch, b.auth, now);

  // Rule 11: how long routine clock reads wait after the Arena said rate_limited. Only the clock reads it.
  const MAX_WAIT_MS = 5 * 60_000;
  const backoff = { until: 0, delay: 0 };
  function heardOnClock(e: unknown) {
    if (e instanceof Says && e.kind === "rate_limited") {
      const said = (e as Says & { retry_after_ms?: number }).retry_after_ms;
      backoff.delay = said !== undefined ? Math.min(said, MAX_WAIT_MS) : backoff.delay ? Math.min(backoff.delay * 2, 60_000) : 1000;
      backoff.until = now() + backoff.delay;
    } else if (e === null) {
      backoff.delay = 0;
      backoff.until = 0;
    }
  }

  /** Everything a panel tool does, in order, then the view. Panel tools never throw: trouble shows in the banner. */
  async function run(env: Env, act: (ctx: Ctx) => Promise<void>): Promise<{ view: View; failure: unknown }> {
    const s = settingsOf(env);
    const b = await boot(env);
    const { state } = await readState(env, s);
    const ctx: Ctx = { env, s, b, state, arena: arenaOf(s, b), status: null, channels: [], error: null };
    let failure: unknown = null;
    try {
      if (b.state === "running") ctx.channels = await b.node.listChannels();
      ctx.status = await ctx.arena.status();
      await settlePending(ctx);
      await act(ctx);
      await autoClaim(ctx);
    } catch (e) {
      failure = e;
      ctx.error = message(e);
    }
    state.last_error = ctx.error;
    await writeState(env, state);
    if (b.state === "running") await b.keeper.flush(b.node).catch(() => undefined);
    return { view: viewOf(ctx), failure };
  }

  type Ctx = {
    env: Env;
    s: Settings;
    b: Booted;
    state: State;
    arena: ArenaClient;
    status: ArenaStatus | null;
    channels: Awaited<ReturnType<FiberNode["listChannels"]>>;
    error: string | null;
  };

  async function refresh(ctx: Ctx) {
    if (ctx.b.state === "running") ctx.channels = await ctx.b.node.listChannels();
    ctx.status = await ctx.arena.status();
  }

  /** A join whose payment was still in flight: confirm it once it lands, forget it if it failed. */
  async function settlePending(ctx: Ctx) {
    const p = ctx.state.pending_join;
    if (!p || ctx.b.state !== "running") return;
    const paid = await ctx.b.node.getPayment({ payment_hash: p.payment_hash });
    if (paid.status === "success") {
      await confirmJoin(ctx, p.round_id, p.payment_hash);
    } else if (paid.status === "failed") {
      const refunded = BigInt(ctx.state.spent_shannons) - BigInt(p.amount_shannons ?? "0");
      ctx.state.spent_shannons = (refunded > 0n ? refunded : 0n).toString();
      ctx.state.pending_join = null;
      ctx.error = `the buy-in payment failed${paid.error ? `: ${paid.error}` : ""}`;
    }
  }

  async function confirmJoin(ctx: Ctx, round_id: string, payment_hash: string) {
    if (ctx.b.state !== "running") return;
    const done = await ctx.arena.confirm(round_id, payment_hash);
    if (done instanceof Rejected) {
      ctx.error = `the Arena didn't take the buy-in: ${done.reason}`;
    }
    ctx.state.pending_join = null;
    await refresh(ctx);
  }

  async function join(ctx: Ctx) {
    const st = ctx.status!;
    if (ctx.b.state !== "running") throw new Error(`can't join: ${WALLET_LABEL[walletState(ctx.b, ctx.channels, ctx.state, null, ctx.s.feeReserve)]}`);
    if (st.player?.joined) return;
    if (ctx.state.pending_join) throw new Error("a buy-in is already on its way");
    if (st.round.phase !== "cool_off") throw new Error(`joins open in cool-off; this round is ${st.round.phase}`);
    const buyIn = BigInt(st.round.buy_in_shannons);
    // The money guard: nothing is paid unless both the budget and one ready channel hold buy-in + fees.
    if (shortfall(ctx.state, ctx.channels, buyIn, ctx.s.feeReserve)) return;
    const offer = await ctx.arena.join(ctx.b.pubkey);
    if (offer instanceof Rejected) throw new Error(`the Arena refused the join: ${offer.reason}`);
    if (BigInt(offer.amount_shannons) !== buyIn) {
      throw new Error(`the Arena's invoice asks ${offer.amount_shannons} shannons, not the round's ${buyIn}; not paying it`);
    }
    // Count it spent before paying: a payment that lands after a crash must never be paid again from a fresh budget.
    ctx.state.spent_shannons = (BigInt(ctx.state.spent_shannons) + buyIn).toString();
    await writeState(ctx.env, ctx.state);
    const paid = await ctx.b.node.sendPayment({ invoice: offer.invoice });
    if (paid.status === "failed") {
      ctx.state.spent_shannons = (BigInt(ctx.state.spent_shannons) - buyIn).toString();
      throw new Error(`the buy-in payment failed${paid.error ? `: ${paid.error}` : ""}`);
    }
    if (paid.status === "success") await confirmJoin(ctx, offer.round_id, paid.payment_hash);
    else ctx.state.pending_join = { round_id: offer.round_id, payment_hash: paid.payment_hash, amount_shannons: buyIn.toString() };
  }

  /** What the Arena owes this player, collected one obligation at a time to fresh invoices of the thread's own node. */
  async function autoClaim(ctx: Ctx) {
    if (ctx.b.state !== "running" || !ctx.channels.some((c) => c.ready)) return;
    for (let guard = 0; guard < 10; guard++) {
      const owed = BigInt(ctx.status?.next_claim_shannons ?? ctx.status?.claimable_shannons ?? "0");
      if (owed <= 0n) return;
      const inv = await ctx.b.node.newInvoice({ amount_shannons: owed, description: "Propstream winnings", expiry_s: 3600 });
      const got = await ctx.arena.claim(inv.invoice);
      if (got instanceof Rejected) {
        ctx.error = `the claim was refused: ${got.reason}`;
        return;
      }
      ctx.state.last_claim = { round_id: got.round_id, paid_shannons: got.paid_shannons, at: now() };
      await refresh(ctx);
    }
  }

  function viewOf(ctx: Ctx): View {
    const st = ctx.status;
    const buyIn = st ? BigInt(st.round.buy_in_shannons) : null;
    const ws = walletState(ctx.b, ctx.channels, ctx.state, buyIn, ctx.s.feeReserve);
    const player = st?.player ?? null;
    const last = st?.last_result ?? null;
    const claimed = ctx.state.last_claim;
    const claimable = BigInt(st?.claimable_shannons ?? "0");
    const outcome = last
      ? last.outcome === "won" && claimed && claimed.round_id === last.round_id
        ? "Won · claimed"
        : (OUTCOME_LABEL[last.outcome] ?? "Finished")
      : "";
    const delta = last ? BigInt(last.delta_shannons) : 0n;
    return {
      wallet_state: ws,
      wallet_label: WALLET_LABEL[ws],
      is_ready: ws === "ready",
      is_insufficient_funds: ws === "paused_insufficient_funds",
      is_fiber_not_built: ws === "fiber_not_built",
      is_fiber_offline: ws === "fiber_offline",
      node_pubkey: ctx.b.state === "running" ? ctx.b.pubkey : "",
      spendable_ckb: ckb(spendable(ctx.channels)),
      claimable_ckb: ckb(claimable),
      has_claimable: claimable > 0n,
      budget_cap_ckb: ckb(BigInt(ctx.state.budget_cap_shannons)),
      spent_ckb: ckb(BigInt(ctx.state.spent_shannons)),
      remaining_ckb: ckb(remainingBudget(ctx.state)),
      buy_in_ckb: buyIn === null ? "" : ckb(buyIn),
      auto_renew: ctx.state.auto_renew ? "On" : "Off",
      auto_renew_state: ctx.state.auto_renew ? "on" : "off",
      has_round: !!st,
      round_id: st?.round.id ?? "",
      phase: st ? st.round.phase.replace("_", "-") : "",
      phase_state: st?.round.phase ?? "",
      countdown: st ? countdown(st.round.phase_ends_at - now()) : "",
      players: st?.round.players ?? 0,
      in_round: !!player?.joined,
      rank: player?.rank ? `#${player.rank}` : "–",
      equity_usd: player ? `$${Number(player.equity).toFixed(2)}` : "–",
      return_pct: player ? pct(player.return_pct) : "–",
      trades: player?.trades ?? 0,
      qualified: player?.qualified ? "Qualified" : "Not qualified yet",
      is_qualified: !!player?.qualified,
      has_last_result: !!last,
      last_outcome: outcome,
      last_outcome_state: last?.outcome ?? "",
      last_delta_ckb: last ? `${delta >= 0n ? "+" : ""}${ckb(delta)} CKB` : "",
      last_placement: last?.placement ? `#${last.placement}` : "–",
      has_error: !!ctx.error,
      error_message: ctx.error ?? "",
    };
  }

  // ── Serves: the venue's answers, from the Arena. ──

  /** The Arena, as this thread's player: requests signed with the seed's auth key. */
  const arenaFor = async (env: Env) => arenaOf(settingsOf(env), await boot(env));

  async function trade(input: { action_id: string } & Record<string, unknown>, env: Env) {
    const arena = await arenaFor(env);
    const st = await arena.status(); // a stale tape says venue_down here, before any order goes out
    if (!st.player?.joined || st.round.phase !== "active") {
      return { action_id: input.action_id, state: "rejected", reason: NOT_IN_ROUND };
    }
    const out = await arena.venue("/api/trade", input);
    return out instanceof Rejected ? { action_id: input.action_id, state: "rejected", reason: out.reason } : out;
  }

  async function report(path: string, input: { action_id: string } & Record<string, unknown>, env: Env) {
    const out = await (await arenaFor(env)).venue(path, input);
    return out instanceof Rejected ? { action_id: input.action_id, state: "rejected", reason: out.reason } : out;
  }

  const market = (path: string) => async (input: unknown, env: Env) => (await arenaFor(env)).read(path, input);

  const panel = (act: (ctx: Ctx) => Promise<void>) => async (_input: unknown, env: Env) => (await run(env, act)).view;

  const definition = {
    tools: {
      arena_status: panel(async () => {}),
      join_round: panel(async (ctx) => {
        ctx.state.paused = false;
        await join(ctx);
      }),
      toggle_auto_renew: panel(async (ctx) => {
        ctx.state.auto_renew = !ctx.state.auto_renew;
        if (ctx.state.auto_renew) ctx.state.paused = false;
      }),
      claim_winnings: panel(async () => {}), // run() claims whatever is owed; this tool just asks now
      pause_participation: panel(async (ctx) => {
        ctx.state.auto_renew = false;
        ctx.state.paused = true;
      }),
    },
    serves: {
      instruments: market("/api/instruments"),
      quote: market("/api/quote"),
      bars: market("/api/bars"),
      mark: market("/api/mark"),
      funding: market("/api/funding"),
      margin: market("/api/margin"),
      trade,
      cancel: (input: { action_id: string } & Record<string, unknown>, env: Env) => report("/api/cancel", input, env),
      status: (input: { action_id: string } & Record<string, unknown>, env: Env) => report("/api/status", input, env),
      statement: async (input: unknown, env: Env) => (await arenaFor(env)).read("/api/statement", input ?? {}),
    },
    on: async (room: string, _body: unknown, env: Env) => {
      if (room === "clock.5s") {
        const b = await boot(env);
        if (b.state === "running") await b.keeper.flush(b.node);
      } else if (room === "clock.1m") {
        if (now() < backoff.until) return; // the Arena said wait (rule 11)
        const { failure } = await run(env, async (ctx) => {
          const st = ctx.status!;
          if (ctx.state.auto_renew && !ctx.state.paused && st.round.phase === "cool_off" && !st.player?.joined) await join(ctx);
        });
        heardOnClock(failure);
      }
    },
  };

  return thread(definition);
}

// The release: no fiber.wasm yet, so no node. Once deploy/modal/build_fiber.py has filled logic/, this becomes
//   import * as fiberWasm from "./fiber_wasm.js"; import fiberModule from "./fiber_wasm_bg.wasm";
//   fiber: () => fiberFromWasm(fiberWasm, fiberModule)
// with both names external in host/src/agx/build.ts (see the notes, "Activating the wasm").
export default createPropstream({ fiber: () => null });
