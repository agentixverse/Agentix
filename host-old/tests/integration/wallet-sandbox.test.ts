/**
 * End-to-End Real Workerd Sandbox -> `/wallet` -> `createHostSignHandler` -> `sign()` Integration Test.
 *
 * Proves:
 * 1. A fixture thread running inside `workerd` receives a `trade` call via `sandboxes.ask(...)`.
 * 2. Inside `trade`, the thread calls `env.wallet.request({ method: "wallet_sendCalls", ... })`.
 * 3. The request traverses workerd -> host `/wallet` route -> `walletProvider.handle` ->
 *    `createHostSignHandler` -> `createSigningPipeline.sign()` (with a stub engine).
 * 4. Stored limits from `actions.limits` and trusted `sign.contracts` are applied, and
 *    `AgentixCheck` calls are wrapped into the signed batch and persisted in `wallet_sends`.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeErc20Approve,
  type Call,
  type ProviderSession,
  type Hex,
} from "@agentix/wallet";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createGates } from "../../src/infrastructure/gate";
import { createRooms } from "../../src/infrastructure/rooms";
import { createTools } from "../../src/infrastructure/tools";
import { declaredRooms, declaredTool, deliverTool } from "../../src/infrastructure/declared";
import { createSandboxes, type Sandboxes } from "../../src/sandbox/sandboxes";
import { createInvocationRegistry } from "@agentix/wallet";
import { discoverReleases, installedRelease } from "../../src/threads/releases";
import { createSector } from "../../src/tradespace/sectors";
import { createHostSignHandler } from "../../src/wallet/sign-handler";
import { persistActionLimits } from "../../src/trading/chain-limits";

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const CHECK_CONTRACT: Hex = "0x4444444444444444444444444444444444444444";
const ORB_ADDRESS: Hex = "0x5555555555555555555555555555555555555555";
const CHAIN = "eip155:177" as const;

let sandboxes: Sandboxes | null = null;
const tempDirs: string[] = [];

afterAll(async () => {
  await sandboxes?.stopAll();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function writeWalletFixtureThread(root: string) {
  const dir = join(root, "wallet-fixture");
  mkdirSync(join(dir, "logic"), { recursive: true });
  const manifest = {
    name: "wallet-fixture",
    version: "0.1.0",
    author: "agentix",
    display_name: "Wallet Fixture",
    description: "Workerd fixture thread exercising env.wallet wallet_sendCalls",
    icon: "icon.svg",
    categories: ["exchange"],
    license: "MIT",
    offline: true,
    network: { id: "wallet-fixture", custody: "wallet" },
    hosts: [],
    permissions: ["wallet"],
    account: "Signs swaps through env.wallet in workerd.",
    capabilities: {
      instruments: { kinds: ["spot"] },
      statement: { fees: false },
      trade: { spot: { order_types: ["market"] } },
      sign: {
        chains: [CHAIN],
        standards: ["eip1559"],
        contracts: [
          `${CHAIN}:${TOKEN_IN}`,
          `${CHAIN}:${ROUTER}`,
        ],
      },
    },
  };
  writeFileSync(join(dir, "agx.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, "icon.svg"), "<svg/>");

  const approveData = encodeErc20Approve(ROUTER, 1_000_000n);
  const workerCode = `
import { thread } from "agentix:thread";

export default thread({
  serves: {
    instruments: async () => [],
    statement: async () => ({ as_of: Date.now(), balances: [], positions: [], open_orders: [], lines: [] }),
    status: async ({ action_id }) => ({ action_id, state: "done" }),
    cancel: async ({ action_id }) => ({ action_id, state: "cancelled" }),
    trade: async (input, env) => {
      const res = await env.wallet.request({
        scope: "${CHAIN}",
        request: {
          method: "wallet_sendCalls",
          params: [
            {
              version: "2.0.0",
              chainId: "0xb1",
              from: "${ORB_ADDRESS}",
              calls: [
                { to: "${TOKEN_IN}", data: "${approveData}", value: "0x0" },
                { to: "${ROUTER}", data: "0xdeadbeef", value: "0x0" }
              ]
            }
          ]
        }
      });
      return { action_id: input.action_id, state: "done", reference: res.id };
    }
  }
});
`;
  writeFileSync(join(dir, "logic", "worker.js"), workerCode);
}

describe("M4: Real Workerd Sandbox -> /wallet -> sign() End-to-End", () => {
  test("workerd thread trade calls env.wallet wallet_sendCalls -> sign() applies stored limits and wraps AgentixCheck", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agx-wsb-data-"));
    const threadsDir = mkdtempSync(join(tmpdir(), "agx-wsb-threads-"));
    tempDirs.push(dataDir, threadsDir);

    writeWalletFixtureThread(threadsDir);

    const db = openDatabase(join(dataDir, "agentix.db"));
    migrate(db, MIGRATIONS);

    const log = () => {};
    discoverReleases(db, threadsDir, dataDir, log);

    // Trust and install the discovered release
    const rel = db
      .query<{ hash: string }, [string]>("SELECT hash FROM thread_registry WHERE name = ? LIMIT 1")
      .get("wallet-fixture");
    expect(rel).not.toBeNull();
    db.query("UPDATE thread_registry SET state = 'installed', trusted_by = 'bundled' WHERE hash = ?").run(rel!.hash);

    const { sector } = createSector(db, {
      command_id: "cmd-sec-wsb",
      name: "live-wsb",
      mode: "live",
    });

    const now = Date.now();
    db.query(
      `INSERT INTO instances (sector_id, thread, release_hash, state, created_at)
       VALUES (?, 'wallet-fixture', ?, 'attached', ?)`,
    ).run(sector.id, rel!.hash, now);
    const threadId = Number((db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get())!.id);

    db.query(
      `INSERT INTO orbs (sector_id, instance_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, ?, 'cmd-orb-wsb', 'hash-orb-wsb', 'wsb-orb', 'wallet-fixture', 'connected', ?)`,
    ).run(sector.id, threadId, now);
    const orbId = Number((db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get())!.id);

    db.query(
      `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
       VALUES ('pc_wsb', ?, 'Main', 'local', '{}', ?)`,
    ).run(sector.id, now);
    db.query(
      `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
       VALUES ('oa_wsb', ?, ?, 'eip155', 'pc_wsb', 'stub_wsb', ?, 'eip7702', ?)`,
    ).run(sector.id, orbId, ORB_ADDRESS, now);
    db.query(
      `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
       VALUES ('oa_wsb', ?, NULL, 'agentix', ?)`,
    ).run(CHAIN, now);
    db.query("UPDATE chains SET check_contract = ? WHERE caip2 = ?").run(CHECK_CONTRACT, CHAIN);

    const actionId = "act-wsb-1";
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

    const capturedCalls: Call[][] = [];
    const txHash: Hex = "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const stubProvider: ProviderSession = {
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
        return { providerRef: "stub_wsb", address: ORB_ADDRESS, family: "eip155", accountType: "eip7702" };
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
          blockNumber: 200n,
          gasUsed: 90_000n,
          effectiveGasPrice: 1_000_000_000n,
        };
      },
    };

    const invocations = createInvocationRegistry();
    const hostSign = createHostSignHandler({
      db: () => db,
      getProviderForConnection: async () => stubProvider,
      invocations,
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
        if (body.method === "eth_simulateV1") {
          const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
          const padAddr = (a: string) => `0x${a.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
          const padUint = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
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
      }) as unknown as typeof fetch,
    });
    const walletProvider = hostSign.buildWalletProvider();

    let sb!: Sandboxes;
    const rooms = createRooms({ declared: () => declaredRooms(db), log, onWanted: (id, w) => { if (id !== null) sb.roomsChanged(id, w); } });
    const gates = createGates({ onPaper: () => false, log });
    const tools = createTools({
      tool: (name, orb) => declaredTool(db, name, orb),
      deliver: (t, orb, input, deadline) => deliverTool(db, sb, t, orb, input, deadline),
      gates,
      log,
    });
    sb = createSandboxes({
      dataDir,
      db: () => db,
      log,
      gates,
      kit: { rooms, tools: () => tools, declared: () => declaredRooms(db) },
      walletProvider,
      invocations,
    });
    sandboxes = sb;

    const releaseHash = installedRelease(db, "wallet-fixture")!.hash;
    const scope = { kind: "instance" as const, instance_id: 1, thread: "wallet-fixture", orb_id: orbId, sector_id: sector.id, release_hash: releaseHash };

    // Invoke `trade` inside real workerd — sandboxes.call registers the invocation automatically!
    const answer = (await sb.call(scope, "trade", { action_id: actionId })) as {
      action_id: string;
      state: string;
      reference: string;
    };

    expect(answer.state).toBe("done");
    expect(answer.reference).toBe(txHash);
    expect(capturedCalls.length).toBe(1);

    // Verify AgentixCheck calls were wrapped around [approve, swap]
    const batch = capturedCalls[0]!;
    expect(batch.length).toBe(6);
    expect(batch[0]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());
    expect(batch[4]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());
    expect(batch[5]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());

    // Verify wallet_sends persisted the confirmed send
    const sendRow = db
      .query<{ state: string; tx_hash: string }, [string]>(
        "SELECT state, tx_hash FROM wallet_sends WHERE action_id = ?",
      )
      .get(actionId);
    expect(sendRow?.state).toBe("confirmed");
    expect(sendRow?.tx_hash).toBe(txHash);

    db.close();
  });
});
