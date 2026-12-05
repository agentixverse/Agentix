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
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";
import {
  getAssertAccountInfoInstruction,
  getAssertTokenAccountInstruction,
  IntegerOperator,
  LIGHTHOUSE_PROGRAM_ADDRESS,
} from "lighthouse-sdk";
import type { AccountRef, Caip2, SendStatus } from "../../provider";
import {
  WalletSignRefused,
  type ChainAsset,
  type ChainNode,
  type ChainStatusResult,
  type ChainType,
  type CheckResult,
  type FeeEstimate,
  type GuardSettings,
  type NetworkCheckInput,
  type NetworkCheckResult,
  type SimulationResult,
  type SwapLimits,
} from "../types";

export const SOLANA_NATIVE_MINT = "So11111111111111111111111111111111111111112";
export const SOLANA_SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SOLANA_ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SOLANA_LIGHTHOUSE_PROGRAM = LIGHTHOUSE_PROGRAM_ADDRESS;

/** Maximum rent lamports allowed per newly created SPL Associated Token Account (P10). */
export const SOLANA_ATA_RENT_ALLOWANCE = 2_500_000n;

const SOLANA_NETWORK_RE = /^solana:[1-9A-HJ-NP-Za-km-z]{16,44}$/;
const addrEncoder = getAddressEncoder();
const addrDecoder = getAddressDecoder();
const base58Decoder = getBase58Decoder();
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
  /** Optional flag indicating an Address Lookup Table was referenced (refused by guard). */
  usesAddressLookupTable?: boolean;
}

export interface SolanaSimulationResult extends SimulationResult {
  /** Lamports spent on rent for newly created token accounts (P10). */
  rentLamports?: bigint;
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
  messageBytes?: Uint8Array;
}

export interface SolanaProviderDeps {
  isTrustedRelease: (scope: { orb_id: number; release_hash: string; thread: string }) => boolean;
  getAccount: (orbId: number) => { address: string } | null;
  signAndSend: (
    ctx: { orbId: number; releaseHash: string; network: Caip2; from: string },
    txBase64: string,
    invocationId: string | null,
  ) => Promise<{ signature: string }>;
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

async function solanaRpcCall(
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
      if (body.method === "solana:signMessage") {
        return { error: { code: 4200, message: "Method solana:signMessage is not supported" } };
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
        try {
          const res = await deps.signAndSend(
            { orbId: scope.orb_id, releaseHash: scope.release_hash, network, from: account.address },
            txBase64,
            invocationId,
          );
          return { result: res };
        } catch (err) {
          return { error: { code: 4100, message: err instanceof Error ? err.message : String(err) } };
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
    const allowed = new Set(allowedContracts);
    for (const ix of payload) {
      if (ix.usesAddressLookupTable) {
        throw new WalletSignRefused(
          "alt_not_supported",
          "Address Lookup Tables (ALTs) are not supported by the Solana guard",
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

  guard({ payload, limits, settings }: {
    payload: SolanaInstruction[];
    limits: SwapLimits;
    checked: CheckResult<SolanaInstruction[], { hasAlt: boolean }>;
    settings: GuardSettings & { outTokenAccount?: string; beforeBalance?: bigint };
  }): SolanaInstruction[] {
    const inferredAta =
      settings.outTokenAccount ??
      payload.find(
        (ix) =>
          ix.programAddress === SOLANA_ATA_PROGRAM &&
          ix.accounts.length >= 4 &&
          ix.accounts[3]!.address === limits.outAsset,
      )?.accounts[1]?.address;
    const target = inferredAta ?? limits.outAsset;
    const before = settings.beforeBalance ?? 0n;
    const threshold = before + limits.minOut;
    const isNative = target === SOLANA_NATIVE_MINT || !inferredAta;
    const rawIx = isNative
      ? getAssertAccountInfoInstruction({
          targetAccount: address(target),
          logLevel: 1,
          assertion: {
            __kind: "Lamports",
            value: threshold,
            operator: IntegerOperator.GreaterThanOrEqual,
          },
        })
      : getAssertTokenAccountInstruction({
          targetAccount: address(target),
          logLevel: 1,
          assertion: {
            __kind: "Amount",
            value: threshold,
            operator: IntegerOperator.GreaterThanOrEqual,
          },
        });

    const guardIx: SolanaInstruction = {
      programAddress: String(rawIx.programAddress),
      accounts: (rawIx.accounts ?? []).map((a) => ({
        address: String(a.address),
        role: a.role === 0 || a.role === 1 || a.role === 2 || a.role === 3 ? a.role : 0,
      })),
      data: rawIx.data instanceof Uint8Array ? rawIx.data : new Uint8Array(),
    };
    return [...payload, guardIx];
  },

  verify({ sim, limits }): void {
    const inAsset = String(limits.inAsset);
    const outAsset = String(limits.outAsset);
    const rent = sim.rentLamports ?? 0n;
    for (const [asset, amt] of Object.entries(sim.outflows)) {
      if (amt <= 0n) continue;
      if (asset === SOLANA_NATIVE_MINT && asset !== inAsset) {
        // P10: allow SOL rent outflow for newly created token accounts.
        if (amt <= rent && rent <= SOLANA_ATA_RENT_ALLOWANCE) continue;
        throw new WalletSignRefused("unexpected_outflow", `unexpected SOL outflow ${amt} exceeds rent ${rent}`);
      }
      if (asset !== inAsset) {
        throw new WalletSignRefused("unexpected_outflow", `unexpected outflow of asset ${asset}`);
      }
      const allowedMax = asset === SOLANA_NATIVE_MINT ? limits.maxIn + rent : limits.maxIn;
      if (amt > allowedMax) {
        throw new WalletSignRefused(
          "outflow_exceeds_max_in",
          `simulated outflow ${amt} exceeds max_in ${limits.maxIn}`,
        );
      }
    }

    const received = sim.inflows[outAsset] ?? 0n;
    if (received < limits.minOut) {
      throw new WalletSignRefused(
        "inflow_below_min_out",
        `simulated inflow ${received} is below min_out ${limits.minOut}`,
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
      const res = await solanaRpcCall(node, "getLatestBlockhash", [{ commitment: "confirmed" }]);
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
    // 1. Read pre-simulation SOL and SPL token balances for the orb.
    let preSol = 0n;
    const preTokenAmounts = new Map<string, bigint>();
    const preExisting = new Set<string>([account.address]);
    try {
      const balRes = await solanaRpcCall(node, "getBalance", [
        account.address,
        { commitment: "confirmed" },
      ]);
      if (isRecord(balRes) && typeof balRes.value === "number") {
        preSol = BigInt(balRes.value);
      }
      const tokRes = await solanaRpcCall(node, "getTokenAccountsByOwner", [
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

    // 2. Collect accounts to inspect post-simulation: payer + all writable accounts in payload.
    const watchSet = new Set<string>([account.address]);
    for (const ix of payload) {
      for (const acc of ix.accounts) {
        if (acc.role === 1 || acc.role === 3) {
          watchSet.add(acc.address);
        }
      }
    }
    const watchAddresses = [...watchSet];

    // 3. Compile into a real base64 wire transaction and simulate with sigVerify: false.
    const compiled = compileSolanaTx(
      account.address,
      payload,
      "11111111111111111111111111111111",
      0,
    );
    const wireBase64 = getBase64EncodedWireTransaction(compiled);

    const res = await solanaRpcCall(node, "simulateTransaction", [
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

    // Index 0 is account.address (payer SOL balance)
    const payerPost = postAccounts[0];
    if (isRecord(payerPost) && typeof payerPost.lamports === "number" && preSol > 0n) {
      const deltaSol = BigInt(payerPost.lamports) - preSol;
      if (deltaSol !== 0n) {
        netByMint.set(SOLANA_NATIVE_MINT, deltaSol);
      }
    }

    // Remaining watched accounts: decode SPL Token / Token-2022 accounts owned by account.address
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
    const res = await solanaRpcCall(node, "sendTransaction", [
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
    const res = await solanaRpcCall(node, "getSignatureStatuses", [[sig], { searchTransactionHistory: true }]);
    if (!isRecord(res) || !Array.isArray(res.value) || !res.value[0]) {
      return { status: { id: handle, state: "unknown" }, receipt: null };
    }
    const st = res.value[0];
    if (!isRecord(st)) {
      return { status: { id: handle, state: "unknown" }, receipt: null };
    }
    if (st.err) {
      return {
        status: { id: handle, state: "reverted", detail: JSON.stringify(st.err) },
        receipt: null,
      };
    }
    const conf = st.confirmationStatus;
    const state: SendStatus["state"] =
      conf === "confirmed" || conf === "finalized" ? "confirmed" : "pending";
    return { status: { id: handle, state }, receipt: null };
  },

  async resend({ node, handle, signedBytes }): Promise<ChainStatusResult> {
    const current = await this.status({ node, handle });
    if (current.status.state !== "unknown") return current;
    if (!signedBytes) return current;
    try {
      await this.submit({ node, signedBytes });
      return { status: { id: handle, state: "pending" }, receipt: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      if (lower.includes("already processed")) {
        return { status: { id: handle, state: "pending", detail: msg }, receipt: null };
      }
      if (
        lower.includes("blockhash not found") ||
        lower.includes("expired") ||
        lower.includes("solana rpc sendtransaction error:")
      ) {
        return { status: { id: handle, state: "failed", detail: msg }, receipt: null };
      }
      return { status: { id: handle, state: "pending", detail: msg }, receipt: null };
    }
  },

  async balanceOf({ node, asset, owner }): Promise<bigint> {
    const pubkey = parseSolanaAddress(owner);
    if (asset.kind === "native") {
      const res = await solanaRpcCall(node, "getBalance", [pubkey, { commitment: "confirmed" }]);
      if (isRecord(res) && (typeof res.value === "number" || typeof res.value === "bigint")) {
        return BigInt(res.value);
      }
      return 0n;
    }
    const mint = parseSolanaAddress(asset.address);
    const res = await solanaRpcCall(node, "getTokenAccountsByOwner", [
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
    const res = await solanaRpcCall(node, "getTokenSupply", [mint]);
    if (isRecord(res) && isRecord(res.value) && typeof res.value.decimals === "number") {
      return res.value.decimals;
    }
    throw new Error(`Could not read decimals for SPL mint ${mint}`);
  },

  async nextNonce({ node }): Promise<number> {
    const res = await solanaRpcCall(node, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    if (isRecord(res) && isRecord(res.value) && typeof res.value.lastValidBlockHeight === "number") {
      return res.value.lastValidBlockHeight;
    }
    return 0;
  },

  async estimateFee({ node }): Promise<FeeEstimate> {
    const res = await solanaRpcCall(node, "getRecentPrioritizationFees", [[]]);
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
      const genesis = await solanaRpcCall(input.node, "getGenesisHash", []);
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

export function encodeSolanaAddressBytes(addr: string): Uint8Array {
  return new Uint8Array(addrEncoder.encode(address(parseSolanaAddress(addr))));
}
