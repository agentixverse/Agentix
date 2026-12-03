/**
 * Host SQLite implementation of `@agentix/wallet`'s `WalletStore` and `WalletBooks` ports (12.3k M1).
 *
 * One file owns the SQL for `orb_addresses`, `address_networks`, `wallet_allowlist`, and `wallet_sends`
 * used by `createOrbAddress`, `addNetwork`, `balances`, `depositAddress`, `transfer`, and `recover`.
 */
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_CHAINS,
  isSettledSendState,
  type AccountType,
  type AddressNetworkRecord,
  type AllowlistRecord,
  type Caip2,
  type Family,
  type NetworkAddedBy,
  type NetworkInfo,
  type OrbAddressRecord,
  type OrbInfo,
  type WalletBooks,
  type WalletSendRecord,
  type WalletSendState,
  type WalletStore,
} from "@agentix/wallet";
import { sqlList } from "@agentix/kernel";
import { WALLET_SEND_PENDING } from "../lifecycle/machines";
import { Refusal } from "../tradespace/errors";
import { accounts, post, postedSeq, postGasBurned, type Leg } from "../trading/books";
import { append } from "../trading/journal";

type OrbRow = {
  id: number;
  sector_id: number;
  name: string;
  state: string;
  sector_mode: string;
};

type OrbAddressRow = {
  id: string;
  sector_id: number;
  orb_id: number | null;
  chain_type: string;
  engine_connection_id: string;
  engine_ref: string;
  address: string;
  account_type: string;
  provisioning_id: string | null;
  created_at: number;
  released_at: number | null;
};

type AddressNetworkRow = {
  address_id: string;
  network: string;
  gas_reserve: string | null;
  added_by: string;
  added_at: number;
};

type ChainRow = {
  caip2: string;
  name: string;
  nodes: string;
  native: string;
  explorer: string;
};

type AllowlistRow = {
  sector_id: number;
  chain: string;
  address: string;
  label: string;
  added_at: number;
};

type WalletSendRow = {
  id: string;
  action_id: string;
  seq: number;
  address_id: string;
  chain: string;
  intent_hash: string;
  handle_kind: string | null;
  handle_id: string | null;
  signed_bytes: string | null;
  tx_hash: string | null;
  state: string;
  fee_wei: string | null;
  l1_fee_wei: string | null;
};

function toFamily(s: string): Family {
  return s === "solana" ? "solana" : "eip155";
}

function toAccountType(s: string): AccountType {
  if (s === "smart-4337" || s === "eip7702") return s;
  return "eoa";
}

function toAddedBy(s: string): NetworkAddedBy {
  if (s === "owner" || s === "thread") return s;
  return "agentix";
}

function toCaip2(s: string): Caip2 {
  if (s.startsWith("solana:")) return `solana:${s.slice("solana:".length)}`;
  return `eip155:${s.replace(/^eip155:/, "")}`;
}

function toSendState(s: string): WalletSendState {
  if (s === "signing" || s === "submitted" || s === "confirmed" || s === "reverted" || s === "failed") return s;
  return "reserved";
}

function toHandleKind(s: string): "tx" | "userOp" {
  return s === "userOp" ? "userOp" : "tx";
}

function toOrbAddressRecord(r: OrbAddressRow): OrbAddressRecord {
  return {
    id: r.id,
    sectorId: r.sector_id,
    orbId: r.orb_id,
    chainType: toFamily(r.chain_type),
    engineConnectionId: r.engine_connection_id,
    engineRef: r.engine_ref,
    address: r.address,
    accountType: toAccountType(r.account_type),
    provisioningId: r.provisioning_id,
    createdAt: r.created_at,
    releasedAt: r.released_at,
  };
}

function toAddressNetworkRecord(r: AddressNetworkRow): AddressNetworkRecord {
  return {
    addressId: r.address_id,
    network: toCaip2(r.network),
    gasReserve: r.gas_reserve ? BigInt(r.gas_reserve) : 0n,
    addedBy: toAddedBy(r.added_by),
    addedAt: r.added_at,
  };
}

function toWalletSendRecord(r: WalletSendRow): WalletSendRecord {
  return {
    id: r.id,
    actionId: r.action_id,
    addressId: r.address_id,
    network: toCaip2(r.chain),
    intentHash: r.intent_hash,
    ...(r.handle_kind ? { handleKind: toHandleKind(r.handle_kind) } : {}),
    ...(r.handle_id ? { handleId: r.handle_id } : {}),
    ...(r.signed_bytes ? { signedBytes: r.signed_bytes } : {}),
    ...(r.tx_hash ? { txHash: r.tx_hash } : {}),
    state: toSendState(r.state),
    ...(r.fee_wei !== null ? { feeWei: BigInt(r.fee_wei) } : {}),
    ...(r.l1_fee_wei !== null ? { l1FeeWei: BigInt(r.l1_fee_wei) } : {}),
  };
}

export function createSqliteWalletStore(
  getDb: () => Database | null,
  fetchImpl?: typeof fetch,
): WalletStore {
  const requireDb = (): Database => {
    const d = getDb();
    if (!d) throw new Refusal(503, "database is not open");
    return d;
  };

  return {
    findOrb(orbId: number): OrbInfo | null {
      const row = requireDb()
        .query<OrbRow, [number]>(
          `SELECT o.id, o.sector_id, o.name, o.state, s.mode AS sector_mode
           FROM orbs o JOIN sectors s ON s.id = o.sector_id
           WHERE o.id = ?`,
        )
        .get(orbId);
      if (!row) return null;
      return {
        id: row.id,
        sectorId: row.sector_id,
        name: row.name,
        state: row.state,
        sectorMode: row.sector_mode === "paper" ? "paper" : "live",
      };
    },

    findAddress(addressId: string): OrbAddressRecord | null {
      const row = requireDb()
        .query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE id = ?")
        .get(addressId);
      return row ? toOrbAddressRecord(row) : null;
    },

    findLiveOrbAddress(orbId: number, chainType: Family): OrbAddressRecord | null {
      const row = requireDb()
        .query<OrbAddressRow, [number, string]>(
          "SELECT * FROM orb_addresses WHERE orb_id = ? AND chain_type = ? AND released_at IS NULL",
        )
        .get(orbId, chainType);
      return row ? toOrbAddressRecord(row) : null;
    },

    insertAddress(input): OrbAddressRecord {
      const d = requireDb();
      const existing = d
        .query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE provisioning_id = ?")
        .get(input.provisioningId);
      if (existing) {
        if (existing.orb_id === null && input.orbId !== null) {
          d.query("UPDATE orb_addresses SET orb_id = ? WHERE id = ?").run(input.orbId, existing.id);
          return toOrbAddressRecord(
            d.query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE id = ?").get(existing.id)!,
          );
        }
        return toOrbAddressRecord(existing);
      }
      d.query(
        `INSERT INTO orb_addresses
          (id, sector_id, orb_id, chain_type, engine_connection_id, engine_ref, address, account_type, provisioning_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.sectorId,
        input.orbId,
        input.chainType,
        input.engineConnectionId,
        input.engineRef,
        input.address,
        input.accountType,
        input.provisioningId,
        input.createdAt,
      );
      return toOrbAddressRecord(
        d.query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE id = ?").get(input.id)!,
      );
    },

    findAddressNetwork(addressId: string, network: Caip2): AddressNetworkRecord | null {
      const row = requireDb()
        .query<AddressNetworkRow, [string, string]>(
          "SELECT * FROM address_networks WHERE address_id = ? AND network = ?",
        )
        .get(addressId, network);
      return row ? toAddressNetworkRecord(row) : null;
    },

    listAddressNetworks(addressId: string): AddressNetworkRecord[] {
      return requireDb()
        .query<AddressNetworkRow, [string]>(
          "SELECT * FROM address_networks WHERE address_id = ? ORDER BY added_at",
        )
        .all(addressId)
        .map(toAddressNetworkRecord);
    },

    upsertAddressNetwork(input): AddressNetworkRecord {
      const d = requireDb();
      d.query(
        `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(address_id, network) DO UPDATE SET
           gas_reserve = excluded.gas_reserve`,
      ).run(
        input.addressId,
        input.network,
        input.gasReserve.toString(),
        input.addedBy,
        input.addedAt,
      );
      return toAddressNetworkRecord(
        d
          .query<AddressNetworkRow, [string, string]>(
            "SELECT * FROM address_networks WHERE address_id = ? AND network = ?",
          )
          .get(input.addressId, input.network)!,
      );
    },

    findNetwork(network: Caip2): NetworkInfo | null {
      const d = requireDb();
      const row = d.query<ChainRow, [string]>("SELECT * FROM chains WHERE caip2 = ?").get(network);
      if (row) {
        const nodes = JSON.parse(row.nodes) as string[];
        const rpcUrl = nodes[0];
        if (!rpcUrl) return null;
        const chainType: Family = network.startsWith("solana:") ? "solana" : "eip155";
        return {
          network,
          chainType,
          node: { url: rpcUrl, ...(fetchImpl ? { fetch: fetchImpl } : {}) },
          nativeCurrency: {
            name: row.name,
            symbol: row.native,
            decimals: chainType === "solana" ? 9 : 18,
          },
          explorerUrl: row.explorer || undefined,
        };
      }
      const fallback = DEFAULT_CHAINS.find((c) => c.caip2 === network);
      if (!fallback || !fallback.rpcUrls[0]) return null;
      return {
        network,
        chainType: "eip155",
        node: { url: fallback.rpcUrls[0], ...(fetchImpl ? { fetch: fetchImpl } : {}) },
        nativeCurrency: { name: fallback.name, symbol: fallback.nativeCurrency.symbol, decimals: 18 },
        explorerUrl: fallback.explorerUrl || undefined,
      };
    },

    findAllowlist(sectorId: number, network: Caip2, normalizedAddress: string): AllowlistRecord | null {
      const row = requireDb()
        .query<AllowlistRow, [number, string, string]>(
          "SELECT * FROM wallet_allowlist WHERE sector_id = ? AND chain = ? AND LOWER(address) = LOWER(?)",
        )
        .get(sectorId, network, normalizedAddress);
      if (!row) return null;
      return {
        sectorId: row.sector_id,
        network: toCaip2(row.chain),
        address: row.address,
        label: row.label,
        addedAt: row.added_at,
      };
    },

    reserveTransfer(input): { send: WalletSendRecord; created: boolean } {
      const d = requireDb();
      const existing = d
        .query<WalletSendRow, [string]>("SELECT * FROM wallet_sends WHERE intent_hash = ?")
        .get(input.intentHash);
      if (existing) {
        return { send: toWalletSendRecord(existing), created: false };
      }
      const id = `ws_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const now = Date.now();
      const seqRow = d
        .query<{ max_seq: number | null }, [string]>(
          "SELECT MAX(seq) AS max_seq FROM wallet_sends WHERE action_id = ?",
        )
        .get(input.actionId);
      const seq = (seqRow?.max_seq ?? 0) + 1;
      d.query(
        `INSERT INTO wallet_sends
          (id, action_id, seq, address_id, chain, intent_hash, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
      ).run(id, input.actionId, seq, input.addressId, input.network, input.intentHash, now, now);
      return {
        send: toWalletSendRecord(
          d.query<WalletSendRow, [string]>("SELECT * FROM wallet_sends WHERE id = ?").get(id)!,
        ),
        created: true,
      };
    },

    updateSend(id: string, patch: Partial<WalletSendRecord>): void {
      const d = requireDb();
      const sets: string[] = ["updated_at = ?"];
      const vals: (string | number | null)[] = [Date.now()];
      if (patch.state !== undefined) {
        sets.push("state = ?");
        vals.push(patch.state);
      }
      if (patch.handleKind !== undefined) {
        sets.push("handle_kind = ?");
        vals.push(patch.handleKind);
      }
      if (patch.handleId !== undefined) {
        sets.push("handle_id = ?");
        vals.push(patch.handleId);
      }
      if (patch.signedBytes !== undefined) {
        sets.push("signed_bytes = ?");
        vals.push(patch.signedBytes);
      }
      if (patch.txHash !== undefined) {
        sets.push("tx_hash = ?");
        vals.push(patch.txHash);
      }
      if (patch.feeWei !== undefined) {
        sets.push("fee_wei = ?");
        vals.push(patch.feeWei.toString());
      }
      if (patch.l1FeeWei !== undefined) {
        sets.push("l1_fee_wei = ?");
        vals.push(patch.l1FeeWei.toString());
      }
      vals.push(id);
      d.query(`UPDATE wallet_sends SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    },

    settleSend(id: string, patch: Partial<WalletSendRecord>): boolean {
      const d = requireDb();
      return d.transaction(() => {
        const cur = d
          .query<{ state: string }, [string]>("SELECT state FROM wallet_sends WHERE id = ?")
          .get(id);
        if (!cur || isSettledSendState(toSendState(cur.state))) return false;
        const sets: string[] = ["updated_at = ?"];
        const vals: (string | number | null)[] = [Date.now()];
        if (patch.state !== undefined) {
          sets.push("state = ?");
          vals.push(patch.state);
        }
        if (patch.txHash !== undefined) {
          sets.push("tx_hash = ?");
          vals.push(patch.txHash);
        }
        if (patch.feeWei !== undefined) {
          sets.push("fee_wei = ?");
          vals.push(patch.feeWei.toString());
        }
        if (patch.l1FeeWei !== undefined) {
          sets.push("l1_fee_wei = ?");
          vals.push(patch.l1FeeWei.toString());
        }
        vals.push(id);
        d.query(`UPDATE wallet_sends SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
        return true;
      }).immediate();
    },

    listUnsettledSends(): WalletSendRecord[] {
      return requireDb()
        .query<WalletSendRow, []>(
          `SELECT * FROM wallet_sends WHERE state IN ${sqlList(WALLET_SEND_PENDING)} ORDER BY created_at`,
        )
        .all()
        .map(toWalletSendRecord);
    },
  };
}

export function createHostWalletBooks(getDb: () => Database | null): WalletBooks {
  const requireDb = (): Database => {
    const d = getDb();
    if (!d) throw new Refusal(503, "database is not open");
    return d;
  };

  return {
    postTransfer(input): number {
      const d = requireDb();
      const entryName = `transfer:${input.transferId}`;
      return d.transaction(() => {
        const already = postedSeq(d, entryName, input.orbId);
        if (already !== null) return already;

        const counter = input.counterAccount === "transfer" ? accounts.transfer : accounts.external;
        const legs: Leg[] = [
          {
            account: accounts.asset(input.asset),
            money: { asset: input.asset, decimals: input.decimals, amount: input.amount.toString() },
          },
          {
            account: counter,
            money: { asset: input.asset, decimals: input.decimals, amount: (-input.amount).toString() },
          },
        ];
        if (input.fee && input.fee.amount > 0n) {
          legs.push(
            {
              account: accounts.fees,
              money: { asset: input.fee.asset, decimals: input.fee.decimals, amount: input.fee.amount.toString() },
            },
            {
              account: accounts.asset(input.fee.asset),
              money: { asset: input.fee.asset, decimals: input.fee.decimals, amount: (-input.fee.amount).toString() },
            },
          );
        }

        const seq = append(d, {
          sector_id: input.sectorId,
          mission_id: null,
          type: "reconcile.posted",
          by: { kind: "user" },
          content: {
            orb_id: input.orbId,
            line: `${input.kind} ${input.amount.toString()} ${input.asset} (${entryName})`,
          },
          at: input.at,
        });
        post(d, { sectorId: input.sectorId, orbId: input.orbId, seq, entry: entryName, legs });
        return seq;
      }).immediate();
    },

    postGasBurned(input): number | null {
      const d = requireDb();
      return postGasBurned(d, {
        sectorId: input.sectorId,
        orbId: input.orbId,
        entry: input.entry,
        asset: input.asset,
        decimals: input.decimals,
        feeWei: input.fee,
        at: input.at,
      });
    },
  };
}
