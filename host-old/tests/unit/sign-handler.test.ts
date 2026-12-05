/**
 * M2 End-to-End Host Sign Handler & Wallet Provider Wiring Test.
 *
 * Proves:
 * 1. Door `trade` registers active invocation + stores swap limits via `persistActionLimits`.
 * 2. Thread calls `env.wallet` `wallet_sendCalls` -> reaches `createSigningPipeline.sign()`.
 * 3. Stored limits from `actions.limits` and trusted release `sign.contracts` are applied.
 * 4. `AgentixCheck` calls (`snapshot`, `approve(0)`, `assertAllowanceZero`, `assertMinDelta`)
 *    are wrapped into the signed batch and persisted in SQLite `wallet_sends`.
 * 5. A chain with `check_contract = NULL` refuses swaps (`no_check_contract`).
 * 6. `recoverPendingSends()` recovers in-flight `wallet_sends` without re-signing.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  encodeErc20Approve,
  type Call,
  type ProviderSession,
  type Hex,
  settleSend,
} from "@agentix/wallet";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSector } from "../../src/tradespace/sectors";
import { createInvocationRegistry } from "@agentix/wallet";
import { createHostSignHandler, createSqlitePipelineStore, fetchTxStatusOrResend } from "../../src/wallet/sign-handler";
import { orbGasReserveOf, persistActionLimits } from "../../src/trading/chain-limits";

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const CHECK_CONTRACT: Hex = "0x4444444444444444444444444444444444444444";
const ORB_ADDRESS: Hex = "0x5555555555555555555555555555555555555555";
const CHAIN = "eip155:177" as const;
const RELEASE_HASH = "sha256:trusted-hsk-release-1";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function setupFixture(opts?: { checkContract?: Hex | null }) {
  const dir = mkdtempSync(join(tmpdir(), "agx-sign-handler-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "host.sqlite"));
  migrate(db, MIGRATIONS);

  const now = Date.now();
  const { sector } = createSector(db, {
    name: "live-chain",
    mode: "live",
    command_id: "cmd-sec-1",
  });

  // Insert trusted thread release with sign.contracts
  const manifest = {
    name: "hsk-chain",
    version: "0.1.0",
    author: "agentix",
    display_name: "HSK Chain",
    description: "Test HSK chain thread",
    icon: "icon.svg",
    categories: ["chain"],
    license: "MIT",
    offline: false,
    network: { id: "hsk-chain", custody: "wallet" },
    hosts: ["https://mainnet.hsk.xyz"],
    permissions: ["wallet"],
    account: "Signs swaps on HSK Chain.",
    capabilities: {
      sign: {
        chains: [CHAIN],
        contracts: [
          `${CHAIN}:${TOKEN_IN}`,
          `${CHAIN}:${ROUTER}`,
        ],
      },
    },
  };
  db.query(
    `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
     VALUES (?, 'hsk-chain', '0.1.0', ?, 'trusted', ?)`,
  ).run(RELEASE_HASH, JSON.stringify(manifest), now);

  // Insert orb
  db.query(
    `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
     VALUES (?, 'cmd-orb-1', 'hash-orb-1', 'hsk-orb', 'hsk-chain', 'connected', ?)`,
  ).run(sector.id, now);
  const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

  // Insert provider_connections + orb_addresses + address_networks
  db.query(
    `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
     VALUES ('pc_1', ?, 'Main', 'local', '{}', ?)`,
  ).run(sector.id, now);
  db.query(
    `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
     VALUES ('oa_1', ?, ?, 'eip155', 'pc_1', 'stub_ref_1', ?, 'eip7702', ?)`,
  ).run(sector.id, orbId, ORB_ADDRESS, now);
  db.query(
    `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
     VALUES ('oa_1', ?, NULL, 'agentix', ?)`,
  ).run(CHAIN, now);

  // Set check_contract on chain eip155:177
  const checkAddr = opts?.checkContract === undefined ? CHECK_CONTRACT : opts.checkContract;
  db.query("UPDATE chains SET check_contract = ? WHERE caip2 = ?").run(checkAddr, CHAIN);

  // Attach thread to orb
  db.query(
    `INSERT INTO instances (sector_id, release_hash, thread, state, created_at)
     VALUES (?, ?, 'hsk-chain', 'attached', ?)`,
  ).run(sector.id, RELEASE_HASH, now);
  const threadId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
  db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(threadId, orbId);

  // Insert an admitted action in state 'sent'
  const actionId = "act-swap-1";
  db.query(
    `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade_id, state, started_by, created_at)
     VALUES (?, ?, ?, ?, 'entry', ?, 'sent', 'host', ?)`,
  ).run(actionId, sector.id, orbId, threadId, actionId, now);

  persistActionLimits(db, actionId, {
    chain: CHAIN,
    account: ORB_ADDRESS,
    recipient: ORB_ADDRESS,
    in_asset: TOKEN_IN,
    max_in: "1000000",
    out_asset: TOKEN_OUT,
    min_out: "900000",
    expiry: Math.floor((now + 120_000) / 1000),
  });

  return { db, orbId, actionId };
}

function makeStubProvider(capturedCalls: Call[][]): ProviderSession {
  const txHash: Hex = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  return {
    descriptor: {
      id: "stub",
      name: "Stub",
      kinds: ["wallet"],
      chainTypes: { eip155: { accounts: ["eip7702"] } },
      custody: "local",
      export: "none",
      config: [],
      broadcastByChain: () => "provider",
      capabilities: {
        atomicBatch: true,
        gasSponsorship: false,
        sessionKeys: false,
        signMessage: true,
        signTypedData: true,
      },
    },
    async health() {
      return { ok: true, detail: "ok", latencyMs: 1 };
    },
    async covers() {
      return { ok: true };
    },
    async createAddress() {
      return { providerRef: "stub_ref_1", address: ORB_ADDRESS, family: "eip155", accountType: "eip7702" };
    },
    async send(req) {
      capturedCalls.push(req.payload);
      req.onPrepared?.({ id: txHash });
      return { id: txHash };
    },
    async status(id) {
      return {
        id,
        state: "confirmed",
        txHash,
        blockNumber: 100n,
        gasUsed: 80_000n,
        effectiveGasPrice: 1_000_000_000n,
      };
    },
  };
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
function padAddr(addr: string): string {
  return `0x${addr.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
}
function padUint(n: bigint): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}
const mockSwapRpcFetch = (async (_url: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
  if (body.method === "eth_simulateV1") {
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: [
        {
          calls: [
            {
              status: "0x1",
              logs: [
                { address: TOKEN_IN, topics: [TRANSFER_TOPIC, padAddr(ORB_ADDRESS), padAddr(ROUTER)], data: padUint(1_000_000n) },
                { address: TOKEN_OUT, topics: [TRANSFER_TOPIC, padAddr(ROUTER), padAddr(ORB_ADDRESS)], data: padUint(950_000n) },
              ],
            },
          ],
        },
      ],
    });
  }
  return Response.json({ jsonrpc: "2.0", id: 1, result: "0x0" });
}) as unknown as typeof fetch;

describe("M2: Host Sign Handler & Wallet Provider Wiring", () => {
  test("env.wallet wallet_sendCalls reaches sign(), applies stored limits, wraps AgentixCheck, and persists in wallet_sends", async () => {
    const { db, orbId, actionId } = setupFixture();
    try {
      const capturedCalls: Call[][] = [];
      const stubProvider = makeStubProvider(capturedCalls);
      const invocations = createInvocationRegistry();

      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => stubProvider,
        invocations,
        fetchImpl: mockSwapRpcFetch,
      });
      const rawProvider = hostSign.buildWalletProvider();
    const provider = { handle: (sc: { orb_id: number; release_hash: string; thread: string }, req: { method: string; params?: unknown }, inv: string | null) => rawProvider.handle(sc, { scope: CHAIN, request: req }, inv) };

      // 1. Door registers active invocation for this trade action
      const invocationId = invocations.register(orbId, actionId, RELEASE_HASH);

      // 2. Thread calls env.wallet wallet_sendCalls
      const res = await provider.handle(
        { orb_id: orbId, release_hash: RELEASE_HASH, thread: "hsk-chain" },
        {
          method: "wallet_sendCalls",
          params: [
            {
              version: "2.0.0",
              chainId: "0xb1", // 177
              from: ORB_ADDRESS,
              calls: [
                { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000_000n) },
                { to: ROUTER, data: "0xdeadbeef" },
              ],
            },
          ],
        },
        invocationId,
      );

      if ("error" in res) {
        throw new Error(`unexpected wallet error: ${res.error.message}`);
      }
      expect("result" in res).toBe(true);
      expect(capturedCalls.length).toBe(1);

      // 3. Verify AgentixCheck calls were wrapped around the thread's calls:
      // [snapshot(outAsset), approve(router, maxIn), swap, approve(router, 0), assertAllowanceZero, assertMinDelta]
      const signedBatch = capturedCalls[0]!;
      expect(signedBatch.length).toBe(6);
      expect(signedBatch[0]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());
      expect(signedBatch[4]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());
      expect(signedBatch[5]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());

      // 4. Verify SQLite wallet_sends persisted the intent + confirmed state
      const rows = db.query("SELECT * FROM wallet_sends WHERE action_id = ?").all(actionId) as Array<{
        state: string;
        tx_hash: string;
      }>;
      expect(rows.length).toBe(1);
      expect(rows[0]!.state).toBe("confirmed");
      expect(rows[0]!.tx_hash).toBe(
        "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      );
    } finally {
      db.close();
    }
  });

  test("refuses swap when chain list has no check_contract (no_check_contract)", async () => {
    const { db, orbId, actionId } = setupFixture({ checkContract: null });
    try {
      const capturedCalls: Call[][] = [];
      const stubProvider = makeStubProvider(capturedCalls);
      const invocations = createInvocationRegistry();

      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => stubProvider,
        invocations,
        fetchImpl: mockSwapRpcFetch,
      });
      const rawProvider = hostSign.buildWalletProvider();
    const provider = { handle: (sc: { orb_id: number; release_hash: string; thread: string }, req: { method: string; params?: unknown }, inv: string | null) => rawProvider.handle(sc, { scope: CHAIN, request: req }, inv) };
      const invocationId = invocations.register(orbId, actionId, RELEASE_HASH);

      const res = await provider.handle(
        { orb_id: orbId, release_hash: RELEASE_HASH, thread: "hsk-chain" },
        {
          method: "wallet_sendCalls",
          params: [
            {
              version: "2.0.0",
              chainId: "0xb1",
              from: ORB_ADDRESS,
              calls: [{ to: ROUTER, data: "0xdeadbeef" }],
            },
          ],
        },
        invocationId,
      );

      expect("error" in res).toBe(true);
      if ("error" in res) {
        expect(res.error.message).toContain("AgentixCheck");
      }
      expect(capturedCalls.length).toBe(0);
    } finally {
      db.close();
    }
  });

  test("recoverPendingSends() recovers submitted wallet_sends at boot without re-signing", async () => {
    const { db, actionId } = setupFixture();
    try {
      const now = Date.now();
      db.query(
        `INSERT INTO wallet_sends (
           id, action_id, seq, address_id, chain, intent_hash,
           handle_kind, handle_id, state, created_at, updated_at
         ) VALUES ('ws_pending_1', ?, 1, 'oa_1', ?, 'intent-hash-1', 'tx', '0x1234', 'submitted', ?, ?)`,
      ).run(actionId, CHAIN, now, now);

      const capturedCalls: Call[][] = [];
      const stubProvider = makeStubProvider(capturedCalls);
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => stubProvider,
        invocations: createInvocationRegistry(),
      });

      const recovered = await hostSign.recoverPendingSends();
      expect(recovered).toBe(1);
      expect(capturedCalls.length).toBe(0); // never re-signed!

      const row = db
        .query("SELECT state FROM wallet_sends WHERE id = 'ws_pending_1'")
        .get() as { state: string };
      expect(row.state).toBe("confirmed");
    } finally {
      db.close();
    }
  });

  test("superseded failed intent does not count against action budget on retry", async () => {
    const { db, orbId, actionId } = setupFixture();
    try {
      const capturedCalls: Call[][] = [];
      let failFirst = true;
      const baseStub = makeStubProvider(capturedCalls);
      const flakyStub: ProviderSession = {
        ...baseStub,
        async send(req) {
          if (failFirst) {
            failFirst = false;
            throw new Error("TRANSIENT_PROVIDER_FAIL");
          }
          return baseStub.send!(req);
        },
      };
      const invocations = createInvocationRegistry();
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => flakyStub,
        invocations,
        fetchImpl: mockSwapRpcFetch,
      });
      const rawProvider = hostSign.buildWalletProvider();
    const provider = { handle: (sc: { orb_id: number; release_hash: string; thread: string }, req: { method: string; params?: unknown }, inv: string | null) => rawProvider.handle(sc, { scope: CHAIN, request: req }, inv) };
      const invocationId = invocations.register(orbId, actionId, RELEASE_HASH);

      const reqBody = {
        method: "wallet_sendCalls",
        params: [
          {
            version: "2.0.0",
            chainId: "0xb1",
            from: ORB_ADDRESS,
            calls: [
              { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000_000n) },
              { to: ROUTER, data: "0xdeadbeef" },
            ],
          },
        ],
      };

      // First attempt fails at engine.prepare
      const first = await provider.handle(
        { orb_id: orbId, release_hash: RELEASE_HASH, thread: "hsk-chain" },
        reqBody,
        invocationId,
      );
      expect("error" in first).toBe(true);

      // Retry with the exact same calls succeeds (superseded row excluded from budget sum)
      const second = await provider.handle(
        { orb_id: orbId, release_hash: RELEASE_HASH, thread: "hsk-chain" },
        reqBody,
        invocationId,
      );
      expect("result" in second).toBe(true);

      // Both rows preserved in wallet_sends: 1 superseded + 1 confirmed
      const rows = db
        .query("SELECT state FROM wallet_sends WHERE action_id = ? ORDER BY seq")
        .all(actionId) as Array<{ state: string }>;
      expect(rows.map((r) => r.state)).toEqual(["superseded", "confirmed"]);
    } finally {
      db.close();
    }
  });

  test("recoverPendingSends() releases orphaned reserved rows with no handle_id from mid-prepare crashes", async () => {
    const { db, actionId } = setupFixture();
    try {
      const now = Date.now();
      db.query(
        `INSERT INTO wallet_sends (
           id, action_id, seq, address_id, chain, intent_hash,
           budget_asset, budget_amount, handle_id, state, created_at, updated_at
         ) VALUES ('ws_orphan_reserved', ?, 1, 'oa_1', ?, 'intent-orphan-1', ?, '1000000', NULL, 'reserved', ?, ?)`,
      ).run(actionId, CHAIN, TOKEN_IN, now, now);

      const capturedCalls: Call[][] = [];
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => makeStubProvider(capturedCalls),
        invocations: createInvocationRegistry(),
      });

      await hostSign.recoverPendingSends();
      const row = db
        .query<{ state: string; budget_amount: string | null }, [string]>(
          "SELECT state, budget_amount FROM wallet_sends WHERE id = ?",
        )
        .get("ws_orphan_reserved");
      expect(row).toEqual({ state: "failed", budget_amount: null });
    } finally {
      db.close();
    }
  });

  test("a late in-flight status read while signing never reopens a send another check settled, so its fee is journaled once", () => {
    const { db, actionId } = setupFixture();
    try {
      const journaled: unknown[] = [];
      const store = createSqlitePipelineStore(() => db, (e) => journaled.push(e));
      const { intent } = store.reserveAndPersistIntent({ actionId, accountId: "oa_1", chain: CHAIN, intentHash: "late-pending" });
      const tx = `0x${"cd".repeat(32)}` as Hex;
      store.updateIntent(intent.id, { state: "signing", txHash: tx });
      const seen = { ...intent, state: "signing" as const, txHash: tx };
      const confirmed = { id: tx, state: "confirmed" as const, txHash: tx, gasUsed: 21_000n, effectiveGasPrice: 2n };
      settleSend(store, seen, confirmed);
      settleSend(store, seen, { id: tx, state: "pending" as const });
      const state = db.query<{ state: string }, [string]>("SELECT state FROM wallet_sends WHERE id = ?").get(intent.id)!.state;
      expect(state).toBe("confirmed");
      settleSend(store, { ...seen, state: "submitted" as const }, confirmed);
      expect(journaled.length).toBe(1);
    } finally {
      db.close();
    }
  });
});

// A node that answers each method from a table, and records what it was sent.
function fakeNode(answers: Record<string, { result?: unknown; error?: string }>) {
  const sent: { method: string; params: unknown[] }[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    sent.push({ method, params });
    const a = answers[method] ?? { result: null };
    return new Response(JSON.stringify(a.error ? { jsonrpc: "2.0", id: 1, error: { message: a.error } } : { jsonrpc: "2.0", id: 1, result: a.result ?? null }));
  }) as typeof fetch;
  return { sent, fetchImpl };
}

describe("a host-broadcast send the node doesn't have", () => {
  const TX = `0x${"cd".repeat(32)}` as const;
  const BYTES = "0x02f8aa" as const;

  test("is sent again from its stored bytes, and stays in flight", async () => {
    const node = fakeNode({ eth_sendRawTransaction: { result: TX } });
    const { status } = await fetchTxStatusOrResend("http://node", TX, BYTES, node.fetchImpl);
    expect(status.state).toBe("pending");
    expect(node.sent.find((s) => s.method === "eth_sendRawTransaction")?.params).toEqual([BYTES]);
  });

  test("is failed when the node refuses those bytes (its nonce is spent, or the funds are short)", async () => {
    const node = fakeNode({ eth_sendRawTransaction: { error: "nonce too low" } });
    const { status } = await fetchTxStatusOrResend("http://node", TX, BYTES, node.fetchImpl);
    expect(status.state).toBe("failed");
  });

  test("is left in flight when the node already knows it", async () => {
    const node = fakeNode({ eth_getTransactionByHash: { result: { hash: TX } } });
    const { status } = await fetchTxStatusOrResend("http://node", TX, BYTES, node.fetchImpl);
    expect(status.state).toBe("pending");
    expect(node.sent.some((s) => s.method === "eth_sendRawTransaction")).toBe(false);
  });

  test("throws, and changes nothing, when the node can't be reached", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(fetchTxStatusOrResend("http://node", TX, BYTES, down)).rejects.toThrow("fetch failed");
  });
});

describe("12.3k M3: multi-network routing, per-network gas reserve, and 4100 on unapproved networks", () => {
  test("one orb address serves two networks with distinct gas reserves; unapproved network returns 4100 for reads and writes", async () => {
    const { db, orbId } = setupFixture();
    try {
      const now = Date.now();
      const SECOND_CHAIN = "eip155:31337";
      db.query(
        `INSERT OR IGNORE INTO chains (caip2, name, nodes, native, explorer)
         VALUES (?, 'Anvil', '["http://127.0.0.1:8545"]', 'ETH', '')`,
      ).run(SECOND_CHAIN);
      db.query("UPDATE address_networks SET gas_reserve = '1000000000000000000' WHERE address_id = 'oa_1' AND network = ?").run(CHAIN);
      db.query(
        `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
         VALUES ('oa_1', ?, '2000000000000000000', 'owner', ?)`,
      ).run(SECOND_CHAIN, now);

      const MULTI_HASH = "rel-multi-net";
      const rel = db.query<{ manifest: string }, [string]>("SELECT manifest FROM thread_registry WHERE hash = ?").get(RELEASE_HASH)!;
      const manifest = JSON.parse(rel.manifest) as { capabilities: { sign: { chains: string[] } } };
      manifest.capabilities.sign.chains = [CHAIN, SECOND_CHAIN];
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, trusted_by, found_at)
         VALUES (?, 'hsk-multi', '1.0.0', ?, 'installed', 'bundled', ?)`,
      ).run(MULTI_HASH, JSON.stringify(manifest), now);

      // Door holds back each network's own gas reserve (P5)
      expect(orbGasReserveOf(db, orbId, CHAIN)).toBe(1_000_000_000_000_000_000n);
      expect(orbGasReserveOf(db, orbId, SECOND_CHAIN)).toBe(2_000_000_000_000_000_000n);

      const capturedCalls: Call[][] = [];
      const stubProvider = makeStubProvider(capturedCalls);
      const invocations = createInvocationRegistry();
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => stubProvider,
        invocations,
      });
      const provider = hostSign.buildWalletProvider();
      const scope = { orb_id: orbId, release_hash: MULTI_HASH, thread: "hsk-multi" };

      // Both approved networks return their own chainId and the SAME orb address
      const cid1 = await provider.handle(scope, { scope: CHAIN, request: { method: "eth_chainId" } }, null);
      const cid2 = await provider.handle(scope, { scope: SECOND_CHAIN, request: { method: "eth_chainId" } }, null);
      expect("result" in cid1 && cid1.result).toBe("0xb1");
      expect("result" in cid2 && cid2.result).toBe("0x7a69");

      const acc1 = await provider.handle(scope, { scope: CHAIN, request: { method: "eth_accounts" } }, null);
      const acc2 = await provider.handle(scope, { scope: SECOND_CHAIN, request: { method: "eth_accounts" } }, null);
      expect("result" in acc1 && acc1.result).toEqual([ORB_ADDRESS]);
      expect("result" in acc2 && acc2.result).toEqual([ORB_ADDRESS]);

      // Unapproved network gets 4100 for BOTH reads (eth_chainId) and writes (wallet_sendCalls) (P4)
      const unapprovedRead = await provider.handle(scope, { scope: "eip155:1", request: { method: "eth_chainId" } }, null);
      expect("error" in unapprovedRead && unapprovedRead.error.code).toBe(4100);

      const unapprovedWrite = await provider.handle(
        scope,
        {
          scope: "eip155:1",
          request: {
            method: "wallet_sendCalls",
            params: [{ version: "2.0.0", chainId: "0x1", from: ORB_ADDRESS, calls: [{ to: ROUTER, data: "0xdeadbeef" }] }],
          },
        },
        null,
      );
      expect("error" in unapprovedWrite && unapprovedWrite.error.code).toBe(4100);
    } finally {
      db.close();
    }
  });
});
