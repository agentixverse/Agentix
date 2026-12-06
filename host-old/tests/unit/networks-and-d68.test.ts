import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createInvocationRegistry, type Caip2 } from "@agentix/wallet";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { closeReview, issueView } from "../../src/reflex/adjustments";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { createSector } from "../../src/tradespace/sectors";
import { readActionLimits } from "../../src/trading/chain-limits";
import { createTrading } from "../../src/trading/trading";
import { createHostSignHandler } from "../../src/wallet/sign-handler";
import { createTreasuryService } from "../../src/wallet/treasury-service";

const ORB_ADDR = "0x1111111111111111111111111111111111111111" as const;

describe("12.3k-networks-host M1: adding a network (owner + thread EIP-3085 proposal)", () => {
  test("wallet_addEthereumChain raises one deduped issue + 4001; approving adds network and passes 4100; cross-sector gets 404; mismatched chainId gets 400", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-net-m1-"));
    const db = openDatabase(join(dir, "host.sqlite"));
    migrate(db, MIGRATIONS);
    try {
      const now = Date.now();
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });

      const { sector: sec1 } = createSector(db, { command_id: "cmd-net-s1", name: "Live 1", mode: "live" });
      const { sector: sec2 } = createSector(db, { command_id: "cmd-net-s2", name: "Live 2", mode: "live" });

      let mockChainIdHex = "0x2105"; // 8453 (Base)
      const stubFetch = (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: mockChainIdHex });
        }
        if (body.method === "eth_simulateV1") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: [{ calls: [{ status: "0x1", logs: [] }] }] });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x0" });
      }) as unknown as typeof fetch;

      const treasury = createTreasuryService({ db: () => db, systemSecrets, fetchImpl: stubFetch });
      const conn = await treasury.createProviderConnection(sec1.id, { name: "Local", provider: "local", config: {} });

      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-net-o1', 'hash-net-o1', 'orb-1', 'hsk-chain', 'connected', ?)`,
      ).run(sec1.id, now);
      const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      const addr = await treasury.provisionOrbAddress({
        sectorId: sec1.id,
        providerConnectionId: conn.id,
        orbId,
        chainType: "eip155",
        network: "eip155:177",
        gasReserve: "1000000000000000000",
        provisioningId: "prov-net-1",
      });

      const relHash = "rel-net-base";
      const manifest = {
        name: "hsk-chain",
        version: "1.0.0",
        network: { id: "hsk-chain", custody: "wallet" },
        capabilities: {
          sign: { chains: ["eip155:177", "eip155:8453"], contracts: [] },
        },
      };
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, trusted_by, found_at)
         VALUES (?, 'hsk-chain', '1.0.0', ?, 'installed', 'bundled', ?)`,
      ).run(relHash, JSON.stringify(manifest), now);

      const invocations = createInvocationRegistry();
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: treasury.getProviderForConnection,
        invocations,
        fetchImpl: stubFetch,
      });
      const provider = hostSign.buildWalletProvider();
      const scope = { orb_id: orbId, release_hash: relHash, thread: "hsk-chain" };

      // Before approval: read on eip155:8453 is refused with 4100
      const before = await provider.handle(scope, { scope: "eip155:8453", request: { method: "eth_chainId" } }, null);
      expect("error" in before && before.error.code).toBe(4100);

      // 1) Thread proposes eip155:8453 via wallet_addEthereumChain -> 4001 + one issue
      const addParams = [
        {
          chainId: "0x2105",
          chainName: "Base",
          rpcUrls: ["https://mainnet.base.org"],
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          blockExplorerUrls: ["https://basescan.org"],
        },
      ];
      const prop1 = await provider.handle(
        scope,
        { scope: "eip155:8453", request: { method: "wallet_addEthereumChain", params: addParams } },
        null,
      );
      expect("error" in prop1 && prop1.error.code).toBe(4001);

      // Asking twice dedupes to a single open issue
      const prop2 = await provider.handle(
        scope,
        { scope: "eip155:8453", request: { method: "wallet_addEthereumChain", params: addParams } },
        null,
      );
      expect("error" in prop2 && prop2.error.code).toBe(4001);

      const issues = db
        .query<{ id: number }, []>("SELECT id FROM issues WHERE kind = 'network_proposed' AND state = 'open'")
        .all();
      expect(issues.length).toBe(1);
      const issueId = issues[0]!.id;
      const view = issueView(db, issueId) as { payload?: { network?: string; addressId?: string } };
      expect(view.payload?.network).toBe("eip155:8453");
      expect(view.payload?.addressId).toBe(addr.id);

      // 3) Owner's add on another sector's address gets 404
      await expect(
        treasury.addAddressNetwork(sec2.id, addr.id, {
          network: "eip155:8453" as Caip2,
          gasReserve: "50000000000000000",
        }),
      ).rejects.toThrow(/not found/i);

      // 4) Node whose chainId differs from the network gets 400 with checkNetwork's reason
      mockChainIdHex = "0x1"; // Ethereum mainnet != 8453
      await expect(
        treasury.addAddressNetwork(sec1.id, addr.id, {
          network: "eip155:8453" as Caip2,
          gasReserve: "50000000000000000",
          issueId,
        }),
      ).rejects.toThrow(/chain/i);

      // 2) With matching chainId, approving adds the network, resolves the issue, and passes 4100
      mockChainIdHex = "0x2105";
      const added = await treasury.addAddressNetwork(sec1.id, addr.id, {
        network: "eip155:8453" as Caip2,
        gasReserve: "50000000000000000",
        issueId,
      });
      expect(added.network).toBe("eip155:8453");
      expect(added.gasReserve).toBe("50000000000000000");
      expect(added.addedBy).toBe("thread");

      const afterIssue = db.query<{ state: string }, [number]>("SELECT state FROM issues WHERE id = ?").get(issueId);
      expect(afterIssue?.state).toBe("resolved");

      // Thread's next request on eip155:8453 now passes the 4100 check!
      const after = await provider.handle(scope, { scope: "eip155:8453", request: { method: "eth_chainId" } }, null);
      expect("result" in after && after.result).toBe("0x2105");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Decision 78: undeclared sign.chains proposal gets 4100; existing host RPC + guard are never clobbered on approve; dismiss declines cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-net-d78-"));
    const db = openDatabase(join(dir, "host.sqlite"));
    migrate(db, MIGRATIONS);
    try {
      const now = Date.now();
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
      const { sector: sec1 } = createSector(db, { command_id: "cmd-d78-s1", name: "Live D78", mode: "live" });

      const customRpc = "https://my-private-alchemy.example/arb";
      const customGuard = "0x9999999999999999999999999999999999999999";
      db.query("UPDATE chains SET nodes = ?, check_contract = ? WHERE caip2 = 'eip155:42161'").run(
        JSON.stringify([customRpc]),
        customGuard,
      );

      let fetchedUrl = "";
      const stubFetch = (async (url: unknown, init?: RequestInit) => {
        fetchedUrl = String(url);
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0xa4b1" });
        }
        if (body.method === "eth_simulateV1") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: [{ calls: [{ status: "0x1", logs: [] }] }] });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x0" });
      }) as unknown as typeof fetch;

      const treasury = createTreasuryService({ db: () => db, systemSecrets, fetchImpl: stubFetch });
      const conn = await treasury.createProviderConnection(sec1.id, { name: "Local", provider: "local", config: {} });
      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-d78-o1', 'hash-d78-o1', 'Uni Orb', 'uniswap', 'connected', ?)`,
      ).run(sec1.id, now);
      const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      const addr = await treasury.provisionOrbAddress({
        sectorId: sec1.id,
        providerConnectionId: conn.id,
        orbId,
        chainType: "eip155",
        network: "eip155:8453",
        gasReserve: "10000000000000000",
        provisioningId: "prov-d78-1",
      });

      const relHash = "rel-d78-uni";
      const manifest = {
        name: "uniswap",
        version: "1.0.0",
        network: { id: "uniswap", custody: "wallet" },
        capabilities: { sign: { chains: ["eip155:8453", "eip155:42161"], contracts: [] } },
      };
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, trusted_by, found_at)
         VALUES (?, 'uniswap', '1.0.0', ?, 'installed', 'bundled', ?)`,
      ).run(relHash, JSON.stringify(manifest), now);

      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: treasury.getProviderForConnection,
        invocations: createInvocationRegistry(),
        fetchImpl: stubFetch,
      });
      const provider = hostSign.buildWalletProvider();
      const scope = { orb_id: orbId, release_hash: relHash, thread: "uniswap" };

      // 1) Proposing an undeclared chain (eip155:10 Optimism) is refused with 4100 and opens NO issue
      const undeclared = await provider.handle(
        scope,
        {
          scope: "eip155:10",
          request: {
            method: "wallet_addEthereumChain",
            params: [{ chainId: "0xa", chainName: "Optimism", rpcUrls: ["https://mainnet.optimism.io"], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 } }],
          },
        },
        null,
      );
      expect("error" in undeclared && undeclared.error.code).toBe(4100);
      expect(db.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM issues WHERE kind = 'network_proposed'").get()?.cnt).toBe(0);

      // 2) Proposing declared Arbitrum opens an issue with threadName/orbName + host_chain view; dismiss declines it cleanly
      const arbParams = [
        {
          chainId: "0xa4b1",
          chainName: "Arbitrum One",
          rpcUrls: ["https://arb1.arbitrum.io/rpc"],
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          blockExplorerUrls: ["https://arbiscan.io"],
        },
      ];
      const p1 = await provider.handle(scope, { scope: "eip155:42161", request: { method: "wallet_addEthereumChain", params: arbParams } }, null);
      expect("error" in p1 && p1.error.code).toBe(4001);
      const firstId = db.query<{ id: number }, []>("SELECT id FROM issues WHERE kind = 'network_proposed' AND state = 'open'").get()!.id;
      const view1 = issueView(db, firstId) as { host_chain?: { configured: boolean; nodes: string[]; guardConfigured: boolean }; payload?: { threadName?: string; orbName?: string } };
      expect(view1.payload?.threadName).toBe("uniswap");
      expect(view1.payload?.orbName).toBe("Uni Orb");
      expect(view1.host_chain?.configured).toBe(true);
      expect(view1.host_chain?.nodes).toEqual([customRpc]);
      expect(view1.host_chain?.guardConfigured).toBe(true);

      // Dismissing declines it
      closeReview(db, firstId, "declined", { kind: "user" });
      expect(db.query<{ state: string }, [number]>("SELECT state FROM issues WHERE id = ?").get(firstId)?.state).toBe("resolved");

      // Re-proposing opens a fresh issue; approving preserves customRpc & customGuard (never clobbered!)
      const p2 = await provider.handle(scope, { scope: "eip155:42161", request: { method: "wallet_addEthereumChain", params: arbParams } }, null);
      expect("error" in p2 && p2.error.code).toBe(4001);
      const secondId = db.query<{ id: number }, []>("SELECT id FROM issues WHERE kind = 'network_proposed' AND state = 'open'").get()!.id;
      expect(secondId).not.toBe(firstId);

      await treasury.addAddressNetwork(sec1.id, addr.id, {
        network: "eip155:42161" as Caip2,
        gasReserve: "10000000000000000",
        issueId: secondId,
      });
      expect(fetchedUrl).toBe(customRpc);
      const rowAfter = db
        .query<{ nodes: string; check_contract: string | null }, []>("SELECT nodes, check_contract FROM chains WHERE caip2 = 'eip155:42161'")
        .get();
      expect(JSON.parse(rowAfter?.nodes ?? "[]")).toEqual([customRpc]);
      expect(rowAfter?.check_contract).toBe(customGuard);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("12.3k-networks-host M2: decision 68 (min_out required on unpriced_token approval)", () => {
  test("missing -> 400 min_out_required; '0' -> 400 min_out_zero; valid -> persists min_out in limits and proceeds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-d68-m2-"));
    const db = openDatabase(join(dir, "host.sqlite"));
    migrate(db, MIGRATIONS);
    try {
      const now = Date.now();
      const manifest = readFileSync(join(import.meta.dir, "../../../threads/hsk-chain/agx.json"), "utf8");
      const TOKEN_OUT = "0x2222222222222222222222222222222222222222";
      const OUT_ASSET = `erc20:eip155:177:${TOKEN_OUT}`;

      db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, policy, state, created_at) VALUES (1, 1, 'c-s68', 'chain', 'live', ?, 'active', ?)", [JSON.stringify({ auto_approve_usd: "100000000000" }), now]);
      db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o68', 'hsk-mainnet', 'hsk-orb', 'connected', ?)", [now]);
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel-hsk', 'hsk-chain', '1.0.0', ?, 'installed', ?)", [manifest, now]);
      db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'hsk-chain', 'rel-hsk', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
      db.run("INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES ('pc-68', 1, 'Main', 'local', '{}', ?)", [now]);
      db.run("INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES ('oa-68', 1, 1, 'eip155', 'pc-68', 'ref-68', ?, 'eip7702', ?)", [ORB_ADDR, now]);
      db.run("INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa-68', 'eip155:177', '0', 'agentix', ?)", [now]);
      db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m68', 'h-m68', ?)", [now]);

      const sentCalls: Array<{ input: Record<string, unknown> }> = [];
      const inst = {
        assets: [OUT_ASSET, "native:eip155:177"],
        display: "OUT/HSK",
        kind: "spot" as const,
        base: OUT_ASSET,
        quote: "native:eip155:177",
        quote_decimals: 18,
        settle: "native:eip155:177",
        price_asset: "native:eip155:177",
        qty_asset: OUT_ASSET,
        qty_decimals: 6,
        contract_size: "1",
        contract_asset: OUT_ASSET,
        lot_step: "1",
        min_qty: "1",
        tick_size: "1",
      };

      const trading = createTrading({
        db: () => db,
        sandboxes: {
          gateOf: () => null,
          instrument: async () => inst,
          ask: async (_scope: unknown, method: string) => {
            if (method === "quote") return { bid: "2.00", ask: "2.00", as_of: now };
            if (method === "instruments") return [inst];
            return null;
          },
          call: async (_scope: unknown, method: string, input: unknown) => {
            if (method === "instruments") return [inst];
            if (method === "trade") {
              sentCalls.push({ input: input as Record<string, unknown> });
              return { action_id: (input as { action_id: string }).action_id, state: "done", reference: "0xtx68" };
            }
            return null;
          },
        } as unknown as Parameters<typeof createTrading>[0]["sandboxes"],
        // No live quote for OUT_ASSET -> triggers `unpriced_token` hold!
        valuation: {
          quoteOf: async () => {
            throw new Error("no quote");
          },
          lastKnownPriceOf: () => null,
        } as unknown as Parameters<typeof createTrading>[0]["valuation"],
        log: () => {},
        drainMs: 0,
        evaluate: async () => ({ outcome: "quiet" }),
        dataDir: tmpdir(),
      });

      const actions = await trading.enter(1, 1, {
        spot: {
          assets: [OUT_ASSET, "native:eip155:177"],
          side: "buy",
          quote_qty: { asset: "native:eip155:177", decimals: 18, amount: "1000000000000000000" },
        },
      });
      const act = actions[0]!;
      expect(act.state).toBe("requested");
      expect(act.reason).toBe("needs_you:unpriced_token");
      expect(sentCalls.length).toBe(0);

      // Held issue carries reason, out_asset, out_symbol, out_decimals
      const issueRow = db
        .query<{ id: number }, [string]>("SELECT id FROM issues WHERE key = ?")
        .get(`needs_you:${act.id}`);
      expect(issueRow).not.toBeNull();
      const iv = issueView(db, issueRow!.id) as {
        payload?: { reason?: string; out_asset?: string; out_symbol?: string; out_decimals?: number };
      };
      expect(iv.payload).toEqual({
        reason: "unpriced_token",
        out_asset: OUT_ASSET,
        out_symbol: TOKEN_OUT,
        out_decimals: 6,
      });

      // 1) Missing min_out -> 400 min_out_required
      await expect(trading.approveAction(act.id)).rejects.toThrow("min_out_required");

      // 2) "0" -> 400 min_out_zero
      await expect(trading.approveAction(act.id, { min_out: "0" })).rejects.toThrow("min_out_zero");

      // 3) Valid min_out -> persists in actions.limits and proceeds to send
      await trading.approveAction(act.id, { min_out: "5000000" });
      const limits = readActionLimits(db, act.id);
      expect(limits).not.toBeNull();
      expect(limits!.min_out).toBe("5000000");
      expect(limits!.out_asset.toLowerCase()).toBe(TOKEN_OUT.toLowerCase());
      expect(sentCalls.length).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
