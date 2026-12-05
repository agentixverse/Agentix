import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  address,
  createNoopSigner,
  createSolanaRpc,
  generateKeyPairSigner,
  lamports,
} from "@solana/kit";
import {
  setDefaultFunder,
  setNativeMintWrappingStrategy,
  swapInstructions,
} from "@orca-so/whirlpools";
import { LIGHTHOUSE_PROGRAM_ADDRESS } from "lighthouse-sdk";
import {
  createInMemoryPipelineStore,
  createSigningPipeline,
  localProviderPlugin,
  SOLANA_NATIVE_MINT,
  WalletSignRefused,
  type ActionContext,
  type Caip2,
  type SecretStore,
  type SolanaInstruction,
} from "../../src/index";
import { solana as solanaChainType } from "../../src/chain-types/solana";
// @ts-expect-error thread.js is plain JS without .d.ts
import { solana as kitSolana } from "../../../sandbox/src/kit/thread.js";

const VALIDATOR_BIN = join(
  homedir(),
  ".local/share/solana/install/active_release/bin/solana-test-validator",
);
const HAS_VALIDATOR = existsSync(VALIDATOR_BIN);

const MAINNET_RPC = "https://api.mainnet-beta.solana.com";
const SOLANA_MAINNET: Caip2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const ORCA_WHIRLPOOL_PROGRAM = address("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
const ORCA_SOL_USDC_POOL = address("Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE");
const WSOL_MINT = address("So11111111111111111111111111111111111111112");
const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

const BUILTIN_PROGRAMS = new Set([
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "SysvarRent111111111111111111111111111111111",
  ORCA_WHIRLPOOL_PROGRAM,
  WSOL_MINT,
]);

const RPC_PORT = 18999;
const FAUCET_PORT = 19999;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) {
      return map.get(k);
    },
    async set(k, v) {
      map.set(k, v);
    },
    async delete(k) {
      map.delete(k);
    },
  };
}

describe.skipIf(!HAS_VALIDATOR)("12.3l E2E: kit solana() -> signing pipeline -> Lighthouse guard -> local ed25519 -> real Orca Whirlpool swap", () => {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  const ledgerDir = `/tmp/agx-123l-orca-e2e-${Date.now()}`;

  beforeAll(async () => {
    const mainnetRpc = createSolanaRpc(MAINNET_RPC);
    const probeSigner = await generateKeyPairSigner();
    setDefaultFunder(probeSigner);
    const probe = await swapInstructions(
      mainnetRpc,
      { inputAmount: 10_000_000n, mint: WSOL_MINT },
      ORCA_SOL_USDC_POOL,
      { slippageToleranceBps: 100 },
    );

    const toClone = new Set<string>([ORCA_SOL_USDC_POOL, USDC_MINT]);
    for (const ix of probe.instructions) {
      for (const acc of ix.accounts ?? []) {
        const a = String(acc.address);
        if (!BUILTIN_PROGRAMS.has(a) && a !== String(probeSigner.address)) {
          toClone.add(a);
        }
      }
    }

    const args = [
      VALIDATOR_BIN,
      "--reset",
      "--ledger",
      ledgerDir,
      "--rpc-port",
      String(RPC_PORT),
      "--faucet-port",
      String(FAUCET_PORT),
      "--url",
      MAINNET_RPC,
      "--clone-upgradeable-program",
      LIGHTHOUSE_PROGRAM_ADDRESS,
      "--clone-upgradeable-program",
      ORCA_WHIRLPOOL_PROGRAM,
      "--ticks-per-slot",
      "8",
      "--quiet",
    ];
    for (const acc of toClone) {
      args.push("--maybe-clone", acc);
    }

    proc = Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });

    for (let i = 0; i < 60; i++) {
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
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("solana-test-validator did not become healthy in time");
  }, 60_000);

  afterAll(() => {
    proc?.kill();
  });

  test("real Orca SOL->USDC swap simulates, guards, signs with local ed25519, lands on validator, and settles USDC", async () => {
    const rpc = createSolanaRpc(RPC_URL);
    const secrets = makeMemorySecrets();
    const engine = localProviderPlugin.connect({ config: {}, secrets });

    const account = await engine.createAddress({
      chainType: "solana",
      label: "orb-sol-e2e",
      idempotencyKey: "orb-sol-e2e-1",
    });

    // Fund the orb's ed25519 address on the local validator
    const orbAddr = address(account.address);
    await rpc.requestAirdrop(orbAddr, lamports(5_000_000_000n)).send();
    let solBefore = 0n;
    for (let i = 0; i < 30; i++) {
      const bal = await rpc.getBalance(orbAddr).send();
      if (bal.value >= 5_000_000_000n) {
        solBefore = bal.value;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(solBefore).toBeGreaterThanOrEqual(5_000_000_000n);

    // P10: orb starts with NO USDC token account before its first buy
    const preTokenAccounts = await rpc
      .getTokenAccountsByOwner(orbAddr, { mint: USDC_MINT }, { encoding: "jsonParsed" })
      .send();
    expect(preTokenAccounts.value.length).toBe(0);

    // Build real Orca Whirlpool SOL->USDC swap instructions for the orb (using ATA wrapping so orb is the sole signer)
    const swapIn = 10_000_000n; // 0.01 SOL
    const noopFunder = createNoopSigner(orbAddr);
    setDefaultFunder(noopFunder);
    setNativeMintWrappingStrategy("ata");
    const { instructions, quote } = await swapInstructions(
      rpc,
      { inputAmount: swapIn, mint: WSOL_MINT },
      ORCA_SOL_USDC_POOL,
      { slippageToleranceBps: 100 },
    );

    const minOut = (quote.tokenEstOut * 95n) / 100n;
    const maxIn = swapIn + 5_000_000n; // allow ATA creation + WSOL wrap rent

    // Convert @solana/kit instructions into pipeline SolanaInstruction[]
    const kitIxs: SolanaInstruction[] = instructions.map((ix) => ({
      programAddress: String(ix.programAddress),
      accounts: (ix.accounts ?? []).map((a) => ({
        address: String(a.address),
        role: a.role,
      })),
      data: ix.data ? new Uint8Array(ix.data) : new Uint8Array(),
    }));

    const store = createInMemoryPipelineStore();
    const action: ActionContext = {
      actionId: "act-sol-orca-e2e-1",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-sol-1",
      trustedReleaseHash: "rel-sol-1",
      inDoorInvocation: true,
      limits: {
        inAsset: SOLANA_NATIVE_MINT,
        outAsset: String(USDC_MINT),
        maxIn,
        minOut,
      },
    };

    const pipeline = createSigningPipeline({
      getAction: (id) => (id === action.actionId ? action : null),
      getKillLevel: () => "none",
      provider: engine,
      store,
      node: () => ({ url: RPC_URL }),
    });

    const allowedPrograms = [
      "11111111111111111111111111111111",
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      "ComputeBudget111111111111111111111111111111",
      "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
      String(ORCA_WHIRLPOOL_PROGRAM),
    ];

    // Wire the thread kit's solana(env.wallet, network) helper to the real pipeline
    let finalOutcome: Awaited<ReturnType<typeof pipeline.sign>> | undefined;
    const envWallet = {
      async request(scoped: { scope: Caip2; request: { method: string; params: Array<{ transaction: string }> } }) {
        if (scoped.request.method === "solana:signAndSendTransaction") {
          const decoded = JSON.parse(
            Buffer.from(scoped.request.params[0]!.transaction, "base64").toString("utf8"),
          ) as { instructions: Array<{ programAddress: string; accounts: Array<{ address: string; role: 0 | 1 | 2 | 3 }>; data: number[] }> };
          const ixs: SolanaInstruction[] = decoded.instructions.map((ix) => ({
            programAddress: ix.programAddress,
            accounts: ix.accounts,
            data: new Uint8Array(ix.data),
          }));
          finalOutcome = await pipeline.sign({
            actionId: action.actionId,
            account,
            accountId: "wa_sol_e2e_1",
            chain: scoped.scope,
            calls: ixs,
            allowedContracts: allowedPrograms,
            checkContract: String(LIGHTHOUSE_PROGRAM_ADDRESS),
          });
          return { signature: finalOutcome.handleId };
        }
        throw new Error(`unexpected method ${scoped.request.method}`);
      },
    };

    const solKit = kitSolana(envWallet, SOLANA_MAINNET, account.address);
    const [sig] = await solKit.signAndSendTransactions([
      {
        instructions: kitIxs.map((ix) => ({
          programAddress: ix.programAddress,
          accounts: ix.accounts,
          data: Array.from(ix.data),
        })),
      },
    ]);
    expect(typeof sig).toBe("string");
    expect(sig.length).toBeGreaterThan(30);
    expect(finalOutcome).toBeDefined();
    expect(sig.startsWith("0x")).toBe(false);

    // Wait for confirmation on the local validator via ct.status / ct.resend
    const intent = [...store.intents.values()][0];
    let confirmed = finalOutcome!.status.state === "confirmed";
    let lastStatus: unknown = finalOutcome!.status;
    for (let i = 0; i < 120 && !confirmed; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const res =
        i % 4 === 3 && intent?.signedBytes
          ? await solanaChainType.resend({
              node: { url: RPC_URL },
              handle: sig,
              signedBytes: intent.signedBytes,
            })
          : await solanaChainType.status({ node: { url: RPC_URL }, handle: sig });
      lastStatus = res.status;
      if (res.status.state === "reverted" || res.status.state === "failed") {
        throw new Error(`Transaction failed on validator: ${JSON.stringify(res.status)}`);
      }
      if (res.status.state === "confirmed") {
        confirmed = true;
      }
    }
    if (!confirmed) {
      const wireB64 = intent?.signedBytes?.startsWith("0x")
        ? Buffer.from(intent.signedBytes.slice(2), "hex").toString("base64")
        : "";
      const simRes = await fetch(RPC_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "simulateTransaction",
          params: [wireB64, { encoding: "base64", sigVerify: true, commitment: "confirmed" }],
        }),
      });
      const simJson = await simRes.text();
      throw new Error(`Not confirmed: sig=${sig}, lastStatus=${JSON.stringify(lastStatus)}, sigVerifySim=${simJson}`);
    }
    expect(confirmed).toBe(true);

    // Verify real on-chain post-swap balances: USDC >= minOut, SOL spent <= maxIn + fee + rent
    const tokenAccounts = await rpc
      .getTokenAccountsByOwner(orbAddr, { mint: USDC_MINT }, { encoding: "jsonParsed" })
      .send();
    expect(tokenAccounts.value.length).toBeGreaterThanOrEqual(1);
    const usdcAmount = BigInt(
      tokenAccounts.value[0]!.account.data.parsed.info.tokenAmount.amount,
    );
    expect(usdcAmount).toBeGreaterThanOrEqual(minOut);

    const solAfter = (await rpc.getBalance(orbAddr).send()).value;
    const solSpent = solBefore - solAfter;
    expect(solSpent).toBeGreaterThan(0n);
    expect(solSpent).toBeLessThanOrEqual(maxIn + 5_000_000n);
  }, 60_000);

  test("P11: swap with extra SystemProgram.transfer drain to a stranger is refused at verify through real ct.simulate; nothing lands", async () => {
    const rpc = createSolanaRpc(RPC_URL);
    const secrets = makeMemorySecrets();
    const engine = localProviderPlugin.connect({ config: {}, secrets });
    const account = await engine.createAddress({
      chainType: "solana",
      label: "orb-sol-p11",
      idempotencyKey: "orb-sol-p11-1",
    });

    const orbAddr = address(account.address);
    await rpc.requestAirdrop(orbAddr, lamports(5_000_000_000n)).send();
    let solBefore = 0n;
    for (let i = 0; i < 30; i++) {
      const bal = await rpc.getBalance(orbAddr).send();
      if (bal.value >= 5_000_000_000n) {
        solBefore = bal.value;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(solBefore).toBeGreaterThanOrEqual(5_000_000_000n);

    const swapIn = 10_000_000n; // 0.01 SOL
    const noopFunder = createNoopSigner(orbAddr);
    setDefaultFunder(noopFunder);
    setNativeMintWrappingStrategy("ata");
    const { instructions, quote } = await swapInstructions(
      rpc,
      { inputAmount: swapIn, mint: WSOL_MINT },
      ORCA_SOL_USDC_POOL,
      { slippageToleranceBps: 100 },
    );

    // Append an extra SystemProgram.transfer of 0.1 SOL (100_000_000 lamports) to a stranger
    const stranger = await generateKeyPairSigner();
    const drainData = new Uint8Array(12);
    const dv = new DataView(drainData.buffer);
    dv.setUint32(0, 2, true); // SystemInstruction::Transfer
    dv.setBigUint64(4, 100_000_000n, true);
    const drainIx: SolanaInstruction = {
      programAddress: "11111111111111111111111111111111",
      accounts: [
        { address: account.address, role: 3 },
        { address: String(stranger.address), role: 1 },
      ],
      data: drainData,
    };

    const kitIxs: SolanaInstruction[] = [
      ...instructions.map((ix) => ({
        programAddress: String(ix.programAddress),
        accounts: (ix.accounts ?? []).map((a) => ({
          address: String(a.address),
          role: a.role,
        })),
        data: ix.data ? new Uint8Array(ix.data) : new Uint8Array(),
      })),
      drainIx,
    ];

    const store = createInMemoryPipelineStore();
    const action: ActionContext = {
      actionId: "act-sol-p11-drain",
      state: "sent",
      orbId: 2,
      sectorMode: "live",
      releaseHash: "rel-sol-1",
      trustedReleaseHash: "rel-sol-1",
      inDoorInvocation: true,
      limits: {
        inAsset: SOLANA_NATIVE_MINT,
        outAsset: String(USDC_MINT),
        maxIn: swapIn + 5_000_000n,
        minOut: (quote.tokenEstOut * 95n) / 100n,
      },
    };

    const pipeline = createSigningPipeline({
      getAction: (id) => (id === action.actionId ? action : null),
      getKillLevel: () => "none",
      provider: engine,
      store,
      node: () => ({ url: RPC_URL }),
    });

    const allowedPrograms = [
      "11111111111111111111111111111111",
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      "ComputeBudget111111111111111111111111111111",
      "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
      String(ORCA_WHIRLPOOL_PROGRAM),
    ];

    let refused: unknown = null;
    try {
      await pipeline.sign({
        actionId: action.actionId,
        account,
        accountId: "wa_sol_p11",
        chain: SOLANA_MAINNET,
        calls: kitIxs,
        allowedContracts: allowedPrograms,
        checkContract: String(LIGHTHOUSE_PROGRAM_ADDRESS),
      });
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(WalletSignRefused);
    expect((refused as WalletSignRefused).code).toBe("outflow_exceeds_max_in");

    // Nothing landed: orb SOL is completely unchanged
    const solAfter = (await rpc.getBalance(orbAddr).send()).value;
    expect(BigInt(solAfter)).toBe(solBefore);
  }, 60_000);

  test("P9: recover() re-sends a persisted Solana tx while blockhash is valid, and fails an expired-blockhash tx without re-signing", async () => {
    const rpc = createSolanaRpc(RPC_URL);
    const secrets = makeMemorySecrets();
    const baseEngine = localProviderPlugin.connect({ config: {}, secrets });
    let signCalls = 0;
    const countingEngine = {
      descriptor: baseEngine.descriptor,
      health: () => baseEngine.health(),
      covers: (ct: Parameters<typeof baseEngine.covers>[0], net: Parameters<typeof baseEngine.covers>[1]) =>
        baseEngine.covers(ct, net),
      createAddress: (req: Parameters<typeof baseEngine.createAddress>[0]) =>
        baseEngine.createAddress(req),
      status: (id: string, chain: Caip2) => baseEngine.status(id, chain),
      async sign(
        ct: Parameters<NonNullable<typeof baseEngine.sign>>[0],
        unsigned: Parameters<NonNullable<typeof baseEngine.sign>>[1],
      ) {
        signCalls += 1;
        return baseEngine.sign!(ct, unsigned);
      },
    };

    const account = await countingEngine.createAddress({
      chainType: "solana",
      label: "orb-sol-p9",
      idempotencyKey: "orb-sol-p9-1",
    });
    const orbAddr = address(account.address);
    await rpc.requestAirdrop(orbAddr, lamports(5_000_000_000n)).send();
    for (let i = 0; i < 30; i++) {
      const bal = await rpc.getBalance(orbAddr).send();
      if (bal.value >= 5_000_000_000n) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    const swapIn = 10_000_000n;
    const noopFunder = createNoopSigner(orbAddr);
    setDefaultFunder(noopFunder);
    setNativeMintWrappingStrategy("ata");
    const { instructions, quote } = await swapInstructions(
      rpc,
      { inputAmount: swapIn, mint: WSOL_MINT },
      ORCA_SOL_USDC_POOL,
      { slippageToleranceBps: 100 },
    );
    const minOut = (quote.tokenEstOut * 95n) / 100n;
    const maxIn = swapIn + 5_000_000n;
    const kitIxs: SolanaInstruction[] = instructions.map((ix) => ({
      programAddress: String(ix.programAddress),
      accounts: (ix.accounts ?? []).map((a) => ({
        address: String(a.address),
        role: a.role,
      })),
      data: ix.data ? new Uint8Array(ix.data) : new Uint8Array(),
    }));
    const allowedPrograms = [
      "11111111111111111111111111111111",
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      "ComputeBudget111111111111111111111111111111",
      "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
      String(ORCA_WHIRLPOOL_PROGRAM),
    ];

    // Part A: crash after persist (before submit) -> recoverPendingSends() re-sends from stored bytes and lands once
    const storeA = createInMemoryPipelineStore();
    const actionA: ActionContext = {
      actionId: "act-sol-p9-valid",
      state: "sent",
      orbId: 3,
      sectorMode: "live",
      releaseHash: "rel-sol-1",
      trustedReleaseHash: "rel-sol-1",
      inDoorInvocation: true,
      limits: { inAsset: SOLANA_NATIVE_MINT, outAsset: String(USDC_MINT), maxIn, minOut },
    };
    const pipelineA = createSigningPipeline({
      getAction: (id) => (id === actionA.actionId ? actionA : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: storeA,
      node: () => ({ url: RPC_URL }),
      onAfterPrepare: () => {
        throw new Error("SIMULATED_CRASH_AFTER_PERSIST");
      },
    });

    await expect(
      pipelineA.sign({
        actionId: actionA.actionId,
        account,
        accountId: "wa_sol_p9",
        chain: SOLANA_MAINNET,
        calls: kitIxs,
        allowedContracts: allowedPrograms,
        checkContract: String(LIGHTHOUSE_PROGRAM_ADDRESS),
      }),
    ).rejects.toThrow("SIMULATED_CRASH_AFTER_PERSIST");
    expect(signCalls).toBe(1);

    // Recover: re-sends from stored signedBytes without calling engine.sign again
    await pipelineA.recoverPendingSends();
    expect(signCalls).toBe(1);

    const intentA = [...storeA.intents.values()][0]!;
    let confirmedA = intentA.state === "confirmed";
    for (let i = 0; i < 120 && !confirmedA; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const res =
        i % 4 === 3 && intentA.signedBytes
          ? await solanaChainType.resend({
              node: { url: RPC_URL },
              handle: intentA.handleId!,
              signedBytes: intentA.signedBytes,
            })
          : await solanaChainType.status({ node: { url: RPC_URL }, handle: intentA.handleId! });
      if (res.status.state === "confirmed") confirmedA = true;
    }
    expect(confirmedA).toBe(true);
    expect(signCalls).toBe(1);

    // Part B: persisted tx whose blockhash expires before recovery -> marked "failed" and never re-signed
    const storeB = createInMemoryPipelineStore();
    const actionB: ActionContext = {
      actionId: "act-sol-p9-expired",
      state: "sent",
      orbId: 3,
      sectorMode: "live",
      releaseHash: "rel-sol-1",
      trustedReleaseHash: "rel-sol-1",
      inDoorInvocation: true,
      limits: { inAsset: SOLANA_NATIVE_MINT, outAsset: String(USDC_MINT), maxIn, minOut },
    };
    const pipelineB = createSigningPipeline({
      getAction: (id) => (id === actionB.actionId ? actionB : null),
      getKillLevel: () => "none",
      provider: countingEngine,
      store: storeB,
      node: () => ({ url: RPC_URL }),
      onAfterPrepare: () => {
        throw new Error("SIMULATED_CRASH_AFTER_PERSIST_B");
      },
    });

    const { value: bhInfo } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    await expect(
      pipelineB.sign({
        actionId: actionB.actionId,
        account,
        accountId: "wa_sol_p9",
        chain: SOLANA_MAINNET,
        calls: kitIxs,
        allowedContracts: allowedPrograms,
        checkContract: String(LIGHTHOUSE_PROGRAM_ADDRESS),
      }),
    ).rejects.toThrow("SIMULATED_CRASH_AFTER_PERSIST_B");
    expect(signCalls).toBe(2);

    // Wait for validator block height to advance well past lastValidBlockHeight (fast with --ticks-per-slot 8)
    const targetHeight = bhInfo.lastValidBlockHeight + 25n;
    for (let i = 0; i < 200; i++) {
      const h = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
      if (h > targetHeight) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    const recoveredB = await pipelineB.recoverPendingSends();
    expect(recoveredB.length).toBe(1);
    expect(recoveredB[0]!.state).toBe("failed");
    expect(signCalls).toBe(2); // never re-signed
  }, 90_000);
});
