import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  createInMemoryPipelineStore,
  createSolanaSigningPipeline,
  localProviderPlugin,
  solana,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_SYSTEM_PROGRAM,
  WalletSignRefused,
  type ActionContext,
  type Caip2,
  type KillLevel,
  type SecretStore,
} from "../../src";
// @ts-expect-error thread.js is plain JS without .d.ts
import { solana as kitSolana } from "../../../sandbox/src/kit/thread.js";

const VALIDATOR_BIN = join(
  homedir(),
  ".local/share/solana/install/active_release/bin/solana-test-validator",
);
const HAS_VALIDATOR = existsSync(VALIDATOR_BIN);
const SOLANA_MAINNET: Caip2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const RPC_PORT = 18911;
const FAUCET_PORT = 19911;
const GOSSIP_PORT = 18111;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

function makeSystemTransferIx(from: string, to: string, amountLamports: bigint) {
  const data = new Uint8Array(12);
  const dv = new DataView(data.buffer);
  dv.setUint32(0, 2, true); // SystemInstruction::Transfer
  dv.setBigUint64(4, amountLamports, true);
  return {
    programAddress: address(SOLANA_SYSTEM_PROGRAM),
    accounts: [
      { address: address(from), role: 3 as const }, // WRITABLE_SIGNER
      { address: address(to), role: 1 as const }, // WRITABLE
    ],
    data,
  };
}

async function waitForConfirmed(sig: string, signedBytes?: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    const res =
      i % 4 === 3 && signedBytes
        ? await solana.resend({ node: { url: RPC_URL }, handle: sig, signedBytes })
        : await solana.status({ node: { url: RPC_URL }, handle: sig });
    if (res.status.state === "confirmed") return;
    if (res.status.state === "reverted" || res.status.state === "failed") {
      throw new Error(`Solana tx ${sig} failed: ${JSON.stringify(res.status)}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Solana confirmation of ${sig}`);
}

describe.skipIf(!HAS_VALIDATOR)("12.9: Venue-agnostic Solana Wallet Standard signing, denial, confirmation & restart recovery (local validator)", () => {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  const ledgerDir = `/tmp/agx-129-sol-wallet-${Date.now()}`;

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
        "18112-18142",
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
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("solana-test-validator did not become healthy in time");
  }, 60_000);

  afterAll(() => {
    proc?.kill();
    rmSync(ledgerDir, { recursive: true, force: true });
  });

  test("standard:connect, denial matrix, real signAndSend confirmation, signTransaction binding, and crash recovery", async () => {
    const rpc = createSolanaRpc(RPC_URL);
    const secrets = makeMemorySecrets();
    const baseEngine = localProviderPlugin.connect({ config: {}, secrets });
    let signCount = 0;
    const countingEngine = {
      descriptor: baseEngine.descriptor,
      health: () => baseEngine.health(),
      covers: (ct: Parameters<typeof baseEngine.covers>[0], net: Parameters<typeof baseEngine.covers>[1]) =>
        baseEngine.covers(ct, net),
      createAddress: (req: Parameters<typeof baseEngine.createAddress>[0]) => baseEngine.createAddress(req),
      status: (id: string, chain: Caip2) => baseEngine.status(id, chain),
      async sign(
        ct: Parameters<NonNullable<typeof baseEngine.sign>>[0],
        unsigned: Parameters<NonNullable<typeof baseEngine.sign>>[1],
      ) {
        signCount += 1;
        return baseEngine.sign!(ct, unsigned);
      },
    };

    const orb = await countingEngine.createAddress({
      chainType: "solana",
      label: "orb-sol-129",
      idempotencyKey: "orb-sol-129-1",
    });
    const recipient = await generateKeyPairSigner();

    // Fund orb on local validator
    await rpc.requestAirdrop(address(orb.address), lamports(2_000_000_000n)).send();
    for (let i = 0; i < 40; i++) {
      const bal = await rpc.getBalance(address(orb.address)).send();
      if (bal.value >= 2_000_000_000n) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const store = createInMemoryPipelineStore();
    let killLevel: KillLevel = "none";
    let currentAction: ActionContext = {
      actionId: "act-sol-1",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-trusted",
      trustedReleaseHash: "rel-trusted",
      inDoorInvocation: true,
      riskReducing: false,
    };

    const pipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === currentAction.actionId ? currentAction : null),
      getKillLevel: () => killLevel,
      provider: countingEngine,
      store,
      node: () => ({ url: RPC_URL }),
    });

    const provider = solana.provider!({
      network: SOLANA_MAINNET,
      deps: {
        isTrustedRelease: (s) => s.release_hash === "rel-trusted",
        getAccount: () => ({ address: orb.address }),
        rpcCall: async (_net, method, params) => {
          const res = (await fetch(RPC_URL, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          }).then((r) => r.json())) as { result?: unknown; error?: { message: string } };
          if (res.error) throw new Error(res.error.message);
          return res.result;
        },
        signAndSend: async (_ctx, txBase64, _invId, options) => {
          const out = await pipeline.execute({
            mode: "signAndSend",
            actionId: currentAction.actionId,
            account: orb,
            accountId: "oa_sol_1",
            network: SOLANA_MAINNET,
            txBase64,
            allowedContracts: [SOLANA_SYSTEM_PROGRAM],
            options,
          });
          return { signature: out.signature };
        },
        signTransaction: async (_ctx, txBase64) => {
          const out = await pipeline.execute({
            mode: "signTransaction",
            actionId: currentAction.actionId,
            account: orb,
            accountId: "oa_sol_1",
            network: SOLANA_MAINNET,
            txBase64,
            allowedContracts: [SOLANA_SYSTEM_PROGRAM],
          });
          return { signedTransaction: out.signedTransaction, signature: out.signature };
        },
      },
    });

    const envWallet = {
      async request(
        scoped: { scope: Caip2; request: { method: string; params?: unknown } },
        invId?: string,
      ) {
        const res = await provider.handle(
          { orb_id: 1, release_hash: "rel-trusted", thread: "generic-sol" },
          scoped.request,
          invId ?? null,
        );
        if ("error" in res) throw Object.assign(new Error(res.error.message), { code: res.error.code });
        return res.result;
      },
    };

    // 1. standard:connect & read RPC work outside an invocation
    const kitOutside = kitSolana(envWallet, SOLANA_MAINNET);
    const connected = await kitOutside.connect();
    expect(connected[0]!.address).toBe(orb.address);
    expect(kitOutside.address).toBe(orb.address);

    const bhRes = (await kitOutside.request({
      method: "getLatestBlockhash",
      params: [{ commitment: "confirmed" }],
    })) as { value: { blockhash: string; lastValidBlockHeight: number } };
    expect(typeof bhRes.value.blockhash).toBe("string");

    const buildTransferTx = (lamportsAmt: bigint, bh = bhRes.value.blockhash) =>
      compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(address(orb.address), m),
          (m) =>
            setTransactionMessageLifetimeUsingBlockhash(
              { blockhash: blockhash(bh), lastValidBlockHeight: BigInt(bhRes.value.lastValidBlockHeight) },
              m,
            ),
          (m) =>
            appendTransactionMessageInstructions(
              [makeSystemTransferIx(orb.address, String(recipient.address), lamportsAmt)],
              m,
            ),
        ),
      );

    // 2. Denial checks (0 signatures produced)
    // 2a. Out-of-invocation refused
    await expect(kitOutside.signAndSendTransactions([buildTransferTx(10_000n)])).rejects.toThrow(
      /active door call/,
    );
    expect(signCount).toBe(0);

    // 2b. Disallowed program refused
    const badProgTx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(orb.address), m),
        (m) =>
          setTransactionMessageLifetimeUsingBlockhash(
            { blockhash: blockhash(bhRes.value.blockhash), lastValidBlockHeight: 100n },
            m,
          ),
        (m) =>
          appendTransactionMessageInstructions(
            [
              {
                programAddress: address(SOLANA_COMPUTE_BUDGET_PROGRAM),
                accounts: [],
                data: new Uint8Array([2, 0, 1, 0, 0]),
              },
            ],
            m,
          ),
      ),
    );
    await expect(
      pipeline.execute({
        mode: "signAndSend",
        actionId: currentAction.actionId,
        account: orb,
        accountId: "oa_sol_1",
        network: SOLANA_MAINNET,
        txBase64: getBase64EncodedWireTransaction(badProgTx),
        allowedContracts: [SOLANA_SYSTEM_PROGRAM],
      }),
    ).rejects.toThrow(/outside sign\.contracts/);
    expect(signCount).toBe(0);

    // 2c. Failed simulation (transferring more than orb owns) refused before signing
    await expect(
      pipeline.execute({
        mode: "signAndSend",
        actionId: currentAction.actionId,
        account: orb,
        accountId: "oa_sol_1",
        network: SOLANA_MAINNET,
        txBase64: getBase64EncodedWireTransaction(buildTransferTx(999_000_000_000n)),
        allowedContracts: [SOLANA_SYSTEM_PROGRAM],
      }),
    ).rejects.toThrow(/simulation failed/);
    expect(signCount).toBe(0);

    // 2d. Kill switch: freeze refuses all; reduce refuses entry but allows risk-reducing
    killLevel = "freeze";
    await expect(
      pipeline.execute({
        mode: "signAndSend",
        actionId: currentAction.actionId,
        account: orb,
        accountId: "oa_sol_1",
        network: SOLANA_MAINNET,
        txBase64: getBase64EncodedWireTransaction(buildTransferTx(10_000n)),
        allowedContracts: [SOLANA_SYSTEM_PROGRAM],
      }),
    ).rejects.toThrow(/frozen/);

    killLevel = "reduce";
    await expect(
      pipeline.execute({
        mode: "signAndSend",
        actionId: currentAction.actionId,
        account: orb,
        accountId: "oa_sol_1",
        network: SOLANA_MAINNET,
        txBase64: getBase64EncodedWireTransaction(buildTransferTx(10_000n)),
        allowedContracts: [SOLANA_SYSTEM_PROGRAM],
      }),
    ).rejects.toThrow(/reduce mode/);
    expect(signCount).toBe(0);

    // 3. Real signAndSend inside active invocation (risk-reducing allowed under reduce!) -> confirms on validator
    currentAction = { ...currentAction, riskReducing: true };
    const boundWallet = {
      request(scoped: { scope: Caip2; request: { method: string; params?: unknown } }) {
        return envWallet.request(scoped, "inv-live-1");
      },
    };
    const kitBound = kitSolana(boundWallet, SOLANA_MAINNET, orb.address);
    const [sig1] = await kitBound.signAndSendTransactions([buildTransferTx(1_000_000n)]);
    expect(typeof sig1).toBe("string");
    expect(sig1.startsWith("0x")).toBe(false);
    expect(signCount).toBe(1);

    const intent1 = [...store.intents.values()][0]!;
    await waitForConfirmed(sig1, intent1.signedBytes);
    const rcptBal1 = BigInt((await rpc.getBalance(recipient.address).send()).value);
    expect(rcptBal1).toBe(1_000_000n);

    // 4. solana:signTransaction returns signed wire bytes bound to that exact message and deduplicates on retry
    killLevel = "none";
    currentAction = { ...currentAction, actionId: "act-sol-cosign", riskReducing: false };
    const bh2 = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    const txForSignOnly = buildTransferTx(500_000n, bh2.blockhash);
    const [signedA] = await kitBound.signTransactions([txForSignOnly]);
    const [signedB] = await kitBound.signTransactions([txForSignOnly]); // exact same message -> deduplicates
    expect(signedA.signature).toBe(signedB.signature);
    expect(signedA.signedTransaction).toBe(signedB.signedTransaction);
    expect(signCount).toBe(2); // only signed once!

    // 5. Crash after persist (before broadcast) -> recoverPendingSends() submits persisted bytes without re-signing
    const crashStore = createInMemoryPipelineStore();
    const crashAction: ActionContext = {
      actionId: "act-sol-crash",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-trusted",
      trustedReleaseHash: "rel-trusted",
      inDoorInvocation: true,
    };
    const crashPipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === crashAction.actionId ? crashAction : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: crashStore,
      node: () => ({ url: RPC_URL }),
      onAfterPrepare: () => {
        throw new Error("SIMULATED_CRASH_BEFORE_BROADCAST");
      },
    });
    const bh3 = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    await expect(
      crashPipeline.execute({
        mode: "signAndSend",
        actionId: crashAction.actionId,
        account: orb,
        accountId: "oa_sol_1",
        network: SOLANA_MAINNET,
        txBase64: getBase64EncodedWireTransaction(buildTransferTx(250_000n, bh3.blockhash)),
        allowedContracts: [SOLANA_SYSTEM_PROGRAM],
      }),
    ).rejects.toThrow("SIMULATED_CRASH_BEFORE_BROADCAST");
    expect(signCount).toBe(3);

    await crashPipeline.recoverPendingSends();
    expect(signCount).toBe(3); // NEVER re-signed!
    const crashIntent = [...crashStore.intents.values()][0]!;
    await waitForConfirmed(crashIntent.handleId!, crashIntent.signedBytes);
    const rcptBal2 = BigInt((await rpc.getBalance(recipient.address).send()).value);
    expect(rcptBal2).toBe(1_000_000n + 250_000n);

    // 6. Restart recovery for solana:signTransaction MUST persist handleKind="signOnly" and NEVER broadcast
    let sendTxRpcCalls = 0;
    const countingFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (typeof init?.body === "string") {
        try {
          const parsed = JSON.parse(init.body) as { method?: string };
          if (parsed.method === "sendTransaction") sendTxRpcCalls += 1;
        } catch {
          // ignore non-JSON
        }
      }
      return fetch(input, init);
    }) as typeof fetch;

    const signOnlyRecipient = await generateKeyPairSigner();
    const signOnlyStore = createInMemoryPipelineStore();
    const signOnlyAction: ActionContext = {
      actionId: "act-sol-sign-only-restart",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-trusted",
      trustedReleaseHash: "rel-trusted",
      inDoorInvocation: true,
    };
    const signOnlyPipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === signOnlyAction.actionId ? signOnlyAction : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: signOnlyStore,
      node: () => ({ url: RPC_URL, fetch: countingFetch }),
    });
    const bh4 = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    const signOnlyTx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(orb.address), m),
        (m) =>
          setTransactionMessageLifetimeUsingBlockhash(
            { blockhash: blockhash(bh4.blockhash), lastValidBlockHeight: bh4.lastValidBlockHeight },
            m,
          ),
        (m) =>
          appendTransactionMessageInstructions(
            [makeSystemTransferIx(orb.address, String(signOnlyRecipient.address), 1_000_000n)],
            m,
          ),
      ),
    );
    const signOnlyRes = await signOnlyPipeline.execute({
      mode: "signTransaction",
      actionId: signOnlyAction.actionId,
      account: orb,
      accountId: "oa_sol_1",
      network: SOLANA_MAINNET,
      txBase64: getBase64EncodedWireTransaction(signOnlyTx),
      allowedContracts: [SOLANA_SYSTEM_PROGRAM],
    });
    const signOnlyIntent = [...signOnlyStore.intents.values()][0]!;
    expect(signOnlyIntent.handleKind).toBe("signOnly");
    expect(signOnlyIntent.state).toBe("submitted");

    // Simulate restart with a fresh pipeline instance backed by the persisted store
    const restartedSignOnlyPipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === signOnlyAction.actionId ? signOnlyAction : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: signOnlyStore,
      node: () => ({ url: RPC_URL, fetch: countingFetch }),
    });
    await restartedSignOnlyPipeline.recoverPendingSends();
    expect(sendTxRpcCalls).toBe(0);
    const sigStatus4 = await rpc
      .getSignatureStatuses([signOnlyRes.signature as Parameters<typeof rpc.getSignatureStatuses>[0][0]])
      .send();
    expect(sigStatus4.value[0]).toBeNull();
    expect(BigInt((await rpc.getBalance(signOnlyRecipient.address).send()).value)).toBe(0n);

    // 7. Crash between onAfterPrepare and return on signTransaction -> ZERO broadcasts on recoverPendingSends()
    const signOnlyCrashRecipient = await generateKeyPairSigner();
    const signOnlyCrashStore = createInMemoryPipelineStore();
    const signOnlyCrashAction: ActionContext = {
      actionId: "act-sol-sign-only-crash",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-trusted",
      trustedReleaseHash: "rel-trusted",
      inDoorInvocation: true,
    };
    const signOnlyCrashPipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === signOnlyCrashAction.actionId ? signOnlyCrashAction : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: signOnlyCrashStore,
      node: () => ({ url: RPC_URL, fetch: countingFetch }),
      onAfterPrepare: () => {
        throw new Error("SIMULATED_CRASH_SIGN_ONLY");
      },
    });
    const bh5 = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    const signOnlyCrashTx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(orb.address), m),
        (m) =>
          setTransactionMessageLifetimeUsingBlockhash(
            { blockhash: blockhash(bh5.blockhash), lastValidBlockHeight: bh5.lastValidBlockHeight },
            m,
          ),
        (m) =>
          appendTransactionMessageInstructions(
            [makeSystemTransferIx(orb.address, String(signOnlyCrashRecipient.address), 1_000_000n)],
            m,
          ),
      ),
    );
    await expect(
      signOnlyCrashPipeline.execute({
        mode: "signTransaction",
        actionId: signOnlyCrashAction.actionId,
        account: orb,
        accountId: "oa_sol_1",
        network: SOLANA_MAINNET,
        txBase64: getBase64EncodedWireTransaction(signOnlyCrashTx),
        allowedContracts: [SOLANA_SYSTEM_PROGRAM],
      }),
    ).rejects.toThrow("SIMULATED_CRASH_SIGN_ONLY");

    const signOnlyCrashIntent = [...signOnlyCrashStore.intents.values()][0]!;
    expect(signOnlyCrashIntent.handleKind).toBe("signOnly");
    expect(signOnlyCrashIntent.state).toBe("signing");

    const restartedCrashPipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === signOnlyCrashAction.actionId ? signOnlyCrashAction : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: signOnlyCrashStore,
      node: () => ({ url: RPC_URL, fetch: countingFetch }),
    });
    await restartedCrashPipeline.recoverPendingSends();
    expect(sendTxRpcCalls).toBe(0);
    const sigStatus5 = await rpc
      .getSignatureStatuses([signOnlyCrashIntent.handleId! as Parameters<typeof rpc.getSignatureStatuses>[0][0]])
      .send();
    expect(sigStatus5.value[0]).toBeNull();
    expect(BigInt((await rpc.getBalance(signOnlyCrashRecipient.address).send()).value)).toBe(0n);

    // 8. Post-submit getSignatureStatuses failure MUST NOT throw or return 4100;
    //    must return the real signature, persist state="submitted", and retry broadcasts ONCE.
    let statusFailSendTxCalls = 0;
    let injectedStatusFailure = false;
    const failNextStatusFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (typeof init?.body === "string") {
        try {
          const parsed = JSON.parse(init.body) as { method?: string };
          if (parsed.method === "sendTransaction") {
            statusFailSendTxCalls += 1;
          } else if (
            parsed.method === "getSignatureStatuses" &&
            statusFailSendTxCalls > 0 &&
            !injectedStatusFailure
          ) {
            injectedStatusFailure = true;
            throw new Error("TRANSIENT_RPC_STATUS_READ_FAILURE");
          }
        } catch (err) {
          if (err instanceof Error && err.message === "TRANSIENT_RPC_STATUS_READ_FAILURE") {
            throw err;
          }
        }
      }
      return fetch(input, init);
    }) as typeof fetch;

    const statusFailRecipient = await generateKeyPairSigner();
    const statusFailStore = createInMemoryPipelineStore();
    const statusFailAction: ActionContext = {
      actionId: "act-sol-post-submit-status-fail",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-trusted",
      trustedReleaseHash: "rel-trusted",
      inDoorInvocation: true,
    };
    const statusFailPipeline = createSolanaSigningPipeline({
      getAction: (id) => (id === statusFailAction.actionId ? statusFailAction : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: statusFailStore,
      node: () => ({ url: RPC_URL, fetch: failNextStatusFetch }),
    });
    const statusFailProvider = solana.provider!({
      network: SOLANA_MAINNET,
      deps: {
        isTrustedRelease: () => true,
        getAccount: () => ({ address: orb.address }),
        signAndSend: async (_ctx, txBase64) => {
          const out = await statusFailPipeline.execute({
            mode: "signAndSend",
            actionId: statusFailAction.actionId,
            account: orb,
            accountId: "oa_sol_1",
            network: SOLANA_MAINNET,
            txBase64,
            allowedContracts: [SOLANA_SYSTEM_PROGRAM],
          });
          return { signature: out.signature };
        },
      },
    });
    const bh6 = (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
    const statusFailTx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(orb.address), m),
        (m) =>
          setTransactionMessageLifetimeUsingBlockhash(
            { blockhash: blockhash(bh6.blockhash), lastValidBlockHeight: bh6.lastValidBlockHeight },
            m,
          ),
        (m) =>
          appendTransactionMessageInstructions(
            [makeSystemTransferIx(orb.address, String(statusFailRecipient.address), 1_000_000n)],
            m,
          ),
      ),
    );
    const statusFailTxB64 = getBase64EncodedWireTransaction(statusFailTx);
    const statusFailScope = { orb_id: 1, release_hash: "rel-trusted", thread: "phoenix" };

    const firstStatusFailRes = await statusFailProvider.handle(
      statusFailScope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: statusFailTxB64 }] },
      "inv-status-fail-1",
    );
    expect(injectedStatusFailure).toBe(true);
    expect("result" in firstStatusFailRes).toBe(true);
    const statusFailSig = (firstStatusFailRes as { result: { signature: string } }).result.signature;
    expect(statusFailSig.length).toBeGreaterThan(30);

    const statusFailIntent = [...statusFailStore.intents.values()][0]!;
    expect(statusFailIntent.state).toBe("submitted");
    expect(statusFailIntent.handleId).toBe(statusFailSig);

    // Retry the same action: must deduplicate and NOT broadcast a second sendTransaction
    const retryStatusFailRes = await statusFailProvider.handle(
      statusFailScope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: statusFailTxB64 }] },
      "inv-status-fail-2",
    );
    expect("result" in retryStatusFailRes).toBe(true);
    expect((retryStatusFailRes as { result: { signature: string } }).result.signature).toBe(statusFailSig);
    expect(statusFailSendTxCalls).toBe(1);

    await waitForConfirmed(statusFailSig);
    expect(BigInt((await rpc.getBalance(statusFailRecipient.address).send()).value)).toBe(1_000_000n);
  }, 60_000);

  test("createSolanaProvider maps WalletSignRefused to 4100 and non-refusal RPC/internal errors to -32603", async () => {
    const scope = { orb_id: 1, release_hash: "rel-trusted", thread: "phoenix" };
    const providerRefused = solana.provider!({
      network: SOLANA_MAINNET,
      deps: {
        isTrustedRelease: () => true,
        getAccount: () => ({ address: "11111111111111111111111111111111" }),
        signAndSend: async () => {
          throw new WalletSignRefused("kill_freeze", "kill switch is frozen");
        },
        signTransaction: async () => {
          throw new WalletSignRefused("contract_not_allowed", "program blocked");
        },
      },
    });
    const resRefusedSend = await providerRefused.handle(
      scope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: "AAAA" }] },
      "inv-1",
    );
    expect(resRefusedSend).toEqual({ error: { code: 4100, message: "kill switch is frozen" } });

    const resRefusedSign = await providerRefused.handle(
      scope,
      { method: "solana:signTransaction", params: [{ transaction: "AAAA" }] },
      "inv-2",
    );
    expect(resRefusedSign).toEqual({ error: { code: 4100, message: "program blocked" } });

    const providerRpcErr = solana.provider!({
      network: SOLANA_MAINNET,
      deps: {
        isTrustedRelease: () => true,
        getAccount: () => ({ address: "11111111111111111111111111111111" }),
        signAndSend: async () => {
          throw new Error("RPC connection reset after broadcast");
        },
        signTransaction: async () => {
          throw new Error("Unexpected internal signer error");
        },
      },
    });
    const resRpcSend = await providerRpcErr.handle(
      scope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: "AAAA" }] },
      "inv-3",
    );
    expect(resRpcSend).toEqual({
      error: { code: -32603, message: "RPC connection reset after broadcast" },
    });

    const resRpcSign = await providerRpcErr.handle(
      scope,
      { method: "solana:signTransaction", params: [{ transaction: "AAAA" }] },
      "inv-4",
    );
    expect(resRpcSign).toEqual({
      error: { code: -32603, message: "Unexpected internal signer error" },
    });
  });
});
