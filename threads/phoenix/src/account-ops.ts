import { Says } from "agentix:thread";
import { address, type Instruction } from "@solana/kit";
import { decodeGlobalConfiguration } from "@/accounts/GlobalConfiguration";
import { buildDepositFundsIx } from "@/core/ixBuilders/DepositFunds";
import { buildEmberDepositIx } from "@/core/ixBuilders/EmberDeposit";
import { buildEmberWithdrawIx } from "@/core/ixBuilders/EmberWithdraw";
import { buildRegisterTraderIx } from "@/core/ixBuilders/RegisterTrader";
import { buildWithdrawFundsIx } from "@/core/ixBuilders/WithdrawFunds";
import {
  getAssociatedTokenAccountAddress,
  getEmberStateAddress,
  getEmberVaultAddress,
  getPhoenixGlobalVaultAddress,
  getPhoenixTraderAddress,
} from "@/pdas";
import type {
  Authority,
  MintAddress,
  TraderAddress,
  WithdrawQueueAddress,
} from "@/primitives/_addressTypes";
import {
  buildSignAndSendOnly,
  MAINNET_USDC_MINT,
  PHOENIX_PROGRAM_ID,
  rpcGetAccountBytes,
  type ExchangeCatalog,
  type SolanaWalletClient,
} from "./phoenix";

export const PHOENIX_API_BASE = "https://perp-api.phoenix.trade";
export const WITHDRAWAL_FEE_NOTE =
  "Immediate USDC withdrawal incurs Phoenix 0.50 USDC fee / FIFO budget queue";

export interface OwnerAuthorization {
  confirmed_by_owner: true;
  authorization_id: string;
}

export interface OwnerAuthorizationInput {
  confirmed_by_owner?: boolean;
  authorization_id?: string;
}

export interface OnboardParentTraderOpts extends OwnerAuthorizationInput {
  gated?: boolean;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  maxPositions?: bigint;
  computeUnitLimit?: number;
}

export type OnboardParentTraderResult =
  | {
      status: "already_registered";
      trader_account: TraderAddress;
    }
  | {
      status: "submitted";
      signature: string;
      trader_account: TraderAddress;
      co_signed: boolean;
    };

export interface DepositParentCollateralInput extends OwnerAuthorizationInput {
  amount: bigint | string;
  useEmber?: boolean;
  inputMint?: string;
  computeUnitLimit?: number;
}

export interface DepositParentCollateralResult {
  status: "submitted";
  signature: string;
  trader_account: TraderAddress;
  amount: string;
}

export interface WithdrawParentCollateralInput extends OwnerAuthorizationInput {
  amount: bigint | string;
  useEmber?: boolean;
  outputMint?: string;
  withdrawQueue?: WithdrawQueueAddress;
  computeUnitLimit?: number;
}

export interface WithdrawParentCollateralResult {
  status: "submitted";
  signature: string;
  trader_account: TraderAddress;
  amount: string;
  fee_note: string;
}

/**
 * Enforces explicit owner authorization before any onboarding, deposit, or withdrawal.
 * The wallet cannot distinguish a venue withdrawal from a trade targeting the same program,
 * so the thread itself must refuse unless confirmed_by_owner === true and authorization_id is non-empty.
 */
export function assertExplicitOwnerAuth(
  input: OwnerAuthorizationInput | null | undefined,
  operation = "account operation",
): OwnerAuthorization {
  if (
    !input ||
    input.confirmed_by_owner !== true ||
    typeof input.authorization_id !== "string" ||
    input.authorization_id.trim().length === 0
  ) {
    throw new Says(
      `Explicit owner authorization required for ${operation}: set confirmed_by_owner=true and a non-empty authorization_id`,
      { kind: "refused" },
    );
  }
  return {
    confirmed_by_owner: true,
    authorization_id: input.authorization_id.trim(),
  };
}

/**
 * Parses a raw micro-unit bigint or decimal string into a positive bigint.
 */
export function parsePositiveAmount(amount: bigint | string, decimals: number): bigint {
  if (typeof amount === "bigint") {
    if (amount <= 0n) {
      throw new Says("Amount must be greater than zero", { kind: "refused" });
    }
    return amount;
  }
  if (typeof amount !== "string") {
    throw new Says("Amount must be a bigint or decimal string", { kind: "refused" });
  }
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Says(`Invalid amount: "${amount}"`, { kind: "refused" });
  }
  const [wholeStr, fracStr = ""] = trimmed.split(".");
  if (fracStr.length > decimals) {
    throw new Says(
      `Amount "${amount}" exceeds maximum precision of ${decimals} decimals`,
      { kind: "refused" },
    );
  }
  const paddedFrac = fracStr.padEnd(decimals, "0");
  const raw = BigInt(`${wholeStr}${paddedFrac}`);
  if (raw <= 0n) {
    throw new Says("Amount must be greater than zero", { kind: "refused" });
  }
  return raw;
}

function extractSignedPayload(signed: unknown): unknown {
  if (typeof signed === "string") return signed;
  if (signed instanceof Uint8Array) return signed;
  if (signed && typeof signed === "object") {
    const obj = signed as Record<string, unknown>;
    if (obj.signedTransaction !== undefined) return obj.signedTransaction;
    if (obj.transaction !== undefined) return obj.transaction;
  }
  return signed;
}

export async function onboardParentTrader(
  provider: SolanaWalletClient,
  orbAddress: Authority,
  opts: OnboardParentTraderOpts,
): Promise<OnboardParentTraderResult> {
  assertExplicitOwnerAuth(opts, "parent trader onboarding");

  const traderAccount = await getPhoenixTraderAddress(orbAddress, 0, 0, PHOENIX_PROGRAM_ID);
  const existing = await rpcGetAccountBytes(provider, traderAccount);
  if (existing && existing.length > 0) {
    return {
      status: "already_registered",
      trader_account: traderAccount,
    };
  }

  const gated = opts.gated !== false;
  if (gated) {
    const apiBase = (opts.apiBase ?? PHOENIX_API_BASE).replace(/\/+$/, "");
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;

    // 1. Obtain Phoenix-built registration transaction/instructions
    const buildRes = await fetchFn(`${apiBase}/v1/exchange/build-register-ixs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trader: orbAddress }),
    });
    if (!buildRes.ok) {
      throw new Says(
        `Phoenix build-register-ixs failed with HTTP ${buildRes.status}`,
        { kind: "venue_down" },
      );
    }
    const buildData = (await buildRes.json()) as Record<string, unknown>;
    const unsignedTx =
      buildData.transaction ?? buildData.serializedTransaction ?? buildData.tx ?? buildData;

    // 2. Orb signs via solana:signTransaction (NEVER signAndSendTransactions before onboarder co-sign)
    const signedList = await provider.signTransactions([unsignedTx]);
    if (!Array.isArray(signedList) || signedList.length === 0 || signedList[0] == null) {
      throw new Says("signTransactions returned no signed registration transaction", {
        kind: "refused",
      });
    }
    const signedTx = extractSignedPayload(signedList[0]);

    // 3. Submit orb-signed transaction to Phoenix onboarder for co-signing and broadcast
    const sendRes = await fetchFn(`${apiBase}/v1/exchange/send-register-ixs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trader: orbAddress, transaction: signedTx }),
    });
    if (!sendRes.ok) {
      throw new Says(
        `Phoenix send-register-ixs failed with HTTP ${sendRes.status}`,
        { kind: "venue_down" },
      );
    }
    const sendData = (await sendRes.json()) as Record<string, unknown>;
    const signature = String(sendData.signature ?? sendData.txSignature ?? sendData.txid ?? "");
    if (!signature) {
      throw new Says("Phoenix send-register-ixs returned no transaction signature", {
        kind: "venue_down",
      });
    }

    return {
      status: "submitted",
      signature,
      trader_account: traderAccount,
      co_signed: true,
    };
  }

  // Ungated / localnet path: build local RegisterTrader(subaccountIndex = 0, maxPositions = 128n)
  const registerIx = buildRegisterTraderIx({
    payer: orbAddress,
    trader: orbAddress,
    traderAccount,
    maxPositions: opts.maxPositions ?? 128n,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  });

  const signature = await buildSignAndSendOnly(
    provider,
    orbAddress,
    [registerIx],
    opts.computeUnitLimit ?? 400_000,
  );

  return {
    status: "submitted",
    signature,
    trader_account: traderAccount,
    co_signed: false,
  };
}

export async function depositParentCollateral(
  provider: SolanaWalletClient,
  catalog: ExchangeCatalog,
  orbAddress: Authority,
  input: DepositParentCollateralInput,
): Promise<DepositParentCollateralResult> {
  assertExplicitOwnerAuth(input, "parent collateral deposit");
  const rawAmount = parsePositiveAmount(input.amount, catalog.quoteDecimals);

  const collateralMint = address(catalog.quoteMint) as MintAddress;
  const [traderAccount, traderTokenAccount, globalVault] = await Promise.all([
    getPhoenixTraderAddress(orbAddress, 0, 0, PHOENIX_PROGRAM_ID),
    getAssociatedTokenAccountAddress(orbAddress, collateralMint),
    getPhoenixGlobalVaultAddress(collateralMint, PHOENIX_PROGRAM_ID),
  ]);

  const ixs: Instruction[] = [];
  const shouldUseEmber =
    input.useEmber === true ||
    (typeof input.inputMint === "string" && input.inputMint !== catalog.quoteMint);

  if (shouldUseEmber) {
    const usdcMint = address(input.inputMint ?? MAINNET_USDC_MINT) as MintAddress;
    const [inputTokenAccount, emberState, emberVault] = await Promise.all([
      getAssociatedTokenAccountAddress(orbAddress, usdcMint),
      getEmberStateAddress(PHOENIX_PROGRAM_ID),
      getEmberVaultAddress(PHOENIX_PROGRAM_ID),
    ]);
    ixs.push(
      buildEmberDepositIx({
        owner: orbAddress,
        inputMint: usdcMint,
        outputMint: collateralMint,
        inputTokenAccount,
        outputTokenAccount: traderTokenAccount,
        emberState,
        emberVault,
        amount: rawAmount,
      }),
    );
  }

  ixs.push(
    buildDepositFundsIx({
      trader: orbAddress,
      mint: collateralMint,
      traderAccount,
      traderTokenAccount,
      globalVault,
      globalTraderIndex: catalog.globalTraderIndex,
      activeTraderBuffer: catalog.activeTraderBuffer,
      amount: rawAmount,
    }),
  );

  const signature = await buildSignAndSendOnly(
    provider,
    orbAddress,
    ixs,
    input.computeUnitLimit ?? 400_000,
  );

  return {
    status: "submitted",
    signature,
    trader_account: traderAccount,
    amount: rawAmount.toString(),
  };
}

export async function withdrawParentCollateral(
  provider: SolanaWalletClient,
  catalog: ExchangeCatalog,
  orbAddress: Authority,
  input: WithdrawParentCollateralInput,
): Promise<WithdrawParentCollateralResult> {
  assertExplicitOwnerAuth(input, "parent collateral withdrawal");
  const rawAmount = parsePositiveAmount(input.amount, catalog.quoteDecimals);

  let withdrawQueue = input.withdrawQueue;
  if (!withdrawQueue) {
    const globalBytes = await rpcGetAccountBytes(provider, catalog.globalConfigAddr);
    if (!globalBytes) {
      throw new Says("Phoenix GlobalConfiguration account not found on RPC", {
        kind: "venue_down",
      });
    }
    const globalCfg = decodeGlobalConfiguration(globalBytes);
    withdrawQueue = globalCfg.withdrawQueueKey;
  }

  const collateralMint = address(catalog.quoteMint) as MintAddress;
  const [traderAccount, destinationTokenAccount, globalVault] = await Promise.all([
    getPhoenixTraderAddress(orbAddress, 0, 0, PHOENIX_PROGRAM_ID),
    getAssociatedTokenAccountAddress(orbAddress, collateralMint),
    getPhoenixGlobalVaultAddress(collateralMint, PHOENIX_PROGRAM_ID),
  ]);

  const ixs: Instruction[] = [
    buildWithdrawFundsIx({
      trader: orbAddress,
      traderAccount,
      mint: collateralMint,
      perpAssetMap: catalog.perpAssetMapAddr,
      destinationTokenAccount,
      globalVault,
      withdrawQueue,
      globalTraderIndex: catalog.globalTraderIndex,
      activeTraderBuffer: catalog.activeTraderBuffer,
      amount: rawAmount,
    }),
  ];

  const shouldUseEmber =
    input.useEmber === true ||
    (typeof input.outputMint === "string" && input.outputMint !== catalog.quoteMint);

  if (shouldUseEmber) {
    const usdcMint = address(input.outputMint ?? MAINNET_USDC_MINT) as MintAddress;
    const [outputTokenAccount, emberState, emberVault] = await Promise.all([
      getAssociatedTokenAccountAddress(orbAddress, usdcMint),
      getEmberStateAddress(PHOENIX_PROGRAM_ID),
      getEmberVaultAddress(PHOENIX_PROGRAM_ID),
    ]);
    ixs.push(
      buildEmberWithdrawIx({
        owner: orbAddress,
        inputMint: collateralMint,
        outputMint: usdcMint,
        inputTokenAccount: destinationTokenAccount,
        outputTokenAccount,
        emberState,
        emberVault,
        amount: rawAmount,
      }),
    );
  }

  const signature = await buildSignAndSendOnly(
    provider,
    orbAddress,
    ixs,
    input.computeUnitLimit ?? 400_000,
  );

  return {
    status: "submitted",
    signature,
    trader_account: traderAccount,
    amount: rawAmount.toString(),
    fee_note: WITHDRAWAL_FEE_NOTE,
  };
}
