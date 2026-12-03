/**
 * 12.3h Treasury Transfers & 24-Hour Allowlist (`host-old/src/wallet/transfers.ts`).
 *
 * Host-built money movement between treasury wallets, orbs (including archived orbs),
 * and user-allowlisted external addresses:
 * - Allowlist management with mandatory 24-hour (`86_400_000` ms) cooling-off period.
 * - Fund orb: treasury -> orb (recorded as deposit named `transfer:<id>` on the orb; treasury keeps no books, H14).
 * - Sweep orb: orb -> treasury (works for archived orbs too; recorded as withdrawal named `transfer:<id>` on the orb).
 * - Sweep all: sweeps every orb of a treasury wallet (archived included) to one allowlisted mature address (H11).
 * - Withdraw: treasury or orb -> allowlisted mature external address.
 * - Orb-to-Orb: refuses paper orbs (`tools/transfer.mdx` rule 2); posts `transfer` on BOTH orbs with one shared
 *   `transfer:<id>` so neither orb's contributed/withdrawn (`external`) money changes (`reconciliation.mdx` Rule 7).
 *
 * Host-built transfers are NEVER gated by a thread's `sign.contracts` (H14), so any ERC-20 token
 * can always be swept back to treasury or an allowlisted address.
 */
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { MoneyWire } from "@agentix/kernel";
import {
  checksumAddress,
  computeIntentHash,
  settledStateOf,
  DEFAULT_CHAINS,
  type AccountRef,
  type Caip2,
  type Call,
  type EngineSession,
  type Family,
  type Hex,
} from "@agentix/wallet";
import { Refusal } from "../tradespace/errors";
import { accounts, post, postedSeq, postGasBurned, type Leg } from "../trading/books";
import { append } from "../trading/journal";
import { createSqlitePipelineStore, fetchTxStatusOrResend, sharedAccountNonceQueue } from "./sign-handler";

export const ALLOWLIST_COOLING_OFF_MS = 86_400_000; // 24 hours
const NATIVE_ZERO_ADDR = "0x0000000000000000000000000000000000000000";

export interface AllowlistEntry {
  treasuryAccountId: string;
  chain: string;
  address: string;
  label: string;
  addedAt: number;
  maturesAt: number;
  /** Alias matching the UI contract (`AllowlistEntry.matureAt`). */
  matureAt: number;
  mature: boolean;
}

export interface AllowlistCheckResult {
  ok: boolean;
  reason?: string;
  maturesAt?: number;
  entry?: AllowlistEntry;
}

type AllowlistRow = {
  treasury_account_id: string;
  chain: string;
  address: string;
  label: string;
  added_at: number;
};

type OrbRow = {
  id: number;
  sector_id: number;
  name: string;
  state: string;
  sector_mode: string;
};

type WalletAccountRow = {
  id: string;
  treasury_account_id: string;
  role: string;
  orb_id: number | null;
  family: string;
  engine_ref: string;
  address: string;
  account_type: string;
};

function toHex(s: string): Hex {
  return `0x${s.replace(/^0x/i, "")}`;
}

function normalizeAddress(addr: string): Hex {
  const trimmed = addr.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    throw new Refusal(400, `invalid EVM address: "${addr}"`);
  }
  return toHex(trimmed.toLowerCase());
}

function toAllowlistEntry(row: AllowlistRow, now: number): AllowlistEntry {
  const maturesAt = row.added_at + ALLOWLIST_COOLING_OFF_MS;
  return {
    treasuryAccountId: row.treasury_account_id,
    chain: row.chain,
    address: row.address,
    label: row.label,
    addedAt: row.added_at,
    maturesAt,
    matureAt: maturesAt,
    mature: now >= maturesAt,
  };
}

export function listAllowlistAddresses(
  db: Database,
  treasuryAccountId: string,
  now = Date.now(),
): AllowlistEntry[] {
  const rows = db
    .query<AllowlistRow, [string]>(
      "SELECT * FROM wallet_allowlist WHERE treasury_account_id = ? ORDER BY added_at DESC",
    )
    .all(treasuryAccountId);
  return rows.map((r) => toAllowlistEntry(r, now));
}

export function addAllowlistAddress(
  db: Database,
  treasuryAccountId: string,
  input: { chain: string; address: string; label: string; now?: number },
): AllowlistEntry {
  const normalized = normalizeAddress(input.address);
  const label = input.label.trim() || normalized;
  const now = input.now ?? Date.now();

  const existing = db
    .query<AllowlistRow, [string, string, string]>(
      "SELECT * FROM wallet_allowlist WHERE treasury_account_id = ? AND chain = ? AND address = ?",
    )
    .get(treasuryAccountId, input.chain, normalized);

  if (existing) {
    db.query(
      "UPDATE wallet_allowlist SET label = ? WHERE treasury_account_id = ? AND chain = ? AND address = ?",
    ).run(label, treasuryAccountId, input.chain, normalized);
    return toAllowlistEntry({ ...existing, label }, now);
  }

  db.query(
    `INSERT INTO wallet_allowlist (treasury_account_id, chain, address, label, added_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(treasuryAccountId, input.chain, normalized, label, now);

  return toAllowlistEntry(
    {
      treasury_account_id: treasuryAccountId,
      chain: input.chain,
      address: normalized,
      label,
      added_at: now,
    },
    now,
  );
}

export function removeAllowlistAddress(
  db: Database,
  treasuryAccountId: string,
  chain: string,
  address: string,
): { removed: boolean } {
  const normalized = normalizeAddress(address);
  const res = db
    .query(
      "DELETE FROM wallet_allowlist WHERE treasury_account_id = ? AND chain = ? AND address = ?",
    )
    .run(treasuryAccountId, chain, normalized);
  return { removed: res.changes > 0 };
}

export function isAllowlistedAndMature(
  db: Database,
  treasuryAccountId: string,
  chain: string,
  address: string,
  now = Date.now(),
): AllowlistCheckResult {
  const normalized = normalizeAddress(address);
  const row = db
    .query<AllowlistRow, [string, string, string]>(
      "SELECT * FROM wallet_allowlist WHERE treasury_account_id = ? AND chain = ? AND address = ?",
    )
    .get(treasuryAccountId, chain, normalized);

  if (!row) {
    return {
      ok: false,
      reason: `destination ${address} is not in the allowlist for ${chain}`,
    };
  }
  const entry = toAllowlistEntry(row, now);
  if (!entry.mature) {
    const remainingMs = entry.maturesAt - now;
    const remainingHours = Math.ceil(remainingMs / 3_600_000);
    return {
      ok: false,
      reason: `destination ${address} is still in its 24-hour waiting period (${remainingHours}h remaining)`,
      maturesAt: entry.maturesAt,
      entry,
    };
  }
  return { ok: true, maturesAt: entry.maturesAt, entry };
}

/** Encode ERC-20 `transfer(address to, uint256 amount)` calldata (selector 0xa9059cbb). */
export function encodeErc20Transfer(to: Hex, amount: bigint): Hex {
  const addr = to.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
  const amt = amount.toString(16).padStart(64, "0");
  return `0xa9059cbb${addr}${amt}`;
}

/** Encode ERC-20 `balanceOf(address owner)` calldata (selector 0x70a08231). */
export function encodeErc20BalanceOf(owner: Hex): Hex {
  const addr = owner.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
  return `0x70a08231${addr}`;
}

const ERC20_DECIMALS_SELECTOR: Hex = "0x313ce567";

/**
 * An asset on a chain, named exactly as a chain thread names it (threads/hsk-chain/logic/market.js):
 * `native:<caip2>` and `erc20:<caip2>:<checksummed address>`, so the books and the thread's statement name
 * one coin one way. It reads the chain's native symbol (`HSK`), `native`, `native:<this chain>`, a bare address, `erc20:0x…`,
 * and `erc20:<this chain>:0x…`. Anything else is refused, including another chain's name: a name it can't place never
 * becomes the native coin (decision 55's rule for decimals, applied to the coin).
 */
export function resolveChainAsset(chain: Caip2, asset?: string, explicitTokenAddress?: Hex): { id: string; token: Hex | undefined } {
  const native = { id: `native:${chain}`, token: undefined };
  const token = (addr: string) => {
    if (addr.toLowerCase() === NATIVE_ZERO_ADDR) return native;
    const checksummed = checksumAddress(addr);
    return { id: `erc20:${chain}:${checksummed}`, token: checksummed };
  };
  if (explicitTokenAddress?.trim()) {
    const t = explicitTokenAddress.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw new Refusal(400, `tokenAddress "${t}" is not an address`);
    return token(t);
  }
  const a = asset?.trim() ?? "";
  if (!a) return native;
  const symbol = DEFAULT_CHAINS.find((c) => c.caip2 === chain)?.nativeCurrency.symbol;
  if ((symbol && a.toUpperCase() === symbol.toUpperCase()) || a.toLowerCase() === "native" || a === native.id) return native;
  const addr = (a.startsWith(`erc20:${chain}:`) ? a.slice(`erc20:${chain}:`.length) : a.replace(/^erc20:(?=0x)/i, "")).match(/^(0x[0-9a-fA-F]{40})$/)?.[1];
  if (addr) return token(addr);
  throw new Refusal(400, `asset "${a}" is not one this chain can name: use ${symbol ?? "native"} or the token's address`);
}

/** The ERC-20 contract in `asset`, or `undefined` for the native coin (see `resolveChainAsset`). */
export function extractTokenAddress(asset?: string, explicitTokenAddress?: Hex, chain: Caip2 = "eip155:177"): Hex | undefined {
  return resolveChainAsset(chain, asset, explicitTokenAddress).token;
}

/**
 * Resolves token decimals: uses `explicitDecimals` if provided, `18` for native coins, or reads
 * on-chain `decimals()` (`0x313ce567`) for ERC-20 tokens so 6-decimal tokens like USDT are never
 * silently scaled by 18.
 */
export async function resolveTokenDecimals(
  rpcUrl: string,
  tokenAddress: Hex | undefined,
  explicitDecimals: number | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<number> {
  if (explicitDecimals !== undefined) return explicitDecimals;
  if (!tokenAddress || tokenAddress.toLowerCase() === NATIVE_ZERO_ADDR) return 18;
  try {
    const hex = await rpcCall<string>(
      rpcUrl,
      "eth_call",
      [{ to: tokenAddress, data: ERC20_DECIMALS_SELECTOR }, "latest"],
      fetchImpl,
    );
    if (typeof hex === "string" && hex.startsWith("0x") && hex.length > 2) {
      const dec = Number(BigInt(hex));
      if (Number.isInteger(dec) && dec >= 0 && dec <= 36) {
        return dec;
      }
    }
  } catch {
    // Fall through to explicit refusal below.
  }
  throw new Refusal(
    400,
    `could not read ERC-20 decimals() for ${tokenAddress}; pass decimals explicitly`,
  );
}

/**
 * Parses a transfer amount into whole base units.
 * - When `amountUnits === "human"` or the string contains a decimal point, scales by `10^decimals`.
 * - Otherwise parses as exact integer base units (preserving existing API callers).
 */
export function parseTransferAmount(
  raw: string,
  decimals: number,
  amountUnits?: "base" | "human",
): bigint {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Refusal(400, "transfer amount is required");
  }
  const isHuman = amountUnits === "human" || trimmed.includes(".");
  if (isHuman) {
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      throw new Refusal(400, `invalid decimal amount: "${raw}"`);
    }
    const [whole, frac = ""] = trimmed.split(".");
    if (frac.length > decimals) {
      throw new Refusal(
        400,
        `amount "${raw}" has ${frac.length} decimal places, exceeding token decimals (${decimals})`,
      );
    }
    const scaled =
      BigInt(whole!) * 10n ** BigInt(decimals) +
      BigInt(frac.padEnd(decimals, "0") || "0");
    if (scaled <= 0n) {
      throw new Refusal(400, "transfer amount must be positive");
    }
    return scaled;
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Refusal(400, `invalid base-unit amount: "${raw}"`);
  }
  const val = BigInt(trimmed);
  if (val <= 0n) {
    throw new Refusal(400, "transfer amount must be positive");
  }
  return val;
}

const RpcResultSchema = z.object({
  result: z.unknown().optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

async function rpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<T> {
  const res = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Refusal(503, `chain RPC ${method} failed with HTTP ${res.status}`);
  }
  const json = RpcResultSchema.parse(await res.json());
  if (json.error) {
    throw new Refusal(503, `chain RPC ${method} error: ${json.error.message ?? "unknown"}`);
  }
  return json.result as T;
}

function getChainRpcUrl(db: Database, chain: string): string {
  const row = db
    .query<{ nodes: string }, [string]>("SELECT nodes FROM chains WHERE caip2 = ?")
    .get(chain);
  if (!row) {
    throw new Refusal(404, `chain "${chain}" is not configured`);
  }
  const nodes = z.array(z.string()).parse(JSON.parse(row.nodes));
  const rpcUrl = nodes[0];
  if (!rpcUrl) {
    throw new Refusal(400, `chain "${chain}" has no RPC nodes configured`);
  }
  return rpcUrl;
}

function getOrbRow(db: Database, orbId: number): OrbRow {
  const row = db
    .query<OrbRow, [number]>(
      `SELECT o.id, o.sector_id, o.name, o.state, s.mode AS sector_mode
       FROM orbs o
       JOIN sectors s ON s.id = o.sector_id
       WHERE o.id = ?`,
    )
    .get(orbId);
  if (!row) {
    throw new Refusal(404, `orb ${orbId} not found`);
  }
  return row;
}

function assertLiveOrb(orb: OrbRow): void {
  // tools/transfer.mdx rule 2: A paper orb refuses it.
  if (orb.sector_mode !== "live") {
    throw new Refusal(400, `paper orb "${orb.name}" refuses transfer (tools/transfer.mdx rule 2)`);
  }
}

function toAccountRef(row: WalletAccountRow): AccountRef {
  const family: Family = row.family === "solana" ? "solana" : "eip155";
  const accountType: AccountRef["accountType"] =
    row.account_type === "smart-4337" || row.account_type === "eip7702"
      ? row.account_type
      : "eoa";
  return {
    engineRef: row.engine_ref,
    address: toHex(row.address),
    family,
    accountType,
  };
}

function negateMoney(m: MoneyWire): MoneyWire {
  return { ...m, amount: String(-BigInt(m.amount)) };
}

function feeMoney(chain: Caip2, feeWei: bigint): MoneyWire | undefined {
  if (feeWei <= 0n) return undefined;
  return { amount: feeWei.toString(), asset: resolveChainAsset(chain).id, decimals: 18 };
}

function postRevertedFeeEntry(
  db: Database,
  input: {
    sectorId: number;
    orbId: number;
    transferId: string;
    chain: Caip2;
    feeWei: bigint;
    at: number;
  },
): void {
  postGasBurned(db, {
    sectorId: input.sectorId,
    orbId: input.orbId,
    entry: `transfer:${input.transferId}:gas`,
    asset: resolveChainAsset(input.chain).id,
    feeWei: input.feeWei,
    at: input.at,
  });
}

function postTransferEntry(
  db: Database,
  input: {
    sectorId: number;
    orbId: number;
    transferId: string;
    kind: "deposit" | "withdrawal" | "transfer";
    money: MoneyWire;
    counterAccount: string;
    fee?: MoneyWire;
    at: number;
  },
): number {
  // A transfer posts once per orb. A retry with the same transferId finds the confirmed send and returns
  // it, so it reaches here again: what is already posted is the answer, never a second entry.
  const entry = `transfer:${input.transferId}`;
  return db.transaction(() => {
    const posted = postedSeq(db, entry, input.orbId);
    if (posted !== null) return posted;
    const hasFee = Boolean(input.fee && BigInt(input.fee.amount) > 0n);
    const moved: MoneyWire[] = hasFee ? [input.money, negateMoney(input.fee!)] : [input.money];
    const seq = append(db, {
      sector_id: input.sectorId,
      mission_id: null,
      type: "reconcile.posted",
      by: { kind: "host" },
      content: {
        orb_id: input.orbId,
        line: {
          id: `transfer:${input.transferId}`,
          kind: input.kind,
          moved,
          at: input.at,
        },
      },
    });
    const legs: Leg[] = [
      { account: accounts.asset(input.money.asset), money: input.money },
      { account: input.counterAccount, money: negateMoney(input.money) },
    ];
    if (hasFee) {
      legs.push(
        { account: accounts.asset(input.fee!.asset), money: negateMoney(input.fee!) },
        { account: accounts.fees, money: input.fee! },
      );
    }
    post(db, {
      sectorId: input.sectorId,
      orbId: input.orbId,
      seq,
      entry,
      legs,
    });
    return seq;
  })();
}

const DEFAULT_RECEIPT_TIMEOUT_MS = 60_000;
const RECEIPT_POLL_INTERVAL_MS = 250;

type RpcTxReceipt = {
  status?: string;
  gasUsed?: string;
  effectiveGasPrice?: string;
  l1Fee?: string;
  blockNumber?: string;
  transactionHash?: string;
};

/**
 * A transfer that ended without moving the money. `settled` tells the caller that asking again with the same
 * transferId only repeats this answer, so a retry needs a new transferId. A refusal without it (a timeout, a node
 * that can't be reached) may still land, and a retry keeps the same transferId so it can't send twice.
 */
function ended(settled: "reverted" | "failed", message: string): Refusal {
  return new Refusal(503, message, { settled });
}

async function waitForReceipt(
  rpcUrl: string,
  txHash: Hex,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<RpcTxReceipt> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const receipt = await rpcCall<RpcTxReceipt | null>(
      rpcUrl,
      "eth_getTransactionReceipt",
      [txHash],
      fetchImpl,
    );
    if (receipt) return receipt;
    await new Promise((r) => setTimeout(r, RECEIPT_POLL_INTERVAL_MS));
  }
  throw new Refusal(503, `timed out waiting for transaction receipt (${txHash})`);
}

async function waitForEngineConfirmation(
  engine: EngineSession,
  handleId: string,
  chain: Caip2,
  timeoutMs: number,
  pollIntervalMs = RECEIPT_POLL_INTERVAL_MS,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const status = await engine.status(handleId, chain);
    if (settledStateOf(status.state)) return status;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remaining)));
  }
  throw new Refusal(503, `timed out waiting for engine transfer confirmation (${handleId})`);
}

async function executeOnChainTransfer(input: {
  db: Database;
  walletAccountId: string;
  transferId: string;
  engine: EngineSession;
  from: AccountRef;
  to: Hex;
  chain: Caip2;
  amount: bigint;
  tokenAddress?: Hex;
  rpcUrl: string;
  receiptTimeoutMs?: number;
  pollIntervalMs?: number;
  onRevertedFee?: (feeWei: bigint) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ txHash: Hex; gasUsed?: bigint; feeWei: bigint; l1FeeWei: bigint }> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = input.receiptTimeoutMs ?? DEFAULT_RECEIPT_TIMEOUT_MS;
  const pollIntervalMs = input.pollIntervalMs ?? RECEIPT_POLL_INTERVAL_MS;
  const isNative =
    !input.tokenAddress ||
    input.tokenAddress.toLowerCase() === NATIVE_ZERO_ADDR;

  const call: Call = isNative
    ? { to: input.to, value: input.amount, data: "0x" }
    : {
        to: input.tokenAddress!,
        value: 0n,
        data: encodeErc20Transfer(input.to, input.amount),
      };

  const store = createSqlitePipelineStore(() => input.db);
  const queueKey = `${input.from.address.toLowerCase()}:${input.chain}`;

  return sharedAccountNonceQueue.enqueue(queueKey, async () => {
    const actionId = `transfer:${input.transferId}`;
    const intentHash = computeIntentHash(actionId, input.chain, [call]);
    const { intent, created } = store.reserveAndPersistIntent({
      actionId,
      accountId: input.walletAccountId,
      chain: input.chain,
      intentHash,
    });

    // Crash/retry deduplication: never broadcast a second tx for the same transfer intent.
    if (!created && intent.handleId) {
      const useHostBroadcast =
        intent.handleKind !== "userOp" &&
        input.engine.descriptor.broadcastByChain(input.chain) === "host";
      if (useHostBroadcast) {
        const existingHash = toHex(intent.txHash ?? intent.handleId);
        // Never sent, or dropped: send the stored bytes again; refused for good, the transfer failed.
        const now = await fetchTxStatusOrResend(input.rpcUrl, existingHash, intent.signedBytes, fetchImpl);
        if (now.status.state === "failed") {
          store.updateIntent(intent.id, { state: "failed" });
          throw ended("failed", `on-chain transfer can't be sent (${now.status.detail ?? existingHash})`);
        }
        const receipt = await waitForReceipt(input.rpcUrl, existingHash, timeoutMs, fetchImpl);
        const gasUsed = receipt.gasUsed ? BigInt(receipt.gasUsed) : 0n;
        const effectiveGasPrice = receipt.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice) : 0n;
        const l1FeeWei = receipt.l1Fee ? BigInt(receipt.l1Fee) : 0n;
        const feeWei = gasUsed * effectiveGasPrice + l1FeeWei;
        if (receipt.status === "0x0") {
          store.updateIntent(intent.id, { state: "reverted", txHash: existingHash, feeWei, l1FeeWei });
          if (feeWei > 0n) input.onRevertedFee?.(feeWei);
          throw ended("reverted", `on-chain transfer reverted (${existingHash})`);
        }
        store.updateIntent(intent.id, { state: "confirmed", txHash: existingHash, feeWei, l1FeeWei });
        return { txHash: existingHash, gasUsed, feeWei, l1FeeWei };
      }
      const status = await waitForEngineConfirmation(
        input.engine,
        intent.handleId,
        input.chain,
        timeoutMs,
        pollIntervalMs,
      );
      const txHash = toHex(status.txHash ?? intent.txHash ?? intent.handleId);
      const gasUsed = status.gasUsed ?? 0n;
      const l1FeeWei = status.l1Fee ?? 0n;
      const feeWei = gasUsed * (status.effectiveGasPrice ?? 0n) + l1FeeWei;
      if (status.state !== "confirmed") {
        store.updateIntent(intent.id, { state: status.state === "reverted" ? "reverted" : "failed", txHash, feeWei, l1FeeWei });
        if (status.state === "reverted" && feeWei > 0n) input.onRevertedFee?.(feeWei);
        throw ended(status.state === "reverted" ? "reverted" : "failed", `on-chain transfer ${status.state} (${txHash})`);
      }
      store.updateIntent(intent.id, { state: "confirmed", txHash, feeWei, l1FeeWei });
      return { txHash, gasUsed, feeWei, l1FeeWei };
    }

    const nonceHex = await rpcCall<string>(
      input.rpcUrl,
      "eth_getTransactionCount",
      [input.from.address, "pending"],
      fetchImpl,
    );
    const nonce = Number.parseInt(nonceHex, 16);

    const gasPriceHex = await rpcCall<string>(
      input.rpcUrl,
      "eth_gasPrice",
      [],
      fetchImpl,
    );
    const gasPrice = BigInt(gasPriceHex);
    const maxFeePerGas = gasPrice > 0n ? gasPrice * 2n : 2_000_000_000n;
    const maxPriorityFeePerGas = gasPrice > 0n ? gasPrice : 1_000_000_000n;

    let prepared;
    try {
      prepared = await input.engine.prepare({
        account: input.from,
        chain: input.chain,
        calls: [call],
        nonce,
        gasLimit: isNative ? 21_000n : 120_000n,
        maxFeePerGas,
        maxPriorityFeePerGas,
      });
    } catch (err) {
      store.releaseBudget?.(intent.id);
      store.updateIntent(intent.id, { state: "failed" });
      throw err;
    }

    // Persist lookup id + signedBytes BEFORE broadcast so a crash never sends twice.
    store.updateIntent(intent.id, {
      state: "signing",
      handleKind: prepared.userOpHash ? "userOp" : "tx",
      handleId: prepared.id,
      signedBytes: prepared.signedBytes,
      txHash: prepared.txHash,
    });

    if (prepared.broadcast === "host") {
      if (!prepared.signedBytes) {
        store.updateIntent(intent.id, { state: "failed" });
        throw ended("failed", "engine returned broadcast=host without signedBytes");
      }
      let txHash: Hex;
      try {
        txHash = await rpcCall<Hex>(input.rpcUrl, "eth_sendRawTransaction", [prepared.signedBytes], fetchImpl);
      } catch (err) {
        // The node may have it anyway (a timeout), or have refused it for good: ask once.
        if (!prepared.txHash) throw err;
        const after = await fetchTxStatusOrResend(input.rpcUrl, prepared.txHash, prepared.signedBytes, fetchImpl);
        if (after.status.state === "failed") {
          store.updateIntent(intent.id, { state: "failed" });
          throw ended("failed", `on-chain transfer can't be sent (${after.status.detail ?? String(err)})`);
        }
        txHash = prepared.txHash;
      }
      store.updateIntent(intent.id, { state: "submitted", txHash });

      const receipt = await waitForReceipt(input.rpcUrl, txHash, timeoutMs, fetchImpl);
      const gasUsed = receipt.gasUsed ? BigInt(receipt.gasUsed) : 0n;
      const effectiveGasPrice = receipt.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice) : 0n;
      const l1FeeWei = receipt.l1Fee ? BigInt(receipt.l1Fee) : 0n;
      const feeWei = gasUsed * effectiveGasPrice + l1FeeWei;

      if (receipt.status === "0x0") {
        store.updateIntent(intent.id, { state: "reverted", txHash, feeWei, l1FeeWei });
        if (feeWei > 0n) input.onRevertedFee?.(feeWei);
        throw ended("reverted", `on-chain transfer reverted (${txHash})`);
      }

      store.updateIntent(intent.id, { state: "confirmed", txHash, feeWei, l1FeeWei });
      return { txHash, gasUsed, feeWei, l1FeeWei };
    }

    const submitted = await input.engine.submit(prepared);
    store.updateIntent(intent.id, { state: "submitted", handleId: submitted.id });

    // Poll until confirmed/reverted/failed; NEVER post to books on pending or unknown!
    const status = await waitForEngineConfirmation(
      input.engine,
      submitted.id,
      input.chain,
      timeoutMs,
      pollIntervalMs,
    );
    const txHash = toHex(status.txHash ?? prepared.txHash ?? submitted.id);
    const gasUsed = status.gasUsed ?? 0n;
    const l1FeeWei = status.l1Fee ?? 0n;
    const feeWei = gasUsed * (status.effectiveGasPrice ?? 0n) + l1FeeWei;

    if (status.state !== "confirmed") {
      store.updateIntent(intent.id, {
        state: status.state === "reverted" ? "reverted" : "failed",
        txHash,
        feeWei,
        l1FeeWei,
      });
      if (status.state === "reverted" && feeWei > 0n) input.onRevertedFee?.(feeWei);
      throw ended(status.state === "reverted" ? "reverted" : "failed", `on-chain transfer ${status.state} (${txHash})`);
    }
    store.updateIntent(intent.id, { state: "confirmed", txHash, feeWei, l1FeeWei });
    return { txHash, gasUsed, feeWei, l1FeeWei };
  });
}

export interface TransferResult {
  transferId: string;
  txHash: Hex;
  chain: string;
  asset: string;
  amount: string;
  decimals: number;
  fromAddress: string;
  toAddress: string;
  feeWei?: string;
  l1FeeWei?: string;
}

export interface TransferServiceDeps {
  db: () => Database | null;
  getEngineForTreasury: (treasuryAccountId: string) => Promise<EngineSession>;
  fetchImpl?: typeof fetch;
}

export function createTreasuryTransferService(deps: TransferServiceDeps) {
  const requireDb = (): Database => {
    const d = deps.db();
    if (!d) throw new Refusal(503, "database is not open");
    return d;
  };

  const getTreasuryWalletAccount = (
    db: Database,
    treasuryAccountId: string,
    family: Family = "eip155",
  ): WalletAccountRow => {
    const row = db
      .query<WalletAccountRow, [string, string]>(
        "SELECT * FROM wallet_accounts WHERE treasury_account_id = ? AND role = 'treasury' AND family = ? LIMIT 1",
      )
      .get(treasuryAccountId, family);
    if (!row) {
      throw new Refusal(
        404,
        `treasury wallet "${treasuryAccountId}" has no ${family} account`,
      );
    }
    return row;
  };

  const getOrbWalletAccount = (
    db: Database,
    orbId: number,
    treasuryAccountId?: string,
  ): WalletAccountRow => {
    const row = treasuryAccountId
      ? db
          .query<WalletAccountRow, [number, string]>(
            "SELECT * FROM wallet_accounts WHERE orb_id = ? AND treasury_account_id = ? AND role = 'orb' LIMIT 1",
          )
          .get(orbId, treasuryAccountId)
      : db
          .query<WalletAccountRow, [number]>(
            "SELECT * FROM wallet_accounts WHERE orb_id = ? AND role = 'orb' LIMIT 1",
          )
          .get(orbId);
    if (!row) {
      throw new Refusal(404, `orb ${orbId} has no wallet account`);
    }
    return row;
  };

  return {
    listAllowlist(treasuryAccountId: string, now?: number): AllowlistEntry[] {
      return listAllowlistAddresses(requireDb(), treasuryAccountId, now);
    },

    addAllowlist(
      treasuryAccountId: string,
      input: { chain: string; address: string; label: string; now?: number },
    ): AllowlistEntry {
      return addAllowlistAddress(requireDb(), treasuryAccountId, input);
    },

    removeAllowlist(
      treasuryAccountId: string,
      chain: string,
      address: string,
    ): { removed: boolean } {
      return removeAllowlistAddress(requireDb(), treasuryAccountId, chain, address);
    },

    isAllowlistedAndMature(
      treasuryAccountId: string,
      chain: string,
      address: string,
      now?: number,
    ): AllowlistCheckResult {
      return isAllowlistedAndMature(requireDb(), treasuryAccountId, chain, address, now);
    },

    /**
     * Fund an orb from its treasury wallet (treasury -> orb).
     * Recorded as a deposit (`external`) named `transfer:<id>` on the orb; treasury keeps no books (H14).
     */
    async fundOrb(input: {
      treasuryAccountId: string;
      orbId: number;
      asset: string;
      amount: string;
      amountUnits?: "base" | "human";
      decimals?: number;
      chain: Caip2;
      tokenAddress?: Hex;
      transferId?: string;
      receiptTimeoutMs?: number;
      pollIntervalMs?: number;
      now?: number;
    }): Promise<TransferResult> {
      const db = requireDb();
      const orb = getOrbRow(db, input.orbId);
      assertLiveOrb(orb);

      const treasuryAcc = getTreasuryWalletAccount(db, input.treasuryAccountId);
      const orbAcc = getOrbWalletAccount(db, input.orbId, input.treasuryAccountId);
      const engine = await deps.getEngineForTreasury(input.treasuryAccountId);
      const rpcUrl = getChainRpcUrl(db, input.chain);
      const { token: tokenAddress, id: assetId } = resolveChainAsset(input.chain, input.asset, input.tokenAddress);
      const decimals = await resolveTokenDecimals(
        rpcUrl,
        tokenAddress,
        input.decimals,
        deps.fetchImpl,
      );
      const amountBigInt = parseTransferAmount(input.amount, decimals, input.amountUnits);

      const transferId = input.transferId ?? randomUUID();
      const { txHash, feeWei, l1FeeWei } = await executeOnChainTransfer({
        db,
        walletAccountId: treasuryAcc.id,
        transferId,
        engine,
        from: toAccountRef(treasuryAcc),
        to: toHex(orbAcc.address),
        chain: input.chain,
        amount: amountBigInt,
        tokenAddress,
        rpcUrl,
        receiptTimeoutMs: input.receiptTimeoutMs,
        pollIntervalMs: input.pollIntervalMs,
        fetchImpl: deps.fetchImpl,
      });

      postTransferEntry(db, {
        sectorId: orb.sector_id,
        orbId: orb.id,
        transferId,
        kind: "deposit",
        money: { amount: amountBigInt.toString(), asset: assetId, decimals },
        counterAccount: accounts.external,
        at: input.now ?? Date.now(),
      });

      return {
        transferId,
        txHash,
        chain: input.chain,
        asset: input.asset,
        amount: amountBigInt.toString(),
        decimals,
        fromAddress: treasuryAcc.address,
        toAddress: orbAcc.address,
        feeWei: feeWei.toString(),
        l1FeeWei: l1FeeWei.toString(),
      };
    },

    /**
     * Sweep an orb back to its treasury wallet (orb -> treasury).
     * Works for ARCHIVED orbs too (H11/H14) and for ANY token (never gated by sign.contracts).
     */
    async sweepOrb(input: {
      treasuryAccountId: string;
      orbId: number;
      asset: string;
      amount: string;
      amountUnits?: "base" | "human";
      decimals?: number;
      chain: Caip2;
      tokenAddress?: Hex;
      transferId?: string;
      receiptTimeoutMs?: number;
      pollIntervalMs?: number;
      now?: number;
    }): Promise<TransferResult> {
      const db = requireDb();
      const orb = getOrbRow(db, input.orbId);
      assertLiveOrb(orb);

      const treasuryAcc = getTreasuryWalletAccount(db, input.treasuryAccountId);
      const orbAcc = getOrbWalletAccount(db, input.orbId, input.treasuryAccountId);
      const engine = await deps.getEngineForTreasury(input.treasuryAccountId);
      const rpcUrl = getChainRpcUrl(db, input.chain);
      const { token: tokenAddress, id: assetId } = resolveChainAsset(input.chain, input.asset, input.tokenAddress);
      const decimals = await resolveTokenDecimals(
        rpcUrl,
        tokenAddress,
        input.decimals,
        deps.fetchImpl,
      );
      const amountBigInt = parseTransferAmount(input.amount, decimals, input.amountUnits);

      const transferId = input.transferId ?? randomUUID();
      const { txHash, feeWei, l1FeeWei } = await executeOnChainTransfer({
        db,
        walletAccountId: orbAcc.id,
        transferId,
        engine,
        from: toAccountRef(orbAcc),
        to: toHex(treasuryAcc.address),
        chain: input.chain,
        amount: amountBigInt,
        tokenAddress,
        rpcUrl,
        receiptTimeoutMs: input.receiptTimeoutMs,
        pollIntervalMs: input.pollIntervalMs,
        onRevertedFee: (fee) =>
          postRevertedFeeEntry(db, {
            sectorId: orb.sector_id,
            orbId: orb.id,
            transferId,
            chain: input.chain,
            feeWei: fee,
            at: input.now ?? Date.now(),
          }),
        fetchImpl: deps.fetchImpl,
      });

      postTransferEntry(db, {
        sectorId: orb.sector_id,
        orbId: orb.id,
        transferId,
        kind: "withdrawal",
        money: { amount: (-amountBigInt).toString(), asset: assetId, decimals },
        counterAccount: accounts.external,
        fee: feeMoney(input.chain, feeWei),
        at: input.now ?? Date.now(),
      });

      return {
        transferId,
        txHash,
        chain: input.chain,
        asset: input.asset,
        amount: amountBigInt.toString(),
        decimals,
        fromAddress: orbAcc.address,
        toAddress: treasuryAcc.address,
        feeWei: feeWei.toString(),
        l1FeeWei: l1FeeWei.toString(),
      };
    },

    /**
     * Sweep every orb of a treasury wallet (archived included) to one allowlisted mature address (H11).
     */
    async sweepAllToAddress(input: {
      treasuryAccountId: string;
      toAddress: string;
      chain: Caip2;
      asset?: string;
      decimals?: number;
      tokenAddress?: Hex;
      receiptTimeoutMs?: number;
      pollIntervalMs?: number;
      now?: number;
    }): Promise<{
      swept: TransferResult[];
      transferIds: string[];
      results: Array<{ orbId: number; txHash?: string; error?: string }>;
    }> {
      const db = requireDb();
      const now = input.now ?? Date.now();
      const check = isAllowlistedAndMature(
        db,
        input.treasuryAccountId,
        input.chain,
        input.toAddress,
        now,
      );
      if (!check.ok) {
        throw new Refusal(400, check.reason ?? "destination address not allowlisted or mature");
      }

      const orbAccounts = db
        .query<WalletAccountRow, [string]>(
          "SELECT * FROM wallet_accounts WHERE treasury_account_id = ? AND role = 'orb' AND orb_id IS NOT NULL",
        )
        .all(input.treasuryAccountId);

      const engine = await deps.getEngineForTreasury(input.treasuryAccountId);
      const rpcUrl = getChainRpcUrl(db, input.chain);
      const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
      const { token: tokenAddress, id: assetId } = resolveChainAsset(input.chain, input.asset, input.tokenAddress);
      const decimals = await resolveTokenDecimals(
        rpcUrl,
        tokenAddress,
        input.decimals,
        fetchImpl,
      );
      const swept: TransferResult[] = [];
      const transferIds: string[] = [];
      const results: Array<{ orbId: number; txHash?: string; error?: string }> = [];
      const destHex = normalizeAddress(input.toAddress);

      for (const orbAcc of orbAccounts) {
        const orb = getOrbRow(db, orbAcc.orb_id!);
        if (orb.sector_mode !== "live") continue;

        try {
          let balance = 0n;
          if (tokenAddress && tokenAddress.toLowerCase() !== NATIVE_ZERO_ADDR) {
            const balHex = await rpcCall<string>(
              rpcUrl,
              "eth_call",
              [
                {
                  to: tokenAddress,
                  data: encodeErc20BalanceOf(toHex(orbAcc.address)),
                },
                "latest",
              ],
              fetchImpl,
            );
            balance = BigInt(balHex && balHex !== "0x" ? balHex : "0x0");
          } else {
            const balHex = await rpcCall<string>(
              rpcUrl,
              "eth_getBalance",
              [orbAcc.address, "latest"],
              fetchImpl,
            );
            const rawBal = BigInt(balHex);
            const gasPriceHex = await rpcCall<string>(rpcUrl, "eth_gasPrice", [], fetchImpl);
            const gasReserve = (BigInt(gasPriceHex) * 2n || 2_000_000_000n) * 21_000n;
            balance = rawBal > gasReserve ? rawBal - gasReserve : 0n;
          }

          if (balance <= 0n) continue;

          const transferId = randomUUID();
          const asset = assetId;

          const { txHash, feeWei, l1FeeWei } = await executeOnChainTransfer({
            db,
            walletAccountId: orbAcc.id,
            transferId,
            engine,
            from: toAccountRef(orbAcc),
            to: destHex,
            chain: input.chain,
            amount: balance,
            tokenAddress,
            rpcUrl,
            receiptTimeoutMs: input.receiptTimeoutMs,
            pollIntervalMs: input.pollIntervalMs,
            onRevertedFee: (fee) =>
              postRevertedFeeEntry(db, {
                sectorId: orb.sector_id,
                orbId: orb.id,
                transferId,
                chain: input.chain,
                feeWei: fee,
                at: now,
              }),
            fetchImpl,
          });

          postTransferEntry(db, {
            sectorId: orb.sector_id,
            orbId: orb.id,
            transferId,
            kind: "withdrawal",
            money: { amount: (-balance).toString(), asset, decimals },
            counterAccount: accounts.external,
            fee: feeMoney(input.chain, feeWei),
            at: now,
          });

          swept.push({
            transferId,
            txHash,
            chain: input.chain,
            asset,
            amount: balance.toString(),
            decimals,
            fromAddress: orbAcc.address,
            toAddress: destHex,
            feeWei: feeWei.toString(),
            l1FeeWei: l1FeeWei.toString(),
          });
          transferIds.push(transferId);
          results.push({ orbId: orb.id, txHash });
        } catch (err) {
          results.push({
            orbId: orb.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return { swept, transferIds, results };
    },

    /**
     * Withdraw from a treasury wallet (or specific orb) to an allowlisted mature external address.
     * Refuses if destination is not in allowlist or added < 24h ago.
     */
    async withdraw(input: {
      treasuryAccountId: string;
      orbId?: number;
      toAddress: string;
      asset: string;
      amount: string;
      amountUnits?: "base" | "human";
      decimals?: number;
      chain: Caip2;
      tokenAddress?: Hex;
      transferId?: string;
      receiptTimeoutMs?: number;
      pollIntervalMs?: number;
      now?: number;
    }): Promise<TransferResult> {
      const db = requireDb();
      const now = input.now ?? Date.now();
      const check = isAllowlistedAndMature(
        db,
        input.treasuryAccountId,
        input.chain,
        input.toAddress,
        now,
      );
      if (!check.ok) {
        throw new Refusal(400, check.reason ?? "destination address not allowlisted or mature");
      }

      let fromAcc: WalletAccountRow;
      let orb: OrbRow | null = null;
      if (input.orbId !== undefined) {
        orb = getOrbRow(db, input.orbId);
        assertLiveOrb(orb);
        fromAcc = getOrbWalletAccount(db, input.orbId, input.treasuryAccountId);
      } else {
        fromAcc = getTreasuryWalletAccount(db, input.treasuryAccountId);
      }

      const engine = await deps.getEngineForTreasury(input.treasuryAccountId);
      const rpcUrl = getChainRpcUrl(db, input.chain);
      const { token: tokenAddress, id: assetId } = resolveChainAsset(input.chain, input.asset, input.tokenAddress);
      const decimals = await resolveTokenDecimals(
        rpcUrl,
        tokenAddress,
        input.decimals,
        deps.fetchImpl,
      );
      const amountBigInt = parseTransferAmount(input.amount, decimals, input.amountUnits);
      const destHex = normalizeAddress(input.toAddress);
      const transferId = input.transferId ?? randomUUID();

      const { txHash, feeWei, l1FeeWei } = await executeOnChainTransfer({
        db,
        walletAccountId: fromAcc.id,
        transferId,
        engine,
        from: toAccountRef(fromAcc),
        to: destHex,
        chain: input.chain,
        amount: amountBigInt,
        tokenAddress,
        rpcUrl,
        receiptTimeoutMs: input.receiptTimeoutMs,
        pollIntervalMs: input.pollIntervalMs,
        onRevertedFee: orb
          ? (fee) =>
              postRevertedFeeEntry(db, {
                sectorId: orb.sector_id,
                orbId: orb.id,
                transferId,
                chain: input.chain,
                feeWei: fee,
                at: now,
              })
          : undefined,
        fetchImpl: deps.fetchImpl,
      });

      if (orb) {
        postTransferEntry(db, {
          sectorId: orb.sector_id,
          orbId: orb.id,
          transferId,
          kind: "withdrawal",
          money: { amount: (-amountBigInt).toString(), asset: assetId, decimals },
          counterAccount: accounts.external,
          fee: feeMoney(input.chain, feeWei),
          at: now,
        });
      }

      return {
        transferId,
        txHash,
        chain: input.chain,
        asset: input.asset,
        amount: amountBigInt.toString(),
        decimals,
        fromAddress: fromAcc.address,
        toAddress: destHex,
        feeWei: feeWei.toString(),
        l1FeeWei: l1FeeWei.toString(),
      };
    },

    /**
     * Move money between two live wallet orbs.
     * Refuses if either orb is paper (`tools/transfer.mdx` rule 2).
     * Posts `transfer` on BOTH orbs with one shared `transfer:<id>` so neither orb's
     * contributed/withdrawn (`external`) money changes (`reconciliation.mdx` Rule 7).
     */
    async transferBetweenOrbs(input: {
      fromOrbId: number;
      toOrbId: number;
      asset: string;
      amount: string;
      amountUnits?: "base" | "human";
      decimals?: number;
      chain: Caip2;
      tokenAddress?: Hex;
      transferId?: string;
      receiptTimeoutMs?: number;
      pollIntervalMs?: number;
      now?: number;
    }): Promise<TransferResult> {
      const db = requireDb();
      if (input.fromOrbId === input.toOrbId) {
        throw new Refusal(400, "cannot transfer from an orb to itself");
      }
      const fromOrb = getOrbRow(db, input.fromOrbId);
      const toOrb = getOrbRow(db, input.toOrbId);
      assertLiveOrb(fromOrb);
      assertLiveOrb(toOrb);
      if (fromOrb.sector_id !== toOrb.sector_id) {
        throw new Refusal(400, "orb-to-orb transfer must stay within one sector");
      }

      const fromAcc = getOrbWalletAccount(db, input.fromOrbId);
      const toAcc = getOrbWalletAccount(db, input.toOrbId);
      const engine = await deps.getEngineForTreasury(fromAcc.treasury_account_id);
      const rpcUrl = getChainRpcUrl(db, input.chain);
      const { token: tokenAddress, id: assetId } = resolveChainAsset(input.chain, input.asset, input.tokenAddress);
      const decimals = await resolveTokenDecimals(
        rpcUrl,
        tokenAddress,
        input.decimals,
        deps.fetchImpl,
      );
      const amountBigInt = parseTransferAmount(input.amount, decimals, input.amountUnits);
      const transferId = input.transferId ?? randomUUID();
      const now = input.now ?? Date.now();

      const { txHash, feeWei, l1FeeWei } = await executeOnChainTransfer({
        db,
        walletAccountId: fromAcc.id,
        transferId,
        engine,
        from: toAccountRef(fromAcc),
        to: toHex(toAcc.address),
        chain: input.chain,
        amount: amountBigInt,
        tokenAddress,
        rpcUrl,
        receiptTimeoutMs: input.receiptTimeoutMs,
        pollIntervalMs: input.pollIntervalMs,
        onRevertedFee: (fee) =>
          postRevertedFeeEntry(db, {
            sectorId: fromOrb.sector_id,
            orbId: fromOrb.id,
            transferId,
            chain: input.chain,
            feeWei: fee,
            at: now,
          }),
        fetchImpl: deps.fetchImpl,
      });

      // Post balanced `transfer` entries on BOTH orbs with the SAME transferId.
      // Neither orb touches `accounts.external` (contributed/withdrawn stays untouched!).
      postTransferEntry(db, {
        sectorId: fromOrb.sector_id,
        orbId: fromOrb.id,
        transferId,
        kind: "transfer",
        money: { amount: (-amountBigInt).toString(), asset: assetId, decimals },
        counterAccount: accounts.transfer,
        fee: feeMoney(input.chain, feeWei),
        at: now,
      });

      postTransferEntry(db, {
        sectorId: toOrb.sector_id,
        orbId: toOrb.id,
        transferId,
        kind: "transfer",
        money: { amount: amountBigInt.toString(), asset: assetId, decimals },
        counterAccount: accounts.transfer,
        at: now,
      });

      return {
        transferId,
        txHash,
        chain: input.chain,
        asset: input.asset,
        amount: amountBigInt.toString(),
        decimals,
        fromAddress: fromAcc.address,
        toAddress: toAcc.address,
        feeWei: feeWei.toString(),
        l1FeeWei: l1FeeWei.toString(),
      };
    },
  };
}

export type TreasuryTransferService = ReturnType<typeof createTreasuryTransferService>;
