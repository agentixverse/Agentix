import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createInvocationRegistry,
  localProviderPlugin,
  solana,
  solanaJsonRpc,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_SYSTEM_PROGRAM,
  type AccountRef,
  type Caip2,
  type SecretStore,
  type SolanaInstruction,
} from "@agentix/wallet";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSector } from "../../src/tradespace/sectors";
import { raiseKill } from "../../src/trading/kills";
import { createHostSignHandler } from "../../src/wallet/sign-handler";

const VALIDATOR_BIN = join(
  homedir(),
  ".local/share/solana/install/active_release/bin/solana-test-validator",
);
const HAS_VALIDATOR = existsSync(VALIDATOR_BIN);
const SOLANA_MAINNET: Caip2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const RPC_PORT = 18921;
const FAUCET_PORT = 19921;
const GOSSIP_PORT = 18151;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

function makeSystemTransferIx(from: string, to: string, amountLamports: bigint): SolanaInstruction {
  const data = new Uint8Array(12);
  const dv = new DataView(data.buffer);
  dv.setUint32(0, 2, true);
  dv.setBigUint64(4, amountLamports, true);
  return {
    programAddress: SOLANA_SYSTEM_PROGRAM,
    accounts: [
      { address: from, role: 3 },
      { address: to, role: 1 },
    ],
    data,
  };
}

/** Wraps compiled Solana messageBytes into an unsigned single-signer Solana wire tx base64. */
async function buildUnsignedWireBase64(account: AccountRef, payload: SolanaInstruction[]): Promise<string> {
  const unsigned = await solana.build({
    node: { url: RPC_URL },
    account,
    network: SOLANA_MAINNET,
    payload,
  });
  const wire = new Uint8Array(1 + 64 + unsigned.messageBytes.length);
  wire[0] = 1; // compact-u16(1) empty signature slot
  wire.set(unsigned.messageBytes, 65);
  return Buffer.from(wire).toString("base64");
}

async function pauseTick(seconds = "0.25") {
  await Bun.spawn(["sleep", seconds], { stdout: "ignore", stderr: "ignore" }).exited;
}

describe.skipIf(!HAS_VALIDATOR)("12.9: Host Solana wallet binding (zero Phoenix code) -> SQLite wallet_sends -> local validator", () => {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  const ledgerDir = `/tmp/agx-129-host-sol-${Date.now()}`;

  beforeAll(async () => {
    proc = Bun.spawn(
      [
        VALIDATOR_BIN,
        "--reset",
        "--ledger",
        ledgerDir,
        "--rpc-port",
        String(RPC_PORT),
        "--faucet-port",
        String(FAUCET_PORT),
        "--gossip-port",
        String(GOSSIP_PORT),
        "--dynamic-port-range",
        "18152-18182",
        "--ticks-per-slot",
        "8",
        "--quiet",
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    for (let i = 0; i < 80; i++) {
      try {
        const res = await fetch(RPC_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
        });
        if ((await res.text()).includes('"ok"')) return;
      } catch {
        // retry
      }
      await pauseTick();
    }
    throw new Error("solana-test-validator did not become healthy in time");
  }, 60_000);

  afterAll(() => {
    proc?.kill();
    rmSync(ledgerDir, { recursive: true, force: true });
  });

  test("host buildWalletProvider enforces trust, network approval, sign.contracts, freeze, submits to validator, persists wallet_sends, and recovers on restart", async () => {
    const db = openDatabase(":memory:");
    migrate(db, MIGRATIONS);
    const localSession = localProviderPlugin.connect({ config: {}, secrets: makeMemorySecrets() });
    const orbAddr = await localSession.createAddress({
      chainType: "solana",
      label: "host-sol-orb",
      idempotencyKey: "host-sol-orb-1",
    });
    const recipient = await localSession.createAddress({
      chainType: "solana",
      label: "host-sol-recipient",
      idempotencyKey: "host-sol-recipient-1",
    });

    // Airdrop SOL to orb on local validator
    await solanaJsonRpc({ url: RPC_URL }, "requestAirdrop", [orbAddr.address, 2_000_000_000]);
    for (let i = 0; i < 40; i++) {
      const bal = await solana.balanceOf({
        node: { url: RPC_URL },
        asset: { network: SOLANA_MAINNET, kind: "native" },
        owner: orbAddr.address,
      });
      if (bal >= 2_000_000_000n) break;
      await pauseTick("0.2");
    }

    // Seed minimal host DB: sector (live), trusted generic release, orb, provider_connection, orb_addresses, address_networks, chains
    const now = Date.now();
    const { sector } = createSector(db, {
      command_id: "cmd-sec-sol-129",
      name: "live-sol",
      mode: "live",
    });
    const manifest = {
      name: "generic-solana",
      version: "0.1.0",
      network: { custody: "wallet" },
      permissions: ["wallet"],
      hosts: [],
      capabilities: {
        sign: {
          chains: [SOLANA_MAINNET],
          standards: ["solana"],
          contracts: [`${SOLANA_MAINNET}:${SOLANA_SYSTEM_PROGRAM}`],
        },
      },
    };
    db.query(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, trusted_by, found_at) VALUES ('sha256:solrel', 'generic-solana', '0.1.0', ?, 'installed', 'bundled', ?)",
    ).run(JSON.stringify(manifest), now);
    db.query(
      "INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'generic-solana', 'sha256:solrel', 'attached', ?)",
    ).run(sector.id, now);
    const threadId = Number(
      db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get()!.id,
    );
    db.query(
      "INSERT INTO orbs (sector_id, instance_id, command_id, command_hash, name, network, state, created_at) VALUES (?, ?, 'cmd-orb-sol-129', 'hash-orb-sol-129', 'sol-orb', 'generic-solana', 'connected', ?)",
    ).run(sector.id, threadId, now);
    const orbId = Number(
      db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get()!.id,
    );
    db.query(
      "INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES ('pc_local', ?, 'Local', 'local', '{}', ?)",
    ).run(sector.id, now);
    db.query(
      "INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES ('oa_sol', ?, ?, 'solana', 'pc_local', ?, ?, 'keypair', ?)",
    ).run(sector.id, orbId, orbAddr.providerRef, orbAddr.address, now);
    db.query(
      "INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa_sol', ?, NULL, 'owner', ?)",
    ).run(SOLANA_MAINNET, now);
    db.query(
      "INSERT OR REPLACE INTO chains (caip2, name, nodes, native, explorer, native_decimals) VALUES (?, 'Solana', ?, 'SOL', 'https://solscan.io', 9)",
    ).run(SOLANA_MAINNET, JSON.stringify([RPC_URL]));

    const invocations = createInvocationRegistry();
    const handler = createHostSignHandler({
      db: () => db,
      getProviderForConnection: async () => localSession,
      invocations,
    });
    const walletProvider = handler.buildWalletProvider();
    const scope = { orb_id: orbId, release_hash: "sha256:solrel", thread: "generic-solana" };

    // 1. standard:connect + read RPC outside invocation
    const connectRes = await walletProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "standard:connect", params: [] } },
      null,
    );
    expect("result" in connectRes).toBe(true);
    const bhRes = await walletProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "getLatestBlockhash", params: [{ commitment: "confirmed" }] } },
      null,
    );
    expect("result" in bhRes).toBe(true);

    // 2. Unapproved network refused with 4100
    const badNet = await walletProvider.handle(
      scope,
      { scope: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", request: { method: "standard:connect", params: [] } },
      null,
    );
    expect("error" in badNet && badNet.error.code).toBe(4100);

    // Insert a real sent action & register active Door invocation
    db.query(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, trade_id, state, started_by, mismatches, created_at) VALUES ('act_sol_host_1', ?, ?, NULL, ?, 'trade', NULL, NULL, 'act_sol_host_1', 'sent', 'user', 0, ?)",
    ).run(sector.id, orbId, threadId, now);
    const invId = invocations.register(orbId, "act_sol_host_1", "sha256:solrel");

    // 3. Disallowed program rejected before signing
    const badTx = await buildUnsignedWireBase64(orbAddr, [
      {
        programAddress: SOLANA_COMPUTE_BUDGET_PROGRAM,
        accounts: [],
        data: new Uint8Array([2, 0, 1, 0, 0]),
      },
    ]);
    const badProgRes = await walletProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "solana:signAndSendTransaction", params: [{ transaction: badTx }] } },
      invId,
    );
    expect("error" in badProgRes && badProgRes.error.message).toMatch(/outside sign\.contracts/);

    // 4. Allowed SystemProgram transfer succeeds, persists wallet_sends, and confirms on validator
    const goodTx = await buildUnsignedWireBase64(orbAddr, [
      makeSystemTransferIx(orbAddr.address, recipient.address, 1_000_000n),
    ]);
    const sendRes = await walletProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "solana:signAndSendTransaction", params: [{ transaction: goodTx }] } },
      invId,
    );
    expect("result" in sendRes).toBe(true);
    const sig = (sendRes as { result: { signature: string } }).result.signature;
    expect(sig.length).toBeGreaterThan(30);
    expect(sig.startsWith("0x")).toBe(false);

    // Verify wallet_sends persisted signed_bytes & base58 handle_id
    const row = db
      .query<{ handle_id: string; signed_bytes: string; state: string }, [string]>(
        "SELECT handle_id, signed_bytes, state FROM wallet_sends WHERE action_id = ?",
      )
      .get("act_sol_host_1")!;
    expect(row.handle_id).toBe(sig);
    expect(row.signed_bytes.startsWith("0x")).toBe(true);

    // Wait for confirmation on validator, then run host recoverPendingSends() to settle wallet_sends -> confirmed
    for (let i = 0; i < 80; i++) {
      const st = await solana.status({ node: { url: RPC_URL }, handle: sig });
      if (st.status.state === "confirmed") break;
      await pauseTick();
    }
    if (row.state !== "confirmed") {
      await handler.recoverPendingSends();
    }
    const settledRow = db
      .query<{ state: string }, [string]>("SELECT state FROM wallet_sends WHERE action_id = ?")
      .get("act_sol_host_1")!;
    expect(settledRow.state).toBe("confirmed");
    const rcptBal = await solana.balanceOf({
      node: { url: RPC_URL },
      asset: { network: SOLANA_MAINNET, kind: "native" },
      owner: recipient.address,
    });
    expect(rcptBal).toBe(1_000_000n);

    // 4b. solana:signTransaction persists handle_kind='signOnly' and NEVER broadcasts on host restart recovery
    const signOnlyRecipient = await localSession.createAddress({
      chainType: "solana",
      label: "host-sol-sign-only-recipient",
      idempotencyKey: "host-sol-sign-only-recipient-1",
    });
    db.query(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, trade_id, state, started_by, mismatches, created_at) VALUES ('act_sol_sign_only', ?, ?, NULL, ?, 'trade', NULL, NULL, 'act_sol_sign_only', 'sent', 'user', 0, ?)",
    ).run(sector.id, orbId, threadId, now);
    const invSignOnly = invocations.register(orbId, "act_sol_sign_only", "sha256:solrel");
    const signOnlyTx = await buildUnsignedWireBase64(orbAddr, [
      makeSystemTransferIx(orbAddr.address, signOnlyRecipient.address, 1_000_000n),
    ]);
    const signOnlyRes = await walletProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "solana:signTransaction", params: [{ transaction: signOnlyTx }] } },
      invSignOnly,
    );
    expect("result" in signOnlyRes).toBe(true);
    const signOnlySig = (signOnlyRes as { result: { signature: string } }).result.signature;
    expect(signOnlySig.length).toBeGreaterThan(30);

    const signOnlyRow = db
      .query<{ handle_kind: string; handle_id: string; state: string }, [string]>(
        "SELECT handle_kind, handle_id, state FROM wallet_sends WHERE action_id = ?",
      )
      .get("act_sol_sign_only")!;
    expect(signOnlyRow.handle_kind).toBe("signOnly");
    expect(signOnlyRow.handle_id).toBe(signOnlySig);

    // Simulate host restart with a fresh handler and a counting fetch wrapper
    let recoverySendTxCalls = 0;
    const countingFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (typeof init?.body === "string") {
        try {
          const parsed = JSON.parse(init.body) as { method?: string };
          if (parsed.method === "sendTransaction") recoverySendTxCalls += 1;
        } catch {
          // ignore non-JSON
        }
      }
      return fetch(input, init);
    }) as typeof fetch;
    const restartedHandler = createHostSignHandler({
      db: () => db,
      getProviderForConnection: async () => localSession,
      invocations,
      fetchImpl: countingFetch,
    });
    await restartedHandler.recoverPendingSends();
    expect(recoverySendTxCalls).toBe(0);

    const sigStatusRes = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getSignatureStatuses",
        params: [[signOnlySig]],
      }),
    });
    const sigStatusJson = (await sigStatusRes.json()) as { result: { value: Array<unknown | null> } };
    expect(sigStatusJson.result.value[0]).toBeNull();

    const signOnlyRcptBal = await solana.balanceOf({
      node: { url: RPC_URL },
      asset: { network: SOLANA_MAINNET, kind: "native" },
      owner: signOnlyRecipient.address,
    });
    expect(signOnlyRcptBal).toBe(0n);

    // 4b. Post-submit getSignatureStatuses RPC failure through buildWalletProvider MUST NOT return 4100,
    //     must return the real signature, persist in SQLite wallet_sends, and retry broadcasts ONCE.
    let statusFailSendTxCalls = 0;
    let statusFailInjected = false;
    const statusFailFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (typeof init?.body === "string") {
        try {
          const parsed = JSON.parse(init.body) as { method?: string };
          if (parsed.method === "sendTransaction") {
            statusFailSendTxCalls += 1;
          } else if (
            parsed.method === "getSignatureStatuses" &&
            statusFailSendTxCalls > 0 &&
            !statusFailInjected
          ) {
            statusFailInjected = true;
            throw new Error("HOST_TRANSIENT_STATUS_READ_FAILURE");
          }
        } catch (err) {
          if (err instanceof Error && err.message === "HOST_TRANSIENT_STATUS_READ_FAILURE") {
            throw err;
          }
        }
      }
      return fetch(input, init);
    }) as typeof fetch;

    const statusFailHandler = createHostSignHandler({
      db: () => db,
      getProviderForConnection: async () => localSession,
      invocations,
      fetchImpl: statusFailFetch,
    });
    const statusFailProvider = statusFailHandler.buildWalletProvider();
    db.prepare(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, trade_id, state, started_by, mismatches, created_at) VALUES ('act_sol_status_fail', ?, ?, NULL, ?, 'trade', NULL, NULL, 'act_sol_status_fail', 'sent', 'user', 0, ?)",
    ).run(sector.id, orbId, threadId, now);
    const invStatusFail = invocations.register(orbId, "act_sol_status_fail", "sha256:solrel");
    const statusFailTx = await buildUnsignedWireBase64(orbAddr, [
      makeSystemTransferIx(orbAddr.address, recipient.address, 222_000n),
    ]);
    const statusFailRes = await statusFailProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "solana:signAndSendTransaction", params: [{ transaction: statusFailTx }] } },
      invStatusFail,
    );
    expect(statusFailInjected).toBe(true);
    expect("result" in statusFailRes).toBe(true);
    const statusFailSig = (statusFailRes as { result: { signature: string } }).result.signature;
    expect(statusFailSig.length).toBeGreaterThan(30);

    const statusFailRow = db
      .query<{ handle_id: string; state: string }, [string]>(
        "SELECT handle_id, state FROM wallet_sends WHERE action_id = ?",
      )
      .get("act_sol_status_fail")!;
    expect(statusFailRow.handle_id).toBe(statusFailSig);
    expect(statusFailRow.state).toBe("submitted");

    // Retry same signed tx via solana:signAndSendTransaction -> must deduplicate, 1 sendTransaction total
    const retryStatusFailRes = await statusFailProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "solana:signAndSendTransaction", params: [{ transaction: statusFailTx }] } },
      invStatusFail,
    );
    expect("result" in retryStatusFailRes).toBe(true);
    expect((retryStatusFailRes as { result: { signature: string } }).result.signature).toBe(statusFailSig);
    expect(statusFailSendTxCalls).toBe(1);

    // 5. Freeze blocks a new signature through host binding
    raiseKill(db, sector.id, { reason: "pressed", level: "freeze", scope: { kind: "orb", id: orbId }, why: "freeze test" }, { kind: "user" });
    const txUnderFreeze = await buildUnsignedWireBase64(orbAddr, [
      makeSystemTransferIx(orbAddr.address, recipient.address, 10_000n),
    ]);
    const frozenRes = await walletProvider.handle(
      scope,
      { scope: SOLANA_MAINNET, request: { method: "solana:signAndSendTransaction", params: [{ transaction: txUnderFreeze }] } },
      invId,
    );
    expect("error" in frozenRes && frozenRes.error.code).toBe(4100);
    expect("error" in frozenRes && frozenRes.error.message).toMatch(/frozen/);

    db.close();
  }, 60_000);
});
