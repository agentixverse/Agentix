/**
 * Host Allowlist & Transfer Facade (12.3k M1).
 *
 * Delegates all on-chain transfer execution, allowlist maturity checks, and books posting
 * to `@agentix/wallet`'s `transfer()` via `createSqliteWalletStore` and `createHostWalletBooks`.
 */
import type { Database } from "bun:sqlite";
import {
  ALLOWLIST_WAIT_MS,
  chainTypeOf,
  checksumAddress,
  DEFAULT_CHAINS,
  transfer,
  WalletCallRefused,
  type Caip2,
  type ChainAsset,
  type EngineSession,
  type Hex,
} from "@agentix/wallet";
import { Refusal } from "../tradespace/errors";
import { sharedAccountNonceQueue } from "./sign-handler";
import { createHostWalletBooks, createSqliteWalletStore } from "./wallet-store";

export const ALLOWLIST_COOLING_OFF_MS = ALLOWLIST_WAIT_MS;

export interface AllowlistEntry {
  sectorId: number;
  chain: string;
  address: string;
  label: string;
  addedAt: number;
  maturesAt: number;
  matureAt: number;
  mature: boolean;
}

export interface AllowlistCheckResult {
  allowed: boolean;
  reason?: string;
  maturesAt?: number;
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

type AllowlistRow = {
  sector_id: number;
  chain: string;
  address: string;
  label: string;
  added_at: number;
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
    sectorId: row.sector_id,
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
  sectorId: number,
  now = Date.now(),
): AllowlistEntry[] {
  const rows = db
    .query<AllowlistRow, [number]>(
      "SELECT sector_id, chain, address, label, added_at FROM wallet_allowlist WHERE sector_id = ? ORDER BY added_at",
    )
    .all(sectorId);
  return rows.map((r) => toAllowlistEntry(r, now));
}

export function addAllowlistAddress(
  db: Database,
  sectorId: number,
  input: { chain: string; address: string; label: string; now?: number },
): AllowlistEntry {
  const normalized = normalizeAddress(input.address);
  const now = input.now ?? Date.now();
  const existing = db
    .query<AllowlistRow, [number, string, string]>(
      "SELECT sector_id, chain, address, label, added_at FROM wallet_allowlist WHERE sector_id = ? AND chain = ? AND LOWER(address) = LOWER(?)",
    )
    .get(sectorId, input.chain, normalized);
  if (existing) {
    return toAllowlistEntry(existing, now);
  }
  db.query(
    `INSERT INTO wallet_allowlist (sector_id, chain, address, label, added_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(sectorId, input.chain, normalized, input.label, now);
  return {
    sectorId,
    chain: input.chain,
    address: normalized,
    label: input.label,
    addedAt: now,
    maturesAt: now + ALLOWLIST_COOLING_OFF_MS,
    matureAt: now + ALLOWLIST_COOLING_OFF_MS,
    mature: false,
  };
}

export function removeAllowlistAddress(
  db: Database,
  sectorId: number,
  chain: string,
  address: string,
): { removed: boolean } {
  const normalized = normalizeAddress(address);
  const res = db
    .query("DELETE FROM wallet_allowlist WHERE sector_id = ? AND chain = ? AND LOWER(address) = LOWER(?)")
    .run(sectorId, chain, normalized);
  return { removed: res.changes > 0 };
}

export function isAllowlistedAndMature(
  db: Database,
  sectorId: number,
  chain: string,
  address: string,
  now = Date.now(),
): AllowlistCheckResult {
  let normalized: Hex;
  try {
    normalized = normalizeAddress(address);
  } catch {
    return { allowed: false, reason: `invalid destination address "${address}"` };
  }
  const row = db
    .query<AllowlistRow, [number, string, string]>(
      "SELECT sector_id, chain, address, label, added_at FROM wallet_allowlist WHERE sector_id = ? AND chain = ? AND LOWER(address) = LOWER(?)",
    )
    .get(sectorId, chain, normalized);
  if (!row) {
    return { allowed: false, reason: `address ${normalized} is not in the allowlist for ${chain}` };
  }
  const maturesAt = row.added_at + ALLOWLIST_COOLING_OFF_MS;
  if (now < maturesAt) {
    return {
      allowed: false,
      reason: `allowlisted address ${normalized} is still in its 24-hour waiting period (matures at ${new Date(maturesAt).toISOString()})`,
      maturesAt,
    };
  }
  return { allowed: true, maturesAt };
}

const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Turns a transfer's asset argument into the books' name on this chain:
 * `native:<chain>` for the chain's gas coin, `erc20:<chain>:<checksummed>` for an ERC-20.
 */
export function resolveChainAsset(
  chain: Caip2,
  asset: string,
  tokenAddress?: string,
  nativeSymbol?: string,
): { id: string; token?: Hex } {
  const trimmed = asset.trim();
  const nativeId = `native:${chain}`;
  const sym = nativeSymbol ?? DEFAULT_CHAINS.find((c) => c.caip2 === chain)?.nativeCurrency.symbol;
  if (trimmed === nativeId || (sym && trimmed.toUpperCase() === sym.toUpperCase())) {
    return { id: nativeId };
  }
  if (tokenAddress) {
    if (!EVM_ADDR_RE.test(tokenAddress.trim())) {
      throw new Refusal(400, `asset "${asset}" is not one this chain can name`);
    }
    const addr = checksumAddress(tokenAddress.trim() as Hex);
    return { id: `erc20:${chain}:${addr}`, token: addr };
  }
  const fullPrefix = `erc20:${chain}:`;
  if (trimmed.startsWith(fullPrefix)) {
    const raw = trimmed.slice(fullPrefix.length);
    if (EVM_ADDR_RE.test(raw)) {
      const addr = checksumAddress(raw as Hex);
      return { id: `erc20:${chain}:${addr}`, token: addr };
    }
  } else if (trimmed.startsWith("erc20:")) {
    const raw = trimmed.slice("erc20:".length);
    if (EVM_ADDR_RE.test(raw)) {
      const addr = checksumAddress(raw as Hex);
      return { id: `erc20:${chain}:${addr}`, token: addr };
    }
  } else if (EVM_ADDR_RE.test(trimmed)) {
    const addr = checksumAddress(trimmed as Hex);
    return { id: `erc20:${chain}:${addr}`, token: addr };
  }
  throw new Refusal(400, `asset "${asset}" is not one this chain can name`);
}

function parseHumanAmount(human: string, decimals: number): bigint {
  const trimmed = human.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Refusal(400, `invalid human amount "${human}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  if (frac.length > decimals) {
    throw new Refusal(400, `amount "${human}" has more than ${decimals} decimal places`);
  }
  return BigInt((whole ?? "0") + frac.padEnd(decimals, "0"));
}

function wrapWalletError(err: unknown): never {
  if (err instanceof WalletCallRefused) {
    const status: 400 | 404 | 409 | 503 = err.settled
      ? 503
      : err.status === 404
        ? 404
        : err.status === 409
          ? 409
          : err.status === 503
            ? 503
            : 400;
    throw new Refusal(status, err.message, err.settled ? { settled: err.settled } : undefined);
  }
  throw err;
}

export interface TransferServiceDeps {
  db: () => Database | null;
  getEngineForConnection: (engineConnectionId: string) => Promise<EngineSession>;
  fetchImpl?: typeof fetch;
}

export function createTreasuryTransferService(deps: TransferServiceDeps) {
  const store = createSqliteWalletStore(deps.db, deps.fetchImpl);
  const books = createHostWalletBooks(deps.db);
  const walletDeps = {
    store,
    books,
    getEngine: deps.getEngineForConnection,
    nonceQueue: sharedAccountNonceQueue,
  };

  const requireDb = (): Database => {
    const d = deps.db();
    if (!d) throw new Refusal(503, "database is not open");
    return d;
  };

  async function parseAmountAndAsset(input: {
    chain: Caip2;
    asset: string;
    tokenAddress?: string;
    amount: string;
    amountUnits?: "base" | "human";
    decimals?: number;
  }): Promise<{ asset: ChainAsset; amount: bigint; decimals: number }> {
    const net = store.findNetwork(input.chain);
    const resolved = resolveChainAsset(input.chain, input.asset, input.tokenAddress, net?.nativeCurrency.symbol);
    const chainAsset: ChainAsset = resolved.token
      ? { kind: "token", network: input.chain, address: resolved.token }
      : { kind: "native", network: input.chain };
    let decimals = input.decimals;
    if (decimals === undefined) {
      if (chainAsset.kind === "native") {
        decimals = net?.nativeCurrency.decimals ?? 18;
      } else if (net) {
        decimals = await chainTypeOf(input.chain).decimalsOf({ node: net.node, asset: chainAsset });
      } else {
        decimals = 18;
      }
    }
    const amount =
      input.amountUnits === "human"
        ? parseHumanAmount(input.amount, decimals)
        : BigInt(input.amount);
    return { asset: chainAsset, amount, decimals };
  }

  return {
    listAllowlist: (sectorId: number, now?: number) => listAllowlistAddresses(requireDb(), sectorId, now),
    addAllowlist: (sectorId: number, input: { chain: string; address: string; label: string; now?: number }) =>
      addAllowlistAddress(requireDb(), sectorId, input),
    removeAllowlist: (sectorId: number, chain: string, address: string) =>
      removeAllowlistAddress(requireDb(), sectorId, chain, address),
    isAllowlistedAndMature: (sectorId: number, chain: string, address: string, now?: number) =>
      isAllowlistedAndMature(requireDb(), sectorId, chain, address, now),

    async withdraw(input: {
      sectorId: number;
      orbId: number;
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
      const chainType = input.chain.startsWith("solana:") ? "solana" : "eip155";
      const fromAddr = store.findLiveOrbAddress(input.orbId, chainType);
      if (!fromAddr) throw new Refusal(404, `orb ${input.orbId} has no ${chainType} address`);
      const { asset, amount, decimals } = await parseAmountAndAsset(input);
      try {
        const res = await transfer(walletDeps, {
          transferId: input.transferId,
          sectorId: input.sectorId,
          from: { addressId: fromAddr.id },
          to: { external: input.toAddress },
          network: input.chain,
          asset,
          amount,
          decimals,
          receiptTimeoutMs: input.receiptTimeoutMs,
          pollIntervalMs: input.pollIntervalMs,
          now: input.now,
        });
        return {
          transferId: res.transferId,
          txHash: toHex(res.txHash),
          chain: res.network,
          asset: res.asset,
          amount: res.amount.toString(),
          decimals: res.decimals,
          fromAddress: res.fromAddress,
          toAddress: res.toAddress,
          feeWei: res.feeWei.toString(),
          l1FeeWei: res.l1FeeWei.toString(),
        };
      } catch (err) {
        wrapWalletError(err);
      }
    },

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
      const fromOrb = store.findOrb(input.fromOrbId);
      if (!fromOrb) throw new Refusal(404, `orb ${input.fromOrbId} not found`);
      const toOrb = store.findOrb(input.toOrbId);
      if (!toOrb) throw new Refusal(404, `orb ${input.toOrbId} not found`);
      if (fromOrb.sectorMode === "paper" || toOrb.sectorMode === "paper") {
        throw new Refusal(400, "paper orb refuses transfer");
      }
      if (fromOrb.sectorId !== toOrb.sectorId) {
        throw new Refusal(400, "orb-to-orb transfer requires both orbs in the same sector");
      }
      const chainType = input.chain.startsWith("solana:") ? "solana" : "eip155";
      const fromAddr = store.findLiveOrbAddress(input.fromOrbId, chainType);
      if (!fromAddr) throw new Refusal(404, `orb ${input.fromOrbId} has no ${chainType} address`);
      const toAddr = store.findLiveOrbAddress(input.toOrbId, chainType);
      if (!toAddr) throw new Refusal(404, `orb ${input.toOrbId} has no ${chainType} address`);
      const { asset, amount, decimals } = await parseAmountAndAsset(input);
      try {
        const res = await transfer(walletDeps, {
          transferId: input.transferId,
          sectorId: fromOrb.sectorId,
          from: { addressId: fromAddr.id },
          to: { addressId: toAddr.id },
          network: input.chain,
          asset,
          amount,
          decimals,
          receiptTimeoutMs: input.receiptTimeoutMs,
          pollIntervalMs: input.pollIntervalMs,
          now: input.now,
        });
        return {
          transferId: res.transferId,
          txHash: toHex(res.txHash),
          chain: res.network,
          asset: res.asset,
          amount: res.amount.toString(),
          decimals: res.decimals,
          fromAddress: res.fromAddress,
          toAddress: res.toAddress,
          feeWei: res.feeWei.toString(),
          l1FeeWei: res.l1FeeWei.toString(),
        };
      } catch (err) {
        wrapWalletError(err);
      }
    },
  };
}
