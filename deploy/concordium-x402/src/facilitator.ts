import { credentials } from "@grpc/grpc-js";

export const TESTNET_NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
export const MAX_EXPIRY_OFFSET_SECONDS = 600;

export interface PaymentRequirements {
  scheme: "exact";
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: {
    feePayer: string;
    nonce?: string;
    [k: string]: unknown;
  };
}

export interface PaymentRequired {
  x402Version: 2;
  error?: string;
  resource: {
    url: string;
    description?: string;
    mimeType?: string;
  };
  accepts: PaymentRequirements[];
}

export interface SimpleTransferPayload {
  type: "transfer";
  toAddress: string;
  amount: string;
}

export interface SignableV1Transaction {
  version: 1;
  header: {
    sender: string;
    nonce: number | string;
    expiry: number;
    executionEnergyAmount?: number | string;
    numSignatures?: number;
    sponsor: {
      account: string;
      numSignatures?: number;
    };
  };
  payload: SimpleTransferPayload;
  signatures: {
    sender: Record<string, Record<string, string>>;
    sponsor?: Record<string, Record<string, string>>;
  };
}

export interface PaymentPayload {
  x402Version: 2;
  accepted?: PaymentRequirements;
  payload: {
    signedTransaction: SignableV1Transaction;
  };
}

export interface SettleResponse {
  success: boolean;
  errorReason?: string;
  errorMessage?: string;
  payer?: string;
  transaction: string;
  network: string;
  amount?: string;
}

export interface SponsorFacilitator {
  readonly sponsorAddress: string;
  getNextNonce(senderBase58: string): Promise<bigint>;
  verifyAndSettle(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<SettleResponse>;
}

export interface ValidationFailure {
  ok: false;
  errorReason: string;
  errorMessage: string;
}

export interface ValidationSuccess {
  ok: true;
  tx: SignableV1Transaction;
  nonce: bigint;
  amount: bigint;
}

export function isValidConcordiumAddress(address: string): boolean {
  // Base58Check Concordium account addresses are 50 chars from Base58 alphabet.
  return /^[1-9A-HJ-NP-Za-km-z]{50}$/.test(address.trim());
}

function hasSenderSignature(sigs: Record<string, Record<string, string>> | undefined): boolean {
  if (!sigs || typeof sigs !== "object") return false;
  for (const credSigs of Object.values(sigs)) {
    if (!credSigs || typeof credSigs !== "object") continue;
    for (const hex of Object.values(credSigs)) {
      if (typeof hex === "string" && /^[0-9a-fA-F]{128}$/.test(hex)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Pure Protocol-10 x402 v2 sponsored transfer validation (unit-testable without gRPC).
 */
export function validateSponsoredTransfer(
  paymentPayload: PaymentPayload,
  requirements: PaymentRequirements,
  sponsorAddress: string,
  nowSec = Math.floor(Date.now() / 1000),
): ValidationSuccess | ValidationFailure {
  if (paymentPayload.x402Version !== 2) {
    return {
      ok: false,
      errorReason: "unsupported_x402_version",
      errorMessage: "Only x402Version 2 is supported",
    };
  }

  const tx = paymentPayload.payload?.signedTransaction;
  if (!tx || tx.version !== 1 || !tx.header || !tx.payload) {
    return {
      ok: false,
      errorReason: "invalid_transaction_format",
      errorMessage: "Missing or malformed V1 sponsored transaction",
    };
  }

  if (!isValidConcordiumAddress(tx.header.sender)) {
    return {
      ok: false,
      errorReason: "invalid_sender",
      errorMessage: "Invalid Concordium sender address",
    };
  }

  if (tx.header.sponsor?.account !== sponsorAddress) {
    return {
      ok: false,
      errorReason: "sponsor_mismatch",
      errorMessage: `Expected sponsor ${sponsorAddress}`,
    };
  }

  if (tx.payload.type !== "transfer") {
    return {
      ok: false,
      errorReason: "unsupported_payload_type",
      errorMessage: "Only native CCD simple transfer is supported",
    };
  }

  if (tx.payload.toAddress !== requirements.payTo) {
    return {
      ok: false,
      errorReason: "recipient_mismatch",
      errorMessage: `Expected recipient ${requirements.payTo}`,
    };
  }

  if (tx.payload.amount !== requirements.amount || !/^\d+$/.test(tx.payload.amount)) {
    return {
      ok: false,
      errorReason: "amount_mismatch",
      errorMessage: `Expected exact amount ${requirements.amount}`,
    };
  }

  if (
    typeof tx.header.expiry !== "number" ||
    !Number.isFinite(tx.header.expiry) ||
    tx.header.expiry <= nowSec ||
    tx.header.expiry > nowSec + MAX_EXPIRY_OFFSET_SECONDS
  ) {
    return {
      ok: false,
      errorReason: "invalid_expiry",
      errorMessage: "Transaction expiry must be in the future and within 600 seconds",
    };
  }

  if (!hasSenderSignature(tx.signatures?.sender)) {
    return {
      ok: false,
      errorReason: "missing_sender_signature",
      errorMessage: "Missing valid 64-byte Ed25519 sender signature",
    };
  }

  let nonce: bigint;
  try {
    nonce = BigInt(tx.header.nonce);
    if (nonce < 1n) throw new Error("nonce must be >= 1");
  } catch {
    return {
      ok: false,
      errorReason: "invalid_nonce",
      errorMessage: "Invalid transaction nonce",
    };
  }

  return {
    ok: true,
    tx,
    nonce,
    amount: BigInt(tx.payload.amount),
  };
}

export interface ConcordiumGrpcFacilitatorOptions {
  grpcHost?: string;
  grpcPort?: number;
  sponsorAddress: string;
  sponsorPrivateKeyHex: string;
  network?: string;
}

/**
 * Real Concordium Testnet gRPC Protocol-10 Sponsor Facilitator.
 *
 * Uses lazy dynamic import of `@concordium/web-sdk` so pure unit tests run
 * directly under Bun without hitting `@concordium/web-sdk@12.1.0`'s ESM
 * type-only re-export bug; production runs the `bun build` bundle (`dist/server.js`).
 */
export class ConcordiumGrpcFacilitator implements SponsorFacilitator {
  readonly sponsorAddress: string;
  private readonly grpcHost: string;
  private readonly grpcPort: number;
  private readonly sponsorPrivateKeyHex: string;
  private readonly network: string;
  private sdkPromise?: ReturnType<ConcordiumGrpcFacilitator["initSdk"]>;

  constructor(opts: ConcordiumGrpcFacilitatorOptions) {
    this.grpcHost = opts.grpcHost ?? "grpc.testnet.concordium.com";
    this.grpcPort = opts.grpcPort ?? 20000;
    this.sponsorAddress = opts.sponsorAddress;
    this.sponsorPrivateKeyHex = opts.sponsorPrivateKeyHex;
    this.network = opts.network ?? TESTNET_NETWORK;
  }

  private async initSdk() {
    const [nodejs, sdk, txMod] = await Promise.all([
      import("@concordium/web-sdk/nodejs"),
      import("@concordium/web-sdk"),
      import("@concordium/web-sdk/transactions"),
    ]);
    const client = new nodejs.ConcordiumGRPCNodeClient(
      this.grpcHost,
      this.grpcPort,
      credentials.createSsl(),
    );
    return { client, sdk, Transaction: txMod.Transaction };
  }

  private loadSdk() {
    if (!this.sdkPromise) {
      this.sdkPromise = this.initSdk();
    }
    return this.sdkPromise;
  }

  async getNextNonce(senderBase58: string): Promise<bigint> {
    const { client, sdk } = await this.loadSdk();
    const res = await client.getNextAccountNonce(sdk.AccountAddress.fromBase58(senderBase58));
    return res.nonce.value;
  }

  async verifyAndSettle(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<SettleResponse> {
    const check = validateSponsoredTransfer(paymentPayload, requirements, this.sponsorAddress);
    if (!check.ok) {
      return {
        success: false,
        errorReason: check.errorReason,
        errorMessage: check.errorMessage,
        transaction: "",
        network: this.network,
      };
    }

    const { tx, nonce, amount } = check;
    const { client, sdk, Transaction } = await this.loadSdk();

    const senderAddr = sdk.AccountAddress.fromBase58(tx.header.sender);
    const recipientAddr = sdk.AccountAddress.fromBase58(tx.payload.toAddress);
    const sponsorAddr = sdk.AccountAddress.fromBase58(this.sponsorAddress);

    const [nonceInfo, accountInfo] = await Promise.all([
      client.getNextAccountNonce(senderAddr),
      client.getAccountInfo(senderAddr),
    ]);

    if (nonceInfo.nonce.value !== nonce) {
      return {
        success: false,
        errorReason: "preflight_nonce_mismatch",
        errorMessage: `Expected nonce ${nonceInfo.nonce.value.toString()}, got ${nonce.toString()}`,
        payer: tx.header.sender,
        transaction: "",
        network: this.network,
      };
    }

    if (accountInfo.accountAmount.microCcdAmount < amount) {
      return {
        success: false,
        errorReason: "preflight_insufficient_funds",
        errorMessage: "Sender account balance is below payment amount",
        payer: tx.header.sender,
        transaction: "",
        network: this.network,
      };
    }

    const unsigned = Transaction.transfer({
      toAddress: recipientAddr,
      amount: sdk.CcdAmount.fromMicroCcd(amount),
    })
      .addMetadata({
        sender: senderAddr,
        nonce: sdk.SequenceNumber.create(nonce),
        expiry: sdk.TransactionExpiry.fromEpochSeconds(tx.header.expiry),
      })
      .addSponsor(sponsorAddr)
      .build();

    const verified = await Transaction.verifySignature(
      unsigned,
      tx.signatures.sender,
      accountInfo,
    );
    if (!verified) {
      return {
        success: false,
        errorReason: "invalid_sender_signature",
        errorMessage: "Ed25519 sender signature failed on-chain account verification",
        payer: tx.header.sender,
        transaction: "",
        network: this.network,
      };
    }

    const signedBySender = {
      ...unsigned,
      signatures: {
        sender: tx.signatures.sender,
        sponsor: {},
      },
    };

    const sponsorSigner = sdk.buildBasicAccountSigner(this.sponsorPrivateKeyHex);
    const sponsored = await Transaction.sponsor(signedBySender, sponsorSigner);
    const finalized = Transaction.finalize(sponsored);
    const txHash = await client.sendTransaction(finalized);
    await client.waitForTransactionFinalization(txHash);

    return {
      success: true,
      payer: tx.header.sender,
      transaction: sdk.TransactionHash.toHexString(txHash),
      network: this.network,
      amount: requirements.amount,
    };
  }
}
