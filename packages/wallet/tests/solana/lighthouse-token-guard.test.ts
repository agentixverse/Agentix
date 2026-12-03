import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  generateKeyPairSigner,
  lamports,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { setDefaultFunder, swapInstructions } from "@orca-so/whirlpools";
import {
  getAssertTokenAccountInstruction,
  IntegerOperator,
  LIGHTHOUSE_PROGRAM_ADDRESS,
} from "lighthouse-sdk";

const VALIDATOR_BIN = join(
  homedir(),
  ".local/share/solana/install/active_release/bin/solana-test-validator",
);
const HAS_VALIDATOR = existsSync(VALIDATOR_BIN);

const MAINNET_RPC = "https://api.mainnet-beta.solana.com";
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

const RPC_PORT = 18899;
const WS_PORT = 18900;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const WS_URL = `ws://127.0.0.1:${WS_PORT}`;

describe.skipIf(!HAS_VALIDATOR)("12.3l M1: Real Orca Whirlpool SOL/USDC swap + Lighthouse AssertTokenAccount (local validator)", () => {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  const ledgerDir = `/tmp/agx-123l-orca-m1-${Date.now()}`;

  beforeAll(async () => {
    // Discover current pool accounts (vaults, tick arrays, oracle, USDC mint) via read-only mainnet quote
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
      "19900",
      "--url",
      MAINNET_RPC,
      "--clone-upgradeable-program",
      LIGHTHOUSE_PROGRAM_ADDRESS,
      "--clone-upgradeable-program",
      ORCA_WHIRLPOOL_PROGRAM,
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

  test("Orca SOL->USDC swap with Lighthouse AssertTokenAccount reverts when min_out > pool output and lands when min_out <= pool output", async () => {
    const rpc = createSolanaRpc(RPC_URL);
    const rpcSubscriptions = createSolanaRpcSubscriptions(WS_URL);
    const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });

    const orb = await generateKeyPairSigner();
    await rpc.requestAirdrop(orb.address, lamports(5_000_000_000n)).send();
    for (let i = 0; i < 30; i++) {
      const bal = await rpc.getBalance(orb.address).send();
      if (bal.value >= 5_000_000_000n) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    const swapIn = 10_000_000n; // 0.01 SOL
    setDefaultFunder(orb);
    const { instructions, quote } = await swapInstructions(
      rpc,
      { inputAmount: swapIn, mint: WSOL_MINT },
      ORCA_SOL_USDC_POOL,
      { slippageToleranceBps: 100 },
    );
    expect(quote.tokenEstOut).toBeGreaterThan(0n);

    // In Orca Whirlpool swapV2: accounts[9] is tokenOwnerAccountB (the orb's USDC token account)
    const swapIx = instructions.find((ix) => ix.programAddress === ORCA_WHIRLPOOL_PROGRAM);
    expect(swapIx).toBeDefined();
    const usdcAta = swapIx!.accounts![9]!.address;

    const solBeforeFail = (await rpc.getBalance(orb.address).send()).value;

    // 1. FAILING: min_out above what the pool gives -> whole tx reverts, SOL not spent, USDC = 0
    const { value: bh1 } = await rpc.getLatestBlockhash().send();
    const failTx = await signTransactionMessageWithSigners(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(orb, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh1, m),
        (m) =>
          appendTransactionMessageInstructions(
            [
              ...instructions,
              getAssertTokenAccountInstruction({
                targetAccount: usdcAta,
                logLevel: 1,
                assertion: {
                  __kind: "Amount",
                  value: quote.tokenEstOut + 100_000n,
                  operator: IntegerOperator.GreaterThanOrEqual,
                },
              }),
            ],
            m,
          ),
      ),
    );
    let reverted = false;
    try {
      await sendAndConfirm(failTx as any, { commitment: "confirmed" });
    } catch {
      reverted = true;
    }
    expect(reverted).toBe(true);
    const solAfterFail = (await rpc.getBalance(orb.address).send()).value;
    expect(solAfterFail).toBe(solBeforeFail); // preflight revert spent 0 SOL

    // 2. PASSING: min_out at quote.tokenMinOut -> swap lands and real USDC arrives!
    const { value: bh2 } = await rpc.getLatestBlockhash().send();
    const passTx = await signTransactionMessageWithSigners(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(orb, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh2, m),
        (m) =>
          appendTransactionMessageInstructions(
            [
              ...instructions,
              getAssertTokenAccountInstruction({
                targetAccount: usdcAta,
                logLevel: 1,
                assertion: {
                  __kind: "Amount",
                  value: quote.tokenMinOut,
                  operator: IntegerOperator.GreaterThanOrEqual,
                },
              }),
            ],
            m,
          ),
      ),
    );
    await sendAndConfirm(passTx as any, { commitment: "confirmed" });

    const usdcBal = BigInt((await rpc.getTokenAccountBalance(usdcAta).send()).value.amount);
    expect(usdcBal).toBeGreaterThanOrEqual(quote.tokenMinOut);
  }, 60_000);
});
