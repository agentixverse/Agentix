import {
  address,
  appendTransactionMessageInstructions,
  assertIsAddress,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import type { AccountRef, Caip2, SendStatus } from "../../provider";
import {
  WalletSignRefused,
  type ChainAsset,
  type ChainNode,
  type ChainStatusResult,
  type ChainType,
  type CheckResult,
  type FeeEstimate,
  type NetworkCheckInput,
  type NetworkCheckResult,
  type SimulationResult,
} from "../types";

export const SOLANA_NATIVE_MINT = "So11111111111111111111111111111111111111112";
export const SOLANA_SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SOLANA_ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SOLANA_COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

/** Maximum rent lamports allowed per newly created SPL Associated Token Account. */
export const SOLANA_ATA_RENT_ALLOWANCE = 2_500_000n;

/** Read-only Solana JSON-RPC methods permitted on an approved network outside an invocation. */
export const SOLANA_READ_METHODS = new Set<string>([
  "getAccountInfo",
  "getBalance",
  "getBlock",
  "getBlockHeight",
  "getEpochInfo",
  "getFeeForMessage",
  "getGenesisHash",
  "getHealth",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getTokenSupply",
  "getTransaction",
  "isBlockhashValid",
]);

/** Explicitly unsupported signing methods that return Wallet Standard / EIP-1193 error 4200. */
export const SOLANA_REFUSED_METHODS = new Set<string>([
  "solana:signMessage",
  "solana:signIn",
  "sendTransaction",
]);

const SOLANA_NETWORK_RE = /^solana:[1-9A-HJ-NP-Za-km-z]{16,44}$/;
const addrEncoder = getAddressEncoder();
const addrDecoder = getAddressDecoder();
const base58Decoder = getBase58Decoder();
const txDecoder = getTransactionDecoder();
const compiledMsgDecoder = getCompiledTransactionMessageDecoder();
const SOLANA_TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function toKitInstruction(ix: SolanaInstruction): Instruction {
  return {
    programAddress: address(ix.programAddress),
    accounts: ix.accounts.map((a) => ({
      address: address(a.address),
      role: a.role,
    })),
    data: ix.data,
  };
}

function compileSolanaTx(
  payer: string,
  instructions: readonly SolanaInstruction[],
  recentBlockhash: string,
  lastValidBlockHeight: number,
) {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(payer), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(recentBlockhash),
          lastValidBlockHeight: BigInt(lastValidBlockHeight),
        },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions.map(toKitInstruction), m),
  );
  return compileTransaction(msg);
}

export interface SolanaAccountMeta {
  address: string;
  role: 0 | 1 | 2 | 3;
}

export interface SolanaInstruction {
  programAddress: string;
  accounts: readonly SolanaAccountMeta[];
  data: Uint8Array;
  /** Optional flag indicating an Address Lookup Table was referenced (refused). */
  usesAddressLookupTable?: boolean;
}

export interface SolanaSimulationResult extends SimulationResult {
  /** Lamports spent on rent for newly created token accounts. */
  rentLamports?: bigint;
  /** Compute units consumed when reported by simulateTransaction. */
  unitsConsumed?: bigint;
  /** Simulation logs when reported by simulateTransaction. */
  logs?: string[];
}

export interface UnsignedSolanaTx {
  account: AccountRef;
  network: Caip2;
  instructions: SolanaInstruction[];
  recentBlockhash: string;
  lastValidBlockHeight: number;
  computeUnitLimit: number;
  computeUnitPrice: bigint;
  /** Compiled Solana v0 message bytes ready for ed25519 signing. */
  messageBytes: Uint8Array;
}

export interface InspectedSolanaWireTx {
  wireBytes: Uint8Array;
  messageBytes: Uint8Array;
  version: "legacy" | number;
  numRequiredSignatures: number;
  requiredSigners: string[];
  signerIndex: number;
  programAddresses: string[];
  recentBlockhash: string;
}

export interface SolanaSignAndSendOptions {
  skipPreflight?: boolean;
  preflightCommitment?: string;
  maxRetries?: number;
}

export interface SolanaWalletStandardAccount {
  address: string;
  publicKey: number[];
  chains: Caip2[];
  features: string[];
}

export interface SolanaProviderDeps {
  isTrustedRelease: (scope: { orb_id: number; release_hash: string; thread: string }) => boolean;
  getAccount: (orbId: number) => { address: string } | null;
  signAndSend: (
    ctx: { orbId: number; releaseHash: string; network: Caip2; from: string },
    txBase64: string,
    invocationId: string | null,
    options?: SolanaSignAndSendOptions,
  ) => Promise<{ signature: string }>;
  signTransaction?: (
    ctx: { orbId: number; releaseHash: string; network: Caip2; from: string },
    txBase64: string,
    invocationId: string | null,
  ) => Promise<{ signedTransaction: string; signature: string }>;
  rpcCall?: (network: Caip2, method: string, params: unknown[]) => Promise<unknown>;
}

export interface SolanaWalletProvider {
  handle(
    scope: { orb_id: number; release_hash: string; thread: string },
    body: { method: string; params?: unknown },
    invocationId: string | null,
  ): Promise<{ result: unknown } | { error: { code: number; message: string } }>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function solanaJsonRpc(
  node: ChainNode,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const fetchImpl = node.fetch ?? globalThis.fetch;
  const res = await fetchImpl(node.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`Solana RPC ${method} HTTP ${res.status}`);
  }
  const parsed: unknown = await res.json();
  if (!isRecord(parsed)) {
    throw new Error(`Solana RPC ${method} invalid JSON response`);
  }
  if (isRecord(parsed.error)) {
    throw new Error(`Solana RPC ${method} error: ${String(parsed.error.message ?? "unknown")}`);
  }
  return parsed.result;
}

export function parseSolanaAddress(raw: string): string {
  const trimmed = raw.trim();
  assertIsAddress(trimmed);
  // Base58 is case-sensitive: never re-case.
  return trimmed;
}

export function formatSolanaAddress(addr: string): string {
  return parseSolanaAddress(addr);
}

export function encodeSolanaAddressBytes(addr: string): Uint8Array {
  return new Uint8Array(addrEncoder.encode(address(parseSolanaAddress(addr))));
}

export function encodeSolanaBase58(bytes: Uint8Array): string {
  return base58Decoder.decode(bytes);
}

export function solanaAssetOf(name: string): ChainAsset | null {
  const trimmed = name.trim();
  const nativeMatch = /^native:(solana:[1-9A-HJ-NP-Za-km-z]{16,44})$/.exec(trimmed);
  if (nativeMatch && nativeMatch[1]) {
    const net: Caip2 = `solana:${nativeMatch[1].slice("solana:".length)}`;
    return { network: net, kind: "native" };
  }
  const splMatch = /^spl:(solana:[1-9A-HJ-NP-Za-km-z]{16,44}):([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(trimmed);
  if (splMatch && splMatch[1] && splMatch[2]) {
    const net: Caip2 = `solana:${splMatch[1].slice("solana:".length)}`;
    const mint = parseSolanaAddress(splMatch[2]);
    return { network: net, kind: "token", address: mint };
  }
  return null;
}

export function solanaAssetName(asset: ChainAsset): string {
  if (!SOLANA_NETWORK_RE.test(asset.network)) {
    throw new Error(`Invalid Solana network: "${asset.network}"`);
  }
  if (asset.kind === "native") {
    return `native:${asset.network}`;
  }
  const mint = parseSolanaAddress(asset.address);
  return `spl:${asset.network}:${mint}`;
}

/**
 * Decodes a base64-encoded Solana wire transaction (legacy or v0), refuses Address Lookup Tables
 * (ALTs), resolves every instruction's program address from static account keys, verifies every
 * program target against `allowedContracts`, and verifies `expectedSigner` is a required signer.
 */
export function inspectSolanaWireTransaction(input: {
  txBase64: string;
  expectedSigner: string;
  allowedContracts: readonly string[];
}): InspectedSolanaWireTx {
  const trimmed = input.txBase64.trim();
  if (!trimmed) {
    throw new WalletSignRefused("invalid_transaction", "Solana transaction payload is empty");
  }
  const wireBytes = new Uint8Array(Buffer.from(trimmed, "base64"));
  if (wireBytes.length === 0) {
    throw new WalletSignRefused("invalid_transaction", "Solana transaction base64 decoded to empty bytes");
  }

  let decodedTx: ReturnType<typeof txDecoder.decode>;
  let compiled: ReturnType<typeof compiledMsgDecoder.decode>;
  try {
    decodedTx = txDecoder.decode(wireBytes);
    compiled = compiledMsgDecoder.decode(decodedTx.messageBytes);
  } catch (err) {
    throw new WalletSignRefused(
      "invalid_transaction",
      `Failed to decode Solana wire transaction: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (compiled.version !== "legacy" && compiled.version !== 0) {
    throw new WalletSignRefused(
      "invalid_transaction",
      `Unsupported Solana transaction message version: ${String(compiled.version)}`,
    );
  }

  if (
    "addressTableLookups" in compiled &&
    Array.isArray(compiled.addressTableLookups) &&
    compiled.addressTableLookups.length > 0
  ) {
    throw new WalletSignRefused(
      "alt_not_supported",
      "Address Lookup Tables (ALTs) are not supported; all accounts must be static keys",
    );
  }

  const staticAccounts = compiled.staticAccounts.map((a) => String(a));
  const numRequiredSignatures = compiled.header.numSignerAccounts;
  if (numRequiredSignatures < 1 || numRequiredSignatures > staticAccounts.length) {
    throw new WalletSignRefused(
      "invalid_transaction",
      `Invalid numSignerAccounts (${numRequiredSignatures}) for ${staticAccounts.length} static accounts`,
    );
  }

  const requiredSigners = staticAccounts.slice(0, numRequiredSignatures);
  const expected = parseSolanaAddress(input.expectedSigner);
  const signerIndex = requiredSigners.indexOf(expected);
  if (signerIndex === -1) {
    throw new WalletSignRefused(
      "signer_mismatch",
      `Orb address ${expected} is not a required signer on this transaction`,
    );
  }

  if (!compiled.instructions || compiled.instructions.length === 0) {
    throw new WalletSignRefused("empty_calls", "Solana transaction contains no instructions");
  }

  const allowed = new Set(input.allowedContracts.map((c) => parseSolanaAddress(c)));
  const programAddresses: string[] = [];
  for (const ix of compiled.instructions) {
    const program = staticAccounts[ix.programAddressIndex];
    if (!program) {
      throw new WalletSignRefused(
        "invalid_transaction",
        `Instruction references out-of-bounds program index ${ix.programAddressIndex}`,
      );
    }
    if (!allowed.has(program)) {
      throw new WalletSignRefused(
        "contract_not_allowed",
        `program ${program} is outside sign.contracts`,
      );
    }
    programAddresses.push(program);
  }

  return {
    wireBytes,
    messageBytes: new Uint8Array(decodedTx.messageBytes),
    version: compiled.version,
    numRequiredSignatures,
    requiredSigners,
    signerIndex,
    programAddresses,
    recentBlockhash: String(compiled.lifetimeToken),
  };
}

/**
 * Simulates the exact serialized Solana wire transaction on the configured node before signing.
 * Uses `sigVerify: false` and `replaceRecentBlockhash: false` so the exact blockhash and message
 * bytes are validated against current chain state.
 */
export async function simulateSolanaWireTransaction(input: {
  node: ChainNode;
  txBase64: string;
}): Promise<{ ok: true; unitsConsumed?: bigint; logs?: string[] }> {
  const res = await solanaJsonRpc(input.node, "simulateTransaction", [
    input.txBase64,
    {
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: false,
      commitment: "confirmed",
    },
  ]);
  if (!isRecord(res) || !isRecord(res.value)) {
    throw new WalletSignRefused(
      "simulation_failed",
      "invalid simulateTransaction response from Solana node",
    );
  }
  const logs = Array.isArray(res.value.logs)
    ? res.value.logs.filter((l): l is string => typeof l === "string")
    : undefined;
  if (res.value.err) {
    const tailLogs = logs && logs.length > 0 ? ` | logs: ${logs.slice(-4).join(" ; ")}` : "";
    throw new WalletSignRefused(
      "simulation_failed",
      `simulation failed: ${JSON.stringify(res.value.err)}${tailLogs}`,
    );
  }
  const unitsConsumed =
    typeof res.value.unitsConsumed === "number" || typeof res.value.unitsConsumed === "bigint"
      ? BigInt(res.value.unitsConsumed)
      : undefined;
  return {
    ok: true,
    ...(unitsConsumed !== undefined ? { unitsConsumed } : {}),
    ...(logs ? { logs } : {}),
  };
}

export function createSolanaProvider(input: {
  network: Caip2;
  deps: SolanaProviderDeps;
}): SolanaWalletProvider {
  const { network, deps } = input;
  return {
    async handle(scope, body, invocationId) {
      if (!deps.isTrustedRelease(scope)) {
        return { error: { code: 4100, message: "Release is not trusted for this orb's wallet" } };
      }
      const account = deps.getAccount(scope.orb_id);
      if (!account) {
        return { error: { code: 4100, message: `No wallet account configured for orb ${scope.orb_id}` } };
      }

      // Standard Wallet Standard account discovery (allowed outside an invocation on an approved network).
      if (body.method === "standard:connect" || body.method === "solana:getAccounts") {
        const features = ["solana:signAndSendTransaction"];
        if (deps.signTransaction) features.push("solana:signTransaction");
        const wsAccount: SolanaWalletStandardAccount = {
          address: account.address,
          publicKey: Array.from(encodeSolanaAddressBytes(account.address)),
          chains: [network],
          features,
        };
        return { result: { accounts: [wsAccount] } };
      }

      if (SOLANA_REFUSED_METHODS.has(body.method)) {
        return { error: { code: 4200, message: `Method ${body.method} is not supported` } };
      }

      if (SOLANA_READ_METHODS.has(body.method)) {
        if (!deps.rpcCall) {
          return { error: { code: 4200, message: `Read RPC method ${body.method} is not configured` } };
        }
        const params = Array.isArray(body.params)
          ? body.params
          : body.params !== undefined
            ? [body.params]
            : [];
        try {
          const result = await deps.rpcCall(network, body.method, params);
          return { result };
        } catch (err) {
          return { error: { code: -32603, message: err instanceof Error ? err.message : String(err) } };
        }
      }

      if (body.method === "solana:signAndSendTransaction") {
        if (!invocationId) {
          return { error: { code: 4100, message: "Signing is only allowed inside an active door call" } };
        }
        const params = Array.isArray(body.params) ? body.params : body.params !== undefined ? [body.params] : [];
        const first = isRecord(params[0]) ? params[0] : null;
        const txBase64 = typeof first?.transaction === "string" ? first.transaction : "";
        if (!txBase64) {
          return { error: { code: -32602, message: "solana:signAndSendTransaction requires base64 transaction" } };
        }
        const rawOpts = isRecord(first?.options) ? first.options : undefined;
        const options: SolanaSignAndSendOptions | undefined = rawOpts
          ? {
              ...(typeof rawOpts.skipPreflight === "boolean" ? { skipPreflight: rawOpts.skipPreflight } : {}),
              ...(typeof rawOpts.preflightCommitment === "string"
                ? { preflightCommitment: rawOpts.preflightCommitment }
                : {}),
              ...(typeof rawOpts.maxRetries === "number" ? { maxRetries: rawOpts.maxRetries } : {}),
            }
          : undefined;
        try {
          const res = await deps.signAndSend(
            { orbId: scope.orb_id, releaseHash: scope.release_hash, network, from: account.address },
            txBase64,
            invocationId,
            options,
          );
          return { result: res };
        } catch (err) {
          const isRefused =
            err instanceof WalletSignRefused ||
            (err instanceof Error && err.name === "WalletSignRefused");
          return {
            error: {
              code: isRefused ? 4100 : -32603,
              message: err instanceof Error ? err.message : String(err),
            },
          };
        }
      }

      if (body.method === "solana:signTransaction") {
        if (!deps.signTransaction) {
          return { error: { code: 4200, message: "Method solana:signTransaction is not supported" } };
        }
        if (!invocationId) {
          return { error: { code: 4100, message: "Signing is only allowed inside an active door call" } };
        }
        const params = Array.isArray(body.params) ? body.params : body.params !== undefined ? [body.params] : [];
        const first = isRecord(params[0]) ? params[0] : null;
        const txBase64 = typeof first?.transaction === "string" ? first.transaction : "";
        if (!txBase64) {
          return { error: { code: -32602, message: "solana:signTransaction requires base64 transaction" } };
        }
        try {
          const res = await deps.signTransaction(
            { orbId: scope.orb_id, releaseHash: scope.release_hash, network, from: account.address },
            txBase64,
            invocationId,
          );
          return { result: res };
        } catch (err) {
          const isRefused =
            err instanceof WalletSignRefused ||
            (err instanceof Error && err.name === "WalletSignRefused");
          return {
            error: {
              code: isRefused ? 4100 : -32603,
              message: err instanceof Error ? err.message : String(err),
            },
          };
        }
      }

      return { error: { code: 4200, message: `Unsupported method: ${body.method}` } };
    },
  };
}

export const solana: ChainType<
  SolanaInstruction[],
  SolanaSimulationResult,
  { hasAlt: boolean },
  UnsignedSolanaTx,
  SolanaProviderDeps,
  SolanaWalletProvider
> = {
  namespace: "solana",
  parseAddress: parseSolanaAddress,
  formatAddress: formatSolanaAddress,
  assetOf: solanaAssetOf,
  assetName: solanaAssetName,

  check({ payload, allowedContracts }): CheckResult<SolanaInstruction[], { hasAlt: boolean }> {
    const allowed = new Set(allowedContracts.map((c) => parseSolanaAddress(c)));
    for (const ix of payload) {
      if (ix.usesAddressLookupTable) {
        throw new WalletSignRefused(
          "alt_not_supported",
          "Address Lookup Tables (ALTs) are not supported",
        );
      }
      if (!allowed.has(ix.programAddress)) {
        throw new WalletSignRefused(
          "contract_not_allowed",
          `program ${ix.programAddress} is outside sign.contracts`,
        );
      }
    }
    return { payload, meta: { hasAlt: false } };
  },

  /**
   * Decision 84: Solana no longer injects Lighthouse on-chain balance assertions.
   * Trusted hash-pinned threads encode venue parameters directly; the wallet enforces
   * authorization, kill state, sign.contracts allowlist, and simulation.
   */
  guard({ payload }): SolanaInstruction[] {
    return payload;
  },

  /** Decision 84: verify confirms simulation succeeded without swap-only outflow/inflow locking. */
  verify({ sim }): void {
    if (!sim.ok) {
      throw new WalletSignRefused(
        "simulation_failed",
        `simulation failed: ${sim.revertReason ?? "unknown"}`,
      );
    }
  },

  buildTransfer({ asset, to, amount }): SolanaInstruction[] {
    const dest = parseSolanaAddress(to);
    if (asset.kind === "native") {
      const data = new Uint8Array(12);
      const view = new DataView(data.buffer);
      view.setUint32(0, 2, true); // SystemInstruction::Transfer
      view.setBigUint64(4, amount, true);
      return [
        {
          programAddress: SOLANA_SYSTEM_PROGRAM,
          accounts: [
            { address: dest, role: 1 },
          ],
          data,
        },
      ];
    }
    const mint = parseSolanaAddress(asset.address);
    const data = new Uint8Array(9);
    data[0] = 3; // SPL Token Transfer
    new DataView(data.buffer).setBigUint64(1, amount, true);
    // Include CreateAssociatedTokenAccountIdempotent (ix=1) + SPL Transfer
    return [
      {
        programAddress: SOLANA_ATA_PROGRAM,
        accounts: [
          { address: dest, role: 0 },
          { address: mint, role: 0 },
          { address: SOLANA_SYSTEM_PROGRAM, role: 0 },
          { address: SOLANA_TOKEN_PROGRAM, role: 0 },
        ],
        data: new Uint8Array([1]),
      },
      {
        programAddress: SOLANA_TOKEN_PROGRAM,
        accounts: [
          { address: dest, role: 1 },
        ],
        data,
      },
    ];
  },

  async build({ node, account, network, payload, nonce, fees }): Promise<UnsignedSolanaTx> {
    let recentBlockhash = "11111111111111111111111111111111";
    let lastValidBlockHeight = nonce ?? 0;
    if (node) {
      const res = await solanaJsonRpc(node, "getLatestBlockhash", [{ commitment: "confirmed" }]);
      if (isRecord(res) && isRecord(res.value)) {
        if (typeof res.value.blockhash === "string") recentBlockhash = res.value.blockhash;
        if (typeof res.value.lastValidBlockHeight === "number") {
          lastValidBlockHeight = res.value.lastValidBlockHeight;
        }
      }
    }
    const compiled = compileSolanaTx(
      account.address,
      payload,
      recentBlockhash,
      lastValidBlockHeight,
    );
    return {
      account,
      network,
      instructions: payload,
      recentBlockhash,
      lastValidBlockHeight,
      computeUnitLimit: Number(fees?.gasLimit ?? 200_000n),
      computeUnitPrice: fees?.maxPriorityFeePerGas ?? 1_000n,
      messageBytes: new Uint8Array(compiled.messageBytes),
    };
  },

  async simulate({ node, account, payload }): Promise<SolanaSimulationResult> {
    let preSol = 0n;
    const preTokenAmounts = new Map<string, bigint>();
    const preExisting = new Set<string>([account.address]);
    try {
      const balRes = await solanaJsonRpc(node, "getBalance", [
        account.address,
        { commitment: "confirmed" },
      ]);
      if (isRecord(balRes) && typeof balRes.value === "number") {
        preSol = BigInt(balRes.value);
      }
      const tokRes = await solanaJsonRpc(node, "getTokenAccountsByOwner", [
        account.address,
        { programId: SOLANA_TOKEN_PROGRAM },
        { encoding: "jsonParsed", commitment: "confirmed" },
      ]);
      if (isRecord(tokRes) && Array.isArray(tokRes.value)) {
        for (const item of tokRes.value) {
          if (!isRecord(item) || typeof item.pubkey !== "string") continue;
          preExisting.add(item.pubkey);
          const amtStr =
            isRecord(item.account) &&
            isRecord(item.account.data) &&
            isRecord(item.account.data.parsed) &&
            isRecord(item.account.data.parsed.info) &&
            isRecord(item.account.data.parsed.info.tokenAmount) &&
            typeof item.account.data.parsed.info.tokenAmount.amount === "string"
              ? item.account.data.parsed.info.tokenAmount.amount
              : "0";
          preTokenAmounts.set(item.pubkey, BigInt(amtStr));
        }
      }
    } catch {
      // Stub nodes in unit tests may only implement simulateTransaction.
    }

    const watchSet = new Set<string>([account.address]);
    for (const ix of payload) {
      for (const acc of ix.accounts) {
        if (acc.role === 1 || acc.role === 3) {
          watchSet.add(acc.address);
        }
      }
    }
    const watchAddresses = [...watchSet];

    const compiled = compileSolanaTx(
      account.address,
      payload,
      "11111111111111111111111111111111",
      0,
    );
    const wireBase64 = getBase64EncodedWireTransaction(compiled);

    const res = await solanaJsonRpc(node, "simulateTransaction", [
      wireBase64,
      {
        encoding: "base64",
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: "confirmed",
        accounts: { encoding: "base64", addresses: watchAddresses },
      },
    ]);
    if (!isRecord(res) || !isRecord(res.value)) {
      return { ok: false, revertReason: "invalid simulateTransaction response", outflows: {}, inflows: {} };
    }
    if (res.value.err) {
      return { ok: false, revertReason: JSON.stringify(res.value.err), outflows: {}, inflows: {} };
    }

    const outflows: Record<string, bigint> = {};
    const inflows: Record<string, bigint> = {};
    let rentLamports = 0n;

    const postAccounts = Array.isArray(res.value.accounts) ? res.value.accounts : [];
    const netByMint = new Map<string, bigint>();

    const payerPost = postAccounts[0];
    if (isRecord(payerPost) && typeof payerPost.lamports === "number" && preSol > 0n) {
      const deltaSol = BigInt(payerPost.lamports) - preSol;
      if (deltaSol !== 0n) {
        netByMint.set(SOLANA_NATIVE_MINT, deltaSol);
      }
    }

    for (let i = 1; i < watchAddresses.length; i++) {
      const addr = watchAddresses[i]!;
      const post = postAccounts[i];
      if (!isRecord(post)) continue;
      const ownerProg = typeof post.owner === "string" ? post.owner : "";
      if (ownerProg !== SOLANA_TOKEN_PROGRAM && ownerProg !== SOLANA_TOKEN_2022_PROGRAM) continue;
      const dataTuple = Array.isArray(post.data) ? post.data : [];
      const b64 = typeof dataTuple[0] === "string" ? dataTuple[0] : "";
      if (!b64) continue;
      const raw = Buffer.from(b64, "base64");
      if (raw.length < 72) continue;
      const mint = String(addrDecoder.decode(raw.subarray(0, 32)));
      const tokenOwner = String(addrDecoder.decode(raw.subarray(32, 64)));
      if (tokenOwner !== account.address) continue;
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const postAmount = view.getBigUint64(64, true);
      const preAmount = preTokenAmounts.get(addr) ?? 0n;
      const delta = postAmount - preAmount;
      if (delta !== 0n) {
        netByMint.set(mint, (netByMint.get(mint) ?? 0n) + delta);
      }
      if (!preExisting.has(addr) && typeof post.lamports === "number") {
        rentLamports += BigInt(post.lamports);
      }
    }

    for (const [mint, net] of netByMint.entries()) {
      if (net < 0n) outflows[mint] = -net;
      else if (net > 0n) inflows[mint] = net;
    }

    return { ok: true, outflows, inflows, rentLamports };
  },

  async submit({ node, signedBytes }): Promise<string> {
    const wireBase64 = signedBytes.startsWith("0x")
      ? Buffer.from(signedBytes.slice(2), "hex").toString("base64")
      : signedBytes;
    const res = await solanaJsonRpc(node, "sendTransaction", [
      wireBase64,
      { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" },
    ]);
    if (typeof res !== "string") {
      throw new Error(`sendTransaction returned non-string: ${String(res)}`);
    }
    return res;
  },

  async status({ node, handle }): Promise<ChainStatusResult> {
    const sig = handle.startsWith("0x")
      ? base58Decoder.decode(Buffer.from(handle.slice(2), "hex"))
      : handle;
    const res = await solanaJsonRpc(node, "getSignatureStatuses", [[sig], { searchTransactionHistory: true }]);
    if (!isRecord(res) || !Array.isArray(res.value) || !res.value[0]) {
      return { status: { id: sig, state: "unknown" }, receipt: null };
    }
    const st = res.value[0];
    if (!isRecord(st)) {
      return { status: { id: sig, state: "unknown" }, receipt: null };
    }
    if (st.err) {
      return {
        status: { id: sig, state: "reverted", detail: JSON.stringify(st.err) },
        receipt: null,
      };
    }
    const conf = st.confirmationStatus;
    const state: SendStatus["state"] =
      conf === "confirmed" || conf === "finalized" ? "confirmed" : "pending";
    return { status: { id: sig, state }, receipt: null };
  },

  async resend({ node, handle, signedBytes }): Promise<ChainStatusResult> {
    const current = await this.status({ node, handle });
    if (current.status.state !== "unknown") return current;
    if (!signedBytes) return current;
    try {
      await this.submit({ node, signedBytes });
      return { status: { id: current.status.id, state: "pending" }, receipt: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      if (lower.includes("already processed")) {
        return { status: { id: current.status.id, state: "pending", detail: msg }, receipt: null };
      }
      if (
        lower.includes("blockhash not found") ||
        lower.includes("expired") ||
        lower.includes("solana rpc sendtransaction error:")
      ) {
        return { status: { id: current.status.id, state: "failed", detail: msg }, receipt: null };
      }
      return { status: { id: current.status.id, state: "pending", detail: msg }, receipt: null };
    }
  },

  async balanceOf({ node, asset, owner }): Promise<bigint> {
    const pubkey = parseSolanaAddress(owner);
    if (asset.kind === "native") {
      const res = await solanaJsonRpc(node, "getBalance", [pubkey, { commitment: "confirmed" }]);
      if (isRecord(res) && (typeof res.value === "number" || typeof res.value === "bigint")) {
        return BigInt(res.value);
      }
      return 0n;
    }
    const mint = parseSolanaAddress(asset.address);
    const res = await solanaJsonRpc(node, "getTokenAccountsByOwner", [
      pubkey,
      { mint },
      { encoding: "jsonParsed" },
    ]);
    if (!isRecord(res) || !Array.isArray(res.value)) return 0n;
    let total = 0n;
    for (const item of res.value) {
      if (
        isRecord(item) &&
        isRecord(item.account) &&
        isRecord(item.account.data) &&
        isRecord(item.account.data.parsed) &&
        isRecord(item.account.data.parsed.info) &&
        isRecord(item.account.data.parsed.info.tokenAmount) &&
        typeof item.account.data.parsed.info.tokenAmount.amount === "string"
      ) {
        total += BigInt(item.account.data.parsed.info.tokenAmount.amount);
      }
    }
    return total;
  },

  async decimalsOf({ node, asset, explicitDecimals }): Promise<number> {
    if (explicitDecimals !== undefined) return explicitDecimals;
    if (asset.kind === "native") return 9;
    const mint = parseSolanaAddress(asset.address);
    const res = await solanaJsonRpc(node, "getTokenSupply", [mint]);
    if (isRecord(res) && isRecord(res.value) && typeof res.value.decimals === "number") {
      return res.value.decimals;
    }
    throw new Error(`Could not read decimals for SPL mint ${mint}`);
  },

  async nextNonce({ node }): Promise<number> {
    const res = await solanaJsonRpc(node, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    if (isRecord(res) && isRecord(res.value) && typeof res.value.lastValidBlockHeight === "number") {
      return res.value.lastValidBlockHeight;
    }
    return 0;
  },

  async estimateFee({ node }): Promise<FeeEstimate> {
    const res = await solanaJsonRpc(node, "getRecentPrioritizationFees", [[]]);
    let median = 1_000n;
    if (Array.isArray(res) && res.length > 0) {
      const fees = res
        .map((r) => (isRecord(r) && typeof r.prioritizationFee === "number" ? BigInt(r.prioritizationFee) : 0n))
        .filter((f) => f > 0n)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (fees.length > 0) {
        median = fees[Math.floor(fees.length / 2)]!;
      }
    }
    return { maxFeePerGas: median, maxPriorityFeePerGas: median };
  },

  async checkNetwork(input: NetworkCheckInput): Promise<NetworkCheckResult> {
    const started = Date.now();
    const expectedGenesis = input.network.startsWith("solana:")
      ? input.network.slice("solana:".length)
      : "";
    if (!expectedGenesis) {
      return {
        ok: false,
        chainId: null,
        supportsSimulateV1: false,
        latencyMs: 0,
        detail: `Invalid Solana CAIP-2 network: ${input.network}`,
      };
    }
    try {
      const genesis = await solanaJsonRpc(input.node, "getGenesisHash", []);
      const latencyMs = Date.now() - started;
      if (typeof genesis !== "string") {
        return {
          ok: false,
          chainId: null,
          supportsSimulateV1: false,
          latencyMs,
          detail: "getGenesisHash returned non-string",
        };
      }
      if (!genesis.startsWith(expectedGenesis)) {
        return {
          ok: false,
          chainId: null,
          supportsSimulateV1: false,
          latencyMs,
          detail: `genesis hash mismatch: node answered ${genesis}, expected ${expectedGenesis}`,
        };
      }
      return {
        ok: true,
        chainId: null,
        supportsSimulateV1: true,
        latencyMs,
        detail: `Solana genesis ${genesis} ok`,
      };
    } catch (err) {
      return {
        ok: false,
        chainId: null,
        supportsSimulateV1: false,
        latencyMs: Date.now() - started,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  },

  provider(input: { network: Caip2; deps: SolanaProviderDeps }): SolanaWalletProvider {
    return createSolanaProvider(input);
  },
};
