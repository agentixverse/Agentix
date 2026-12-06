import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInvocationRegistry, WalletSignRefused, type ProviderSession } from "@agentix/wallet";
import { migrate, openDatabase } from "../../src/infrastructure/database";
import { discoverReleases, installedRelease, loadRelease, readReleaseFolder } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { stripHarmlessDocUrls } from "../../src/agx/build";
import { createHostSignHandler } from "../../src/wallet/sign-handler";
import { persistActionLimits } from "../../src/trading/chain-limits";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("12.8 Wave 1: host in-thread builds, assets plumbing, chains, & multi-chain hardening", () => {
  test("releases.ts ignores src/, package.json, node_modules/ while hashing & storing release files identically", () => {
    const root = makeTempDir("agx-rel-wave1-");
    try {
      const threadsDir = join(root, "threads");
      const dataDir = join(root, "data");
      const threadDir = join(threadsDir, "demo-dex");
      mkdirSync(join(threadDir, "logic"), { recursive: true });
      mkdirSync(join(threadDir, "src"), { recursive: true });
      mkdirSync(join(threadDir, "node_modules", "fake-pkg"), { recursive: true });
      mkdirSync(dataDir, { recursive: true });

      const manifestObj = {
        name: "demo-dex",
        version: "1.0.0",
        author: "agentix",
        description: "Demo DEX",
        categories: ["chain"],
        hosts: [],
        permissions: [],
        capabilities: { data: { topics: [{ name: "ping", history_days: 7, body: { type: "object", properties: { ok: { type: "boolean" } } } }] } },
      };
      writeFileSync(join(threadDir, "agx.json"), JSON.stringify(manifestObj, null, 2));
      writeFileSync(join(threadDir, "README.md"), "# Demo\n");
      writeFileSync(join(threadDir, "logic", "worker.js"), "export default { fetch() { return new Response('ok'); } };\n");
      // Dev/build files that MUST be ignored
      writeFileSync(join(threadDir, "src", "worker.ts"), "eval('should-be-ignored');\n");
      writeFileSync(join(threadDir, "package.json"), '{"name":"demo-dex"}\n');
      writeFileSync(join(threadDir, "bun.lock"), "# lockfile\n");
      writeFileSync(join(threadDir, "node_modules", "fake-pkg", "index.js"), "new Function('ignored')();\n");

      const manifest = Manifest.parse(manifestObj);
      const relFiles = readReleaseFolder(threadDir, manifest);
      expect(Object.keys(relFiles).sort()).toEqual(["README.md", "agx.json", "logic/worker.js"]);

      const db = openDatabase(join(dataDir, "agentix.db"));
      try {
        migrate(db);
        discoverReleases(db, threadsDir, dataDir, () => {});
        const rel = installedRelease(db, "demo-dex");
        expect(rel).not.toBeNull();
        expect(rel!.scan?.flags).toEqual([]);

        const storedDir = join(dataDir, "releases", rel!.hash);
        expect(existsSync(join(storedDir, "logic", "worker.js"))).toBe(true);
        expect(existsSync(join(storedDir, "src"))).toBe(false);
        expect(existsSync(join(storedDir, "package.json"))).toBe(false);
        expect(existsSync(join(storedDir, "node_modules"))).toBe(false);

        const loaded = loadRelease(dataDir, rel!.hash);
        expect(Object.keys(loaded.files).sort()).toEqual(["README.md", "agx.json", "logic/worker.js"]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("stripHarmlessDocUrls strips viem/abitype/soliditylang doc URLs", () => {
    const sample = 'Error: see https://viem.sh/docs/errors#123 and https://abitype.dev/api and https://docs.soliditylang.org/en/latest/';
    const cleaned = stripHarmlessDocUrls(sample);
    expect(cleaned).not.toContain("https://viem.sh");
    expect(cleaned).not.toContain("https://abitype.dev");
    expect(cleaned).not.toContain("https://docs.soliditylang.org");
  });

  test("0056-uniswap-chains seeds Base & Arbitrum (and Ethereum/OP/Unichain) with Calibur delegate", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const rows = db
        .query<{ caip2: string; name: string; native: string; native_decimals: number; delegate_contract: string | null }, []>(
          "SELECT caip2, name, native, native_decimals, delegate_contract FROM chains WHERE caip2 IN ('eip155:8453', 'eip155:42161', 'eip155:1', 'eip155:10', 'eip155:130') ORDER BY caip2",
        )
        .all();
      expect(rows.length).toBe(5);
      for (const r of rows) {
        expect(r.native).toBe("ETH");
        expect(r.native_decimals).toBe(18);
        expect(r.delegate_contract).toBe("0x000000005c84F8Fd50b21CAC312528A64437030e");
      }
    } finally {
      db.close();
    }
  });

  test("sign-handler refuses cross-chain request.chainId !== ctx.chainId and chain !== storedLimits.chain", async () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const { sector } = createSector(db, { command_id: "s-chain-1", name: "live-s", mode: "live" });
      const now = Date.now();
      const orbRow = db
        .query<{ id: number }, [string, number, string, string, number]>(
          "INSERT INTO orbs (command_id, sector_id, name, network, state, created_at) VALUES (?, ?, ?, ?, 'connected', ?) RETURNING id",
        )
        .get("cmd-orb-1", sector.id, "orb-1", "uniswap", now)!;
      const orb = { id: orbRow.id };
      db.query(
        "INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run("pc_test", sector.id, "local", "local", "{}", now);
      db.query(
        "INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        "oa_test",
        sector.id,
        orb.id,
        "eip155",
        "pc_test",
        "ref_1",
        "0x1111111111111111111111111111111111111111",
        "eoa",
        now,
      );
      db.query(
        "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h1', 'uniswap', '1.0.0', '{}', 'installed', ?)",
      ).run(now);
      const instRow = db
        .query<{ id: number }, [number, number]>(
          "INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'uniswap', 'h1', 'attached', ?) RETURNING id",
        )
        .get(sector.id, now)!;
      db.query(
        "INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade_id, state, started_by, created_at) VALUES (?, ?, ?, ?, 'trade', 'tr_1', 'requested', 'user', ?)",
      ).run("act_chain_1", sector.id, orb.id, instRow.id, now);

      persistActionLimits(db, "act_chain_1", {
        chain: "eip155:42161",
        account: "0x1111111111111111111111111111111111111111",
        recipient: "0x1111111111111111111111111111111111111111",
        in_asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
        max_in: "10000000",
        out_asset: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
        min_out: "1000000000000000",
        expiry: Math.floor(now / 1000) + 300,
        exact: "in",
      });

      const fakeProvider = {
        descriptor: { broadcastByChain: () => "host" },
      } as unknown as ProviderSession;

      const handler = createHostSignHandler({
        db: () => db,
        getProviderForConnection: async () => fakeProvider,
        invocations: createInvocationRegistry(),
      });

      // 1) request.chainId (0xa4b1 = 42161) !== ctx.chainId (8453)
      let err1: unknown;
      try {
        await handler.signHandler(
          { orbId: orb.id, chainId: 8453, from: "0x1111111111111111111111111111111111111111", actionId: "act_chain_1", releaseHash: "h1" },
          { kind: "send_calls", chainId: "0xa4b1", calls: [{ to: "0x2626664c2603336E57B271c5C0b26F421741e481", data: "0x" }] },
        );
      } catch (e) {
        err1 = e;
      }
      expect(err1).toBeInstanceOf(WalletSignRefused);
      expect((err1 as WalletSignRefused).code).toBe("chain_mismatch");

      // 2) request.chainId matches ctx.chainId (8453), but storedLimits.chain is eip155:42161
      let err2: unknown;
      try {
        await handler.signHandler(
          { orbId: orb.id, chainId: 8453, from: "0x1111111111111111111111111111111111111111", actionId: "act_chain_1", releaseHash: "h1" },
          { kind: "send_calls", chainId: "0x2105", calls: [{ to: "0x2626664c2603336E57B271c5C0b26F421741e481", data: "0x" }] },
        );
      } catch (e) {
        err2 = e;
      }
      expect(err2).toBeInstanceOf(WalletSignRefused);
      expect((err2 as WalletSignRefused).code).toBe("chain_mismatch");
    } finally {
      db.close();
    }
  });
});
