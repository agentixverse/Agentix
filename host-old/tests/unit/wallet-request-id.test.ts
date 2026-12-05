/**
 * 12.6a Host Wallet `request_id` Persistence, Dedup & Restart Recovery Test.
 *
 * Proves:
 * 1. Sending a swap with caller-supplied `id: "agx:act-1:1"` stores `request_id` on `wallet_sends`;
 *    a second `wallet_sendCalls` with the same `id` (even with different call bytes) returns the
 *    existing send with **exactly 1** engine submission.
 * 2. Restart recovery (Astra's deciding test at host boundary): after a swap is accepted and
 *    recorded in `wallet_sends`, constructing a brand-new `createHostSignHandler` / EVM provider
 *    on the same SQLite DB (empty in-memory `batchStatuses` map) recovers that exact send and
 *    status via `wallet_getCallsStatus("agx:act-1:1")`.
 * 3. Cross-orb isolation: `wallet_getCallsStatus("agx:act-1:1")` on Orb B returns EIP-5792 5730
 *    (`getCallsStatus(orbB, ...)` returns `null`).
 * 4. Unknown `request_id` returns EIP-5792 5730 (`getCallsStatus` returns `null`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInvocationRegistry,
  encodeErc20Approve,
  type Call,
  type ProviderSession,
  type Hex,
} from "@agentix/wallet";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSector } from "../../src/tradespace/sectors";
import { createHostSignHandler } from "../../src/wallet/sign-handler";
import { persistActionLimits } from "../../src/trading/chain-limits";

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const CHECK_CONTRACT: Hex = "0x4444444444444444444444444444444444444444";
const ORB_A_ADDRESS: Hex = "0x5555555555555555555555555555555555555555";
const ORB_B_ADDRESS: Hex = "0x6666666666666666666666666666666666666666";
const CHAIN = "eip155:177" as const;
const RELEASE_HASH = "sha256:trusted-hsk-release-reqid";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
function padAddr(addr: string): string {
  return `0x${addr.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
}
function padUint(n: bigint): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

const TX_HASH: Hex = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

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
                { address: TOKEN_IN, topics: [TRANSFER_TOPIC, padAddr(ORB_A_ADDRESS), padAddr(ROUTER)], data: padUint(1_000_000n) },
                { address: TOKEN_OUT, topics: [TRANSFER_TOPIC, padAddr(ROUTER), padAddr(ORB_A_ADDRESS)], data: padUint(950_000n) },
              ],
            },
          ],
        },
      ],
    });
  }
  if (body.method === "eth_getTransactionReceipt") {
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: {
        transactionHash: TX_HASH,
        blockHash: "0x1111111111111111111111111111111111111111111111111111111111111111",
        blockNumber: "0x64",
        status: "0x1",
        gasUsed: "0x13880",
        logs: [],
      },
    });
  }
  return Response.json({ jsonrpc: "2.0", id: 1, result: "0x1" });
}) as unknown as typeof fetch;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function setupFixture() {
  const dir = mkdtempSync(join(tmpdir(), "agx-wallet-reqid-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "host.sqlite"));
  migrate(db, MIGRATIONS);

  const now = Date.now();
  const { sector } = createSector(db, {
    name: "live-chain",
    mode: "live",
    command_id: "cmd-sec-1",
  });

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
        contracts: [`${CHAIN}:${TOKEN_IN}`, `${CHAIN}:${ROUTER}`],
      },
    },
  };
  db.query(
    `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
     VALUES (?, 'hsk-chain', '0.1.0', ?, 'trusted', ?)`,
  ).run(RELEASE_HASH, JSON.stringify(manifest), now);

  db.query(
    `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
     VALUES (?, 'cmd-orb-a', 'hash-orb-a', 'hsk-orb-a', 'hsk-chain', 'connected', ?)`,
  ).run(sector.id, now);
  const orbA = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

  db.query(
    `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
     VALUES (?, 'cmd-orb-b', 'hash-orb-b', 'hsk-orb-b', 'hsk-chain', 'connected', ?)`,
  ).run(sector.id, now);
  const orbB = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

  db.query(
    `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
     VALUES ('pc_1', ?, 'Main', 'local', '{}', ?)`,
  ).run(sector.id, now);
  db.query(
    `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
     VALUES ('oa_a', ?, ?, 'eip155', 'pc_1', 'stub_ref_a', ?, 'eip7702', ?)`,
  ).run(sector.id, orbA, ORB_A_ADDRESS, now);
  db.query(
    `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
     VALUES ('oa_b', ?, ?, 'eip155', 'pc_1', 'stub_ref_b', ?, 'eip7702', ?)`,
  ).run(sector.id, orbB, ORB_B_ADDRESS, now);
  db.query(
    `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
     VALUES ('oa_a', ?, NULL, 'agentix', ?), ('oa_b', ?, NULL, 'agentix', ?)`,
  ).run(CHAIN, now, CHAIN, now);

  db.query("UPDATE chains SET check_contract = ? WHERE caip2 = ?").run(CHECK_CONTRACT, CHAIN);

  db.query(
    `INSERT INTO instances (sector_id, release_hash, thread, state, created_at)
     VALUES ((SELECT sector_id FROM orbs WHERE id = ?), ?, 'hsk-chain', 'attached', ?)`,
  ).run(orbA, RELEASE_HASH, now);
  const threadA = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
  db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(threadA, orbA);

  const actionId = "act-1";
  db.query(
    `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade_id, state, started_by, created_at)
     VALUES (?, ?, ?, ?, 'entry', ?, 'sent', 'host', ?)`,
  ).run(actionId, sector.id, orbA, threadA, actionId, now);

  persistActionLimits(db, actionId, {
    chain: CHAIN,
    account: ORB_A_ADDRESS,
    recipient: ORB_A_ADDRESS,
    in_asset: TOKEN_IN,
    max_in: "1000000",
    out_asset: TOKEN_OUT,
    min_out: "900000",
    expiry: Math.floor((now + 120_000) / 1000),
  });

  return { db, orbA, orbB, actionId };
}

function makeStubProvider(capturedCalls: Call[][]): ProviderSession {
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
      return { providerRef: "stub_ref_a", address: ORB_A_ADDRESS, family: "eip155", accountType: "eip7702" };
    },
    async send(req) {
      capturedCalls.push(req.payload);
      req.onPrepared?.({ id: TX_HASH });
      return { id: TX_HASH };
    },
    async status(id) {
      return {
        id,
        state: "confirmed",
        txHash: TX_HASH,
        blockNumber: 100n,
        gasUsed: 80_000n,
        effectiveGasPrice: 1_000_000_000n,
      };
    },
  };
}

describe("wallet_sends.request_id persistence, dedup & restart recovery", () => {
  test("dedups repeat wallet_sendCalls by request_id and recovers across host restart (orb-scoped)", async () => {
    const { db, orbA, orbB, actionId } = setupFixture();
    const capturedCalls: Call[][] = [];
    const provider = makeStubProvider(capturedCalls);

    const buildHost = () => {
      const invocations = createInvocationRegistry();
      const host = createHostSignHandler({
        db: () => db,
        invocations,
        getProviderForConnection: async () => provider,
        fetchImpl: mockSwapRpcFetch,
      });
      const rawProvider = host.buildWalletProvider();
      const handle = (
        sc: { orb_id: number; release_hash: string; thread: string },
        req: { method: string; params?: unknown },
        inv: string | null,
      ) => rawProvider.handle(sc, { scope: CHAIN, request: req }, inv);
      return { invocations, host, handle };
    };

    // First boot: send swap with caller-supplied id "agx:act-1:1"
    const boot1 = buildHost();
    const requestId = "agx:act-1:1";
    const scA = { orb_id: orbA, release_hash: RELEASE_HASH, thread: "hsk-chain" };
    const scB = { orb_id: orbB, release_hash: RELEASE_HASH, thread: "hsk-chain" };
    const swapCalls = [
      { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000_000n) },
      { to: ROUTER, data: "0xdeadbeef" as Hex },
    ];

    const inv1 = boot1.invocations.register(orbA, actionId, RELEASE_HASH);
    const first = await boot1.handle(
      scA,
      {
        method: "wallet_sendCalls",
        params: [{ version: "2.0.0", chainId: "0xb1", from: ORB_A_ADDRESS, id: requestId, calls: swapCalls }],
      },
      inv1,
    );
    if ("error" in first) throw new Error(`unexpected wallet error: ${first.error.message}`);
    expect((first.result as { id: string }).id).toBe(requestId);
    expect(capturedCalls).toHaveLength(1);

    // Verify request_id stored in wallet_sends
    const wsRow = db.query("SELECT request_id, handle_id FROM wallet_sends WHERE request_id = ?").get(requestId) as {
      request_id: string | null;
      handle_id: string | null;
    } | null;
    expect(wsRow).toEqual({ request_id: requestId, handle_id: TX_HASH });

    // Second wallet_sendCalls with same request_id (even with different call bytes!) -> 0 new engine submissions
    const inv2 = boot1.invocations.register(orbA, actionId, RELEASE_HASH);
    const second = await boot1.handle(
      scA,
      {
        method: "wallet_sendCalls",
        params: [
          {
            version: "2.0.0",
            chainId: "0xb1",
            from: ORB_A_ADDRESS,
            id: requestId,
            calls: [
              { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000_000n) },
              { to: ROUTER, data: "0xcafebabe" as Hex },
            ],
          },
        ],
      },
      inv2,
    );
    if ("error" in second) throw new Error(`unexpected wallet error: ${second.error.message}`);
    expect((second.result as { id: string }).id).toBe(requestId);
    expect(capturedCalls).toHaveLength(1);

    // Simulate host restart: brand-new createHostSignHandler / EVM provider on the same SQLite DB
    // (empty in-memory batchStatuses map)
    const boot2 = buildHost();
    const recovered = await boot2.handle(
      scA,
      { method: "wallet_getCallsStatus", params: [requestId] },
      null,
    );
    if ("error" in recovered) throw new Error(`unexpected wallet_getCallsStatus error: ${recovered.error.message}`);
    expect((recovered.result as { status: number }).status).toBe(200);

    // Cross-orb isolation: Orb B asking for Orb A's request_id gets EIP-5792 5730
    const crossOrb = await boot2.handle(
      scB,
      { method: "wallet_getCallsStatus", params: [requestId] },
      null,
    );
    expect("error" in crossOrb && crossOrb.error.code).toBe(5730);

    // Unknown request_id gets EIP-5792 5730
    const unknown = await boot2.handle(
      scA,
      { method: "wallet_getCallsStatus", params: ["agx:unknown:1"] },
      null,
    );
    expect("error" in unknown && unknown.error.code).toBe(5730);

    db.close();
  });
});
