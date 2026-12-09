import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/infrastructure/config";
import { migrate } from "../../src/infrastructure/database";
import { readTrade } from "../../src/modes";
import { composerConfig, workerdConfig } from "../../src/sandbox/config";
import { threadEnvFor } from "../../src/sandbox/sandboxes";
import {
  createSecrets,
  createSystemSecrets,
  parseMasterKey,
  resolveMasterKey,
  SecretRefused,
} from "../../src/sandbox/secrets";
import { fillLegs, post } from "../../src/trading/books";
import { admitClose, admitEntry, DemoTradeLimitRefused, setDemoMaxTrades } from "../../src/trading/door";
import { append } from "../../src/trading/journal";

const FAULT_DEX = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8"),
);
const ASSETS = ["paper:eth", "paper:usdc"] as const;

function makeDoorDb() {
  const now = Date.now();
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run(
    "INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)",
    [now],
  );
  db.run(
    "INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)",
    [now],
  );
  db.run(
    "INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h', 'fault-dex', '1.0.0', ?, 'installed', ?)",
    [JSON.stringify(FAULT_DEX), now],
  );
  db.run(
    "INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'fault-dex', 'h', 'attached', ?)",
    [now],
  );
  db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  db.run(
    "INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m-1', 'x', ?)",
    [now],
  );
  return db;
}

describe("AGENTIX_MASTER_KEY (parseMasterKey / resolveMasterKey)", () => {
  test("accepts 32-byte base64, 64-char hex, and 0x-prefixed hex", async () => {
    const raw = randomBytes(32);
    const b64 = raw.toString("base64");
    const hex = raw.toString("hex");

    expect(parseMasterKey(b64)).toEqual(raw);
    expect(parseMasterKey(hex)).toEqual(raw);
    expect(parseMasterKey(`0x${hex}`)).toEqual(raw);
    expect(parseMasterKey(`  0X${hex.toUpperCase()}  `)).toEqual(raw);

    const resolved = await resolveMasterKey("/nonexistent-dir-never-written", b64);
    expect(resolved).toEqual(raw);
  });

  test("throws SecretRefused on malformed keys", () => {
    expect(() => parseMasterKey("")).toThrow(SecretRefused);
    expect(() => parseMasterKey("   ")).toThrow(SecretRefused);
    expect(() => parseMasterKey("deadbeef")).toThrow(SecretRefused);
    expect(() => parseMasterKey(randomBytes(16).toString("base64"))).toThrow(SecretRefused);
    expect(() => parseMasterKey("z".repeat(64))).toThrow(SecretRefused);
    expect(() => parseMasterKey("not-valid-base64!!!")).toThrow(SecretRefused);
  });

  test("round-trips createSecrets and createSystemSecrets with env master key (no OS keychain)", async () => {
    const db = makeDoorDb();
    const envKey = randomBytes(32).toString("base64");
    const masterKey = () => resolveMasterKey("/nonexistent-dir-never-written", envKey);

    const secrets = createSecrets({ db: () => db, masterKey });
    await secrets.put({ instance_id: 1 }, "api_key", "super-secret-value");
    expect(await secrets.get({ instance_id: 1 }, "api_key")).toBe("super-secret-value");

    const sys = createSystemSecrets({ db: () => db, masterKey });
    await sys.put({ scope: "sys:treasury", owner_id: "local-1" }, "mnemonic", "twelve words here");
    expect(await sys.get({ scope: "sys:treasury", owner_id: "local-1" }, "mnemonic")).toBe("twelve words here");
  });
});

describe("non-standard demo-only AGENTIX_THREAD_* -> THREAD_ENV", () => {
  test("extracts only matching thread prefix and excludes host keys and other threads", () => {
    const env = {
      AGENTIX_THREAD_UNISWAP_COINMARKETCAP_API_KEY: "cmc-key-123",
      AGENTIX_THREAD_UNISWAP_EMPTY: "",
      AGENTIX_THREAD_PHOENIX_RPC_URL: "https://phoenix.example",
      AGENTIX_MODEL_KEY: "sk-model",
      AGENTIX_MASTER_KEY: randomBytes(32).toString("hex"),
      OPENAI_API_KEY: "sk-openai",
      OPENFORT_API_KEY: "of-key",
    };

    expect(threadEnvFor("uniswap", env)).toEqual({
      COINMARKETCAP_API_KEY: "cmc-key-123",
    });
    expect(threadEnvFor("phoenix", env)).toEqual({
      RPC_URL: "https://phoenix.example",
    });
    expect(threadEnvFor("binance", env)).toEqual({});
  });

  test("workerdConfig embeds THREAD_ENV for public, fork, and live modes; composerConfig does not", () => {
    const publicCfg = workerdConfig({
      modules: ["worker.js"],
      socket: "/tmp/a.sock",
      hostSocket: null,
      bindings: [],
    });
    const forkCfg = workerdConfig({
      modules: ["worker.js"],
      socket: "/tmp/b.sock",
      hostSocket: "/tmp/b.h",
      bindings: [],
      mode: "fork",
      paper: true,
    });
    const liveCfg = workerdConfig({
      modules: ["worker.js"],
      socket: "/tmp/c.sock",
      hostSocket: "/tmp/c.h",
      bindings: [],
      mode: "live",
    });
    const compCfg = composerConfig({
      socket: "/tmp/d.sock",
      hostSocket: "/tmp/d.h",
      bindings: ["bus"],
    });

    const expectedBinding = '(name = "THREAD_ENV", json = embed "thread-env.json")';
    expect(publicCfg).toContain(expectedBinding);
    expect(forkCfg).toContain(expectedBinding);
    expect(liveCfg).toContain(expectedBinding);
    expect(compCfg).not.toContain("THREAD_ENV");
    expect(compCfg).not.toContain("thread-env.json");
  });
});

describe("AGENTIX_DEMO_MAX_TRADES cap in Door", () => {
  test("admitEntry succeeds up to cap, refuses at cap with 403 naming limit, and admitClose still succeeds", () => {
    const db = makeDoorDb();
    const trade = readTrade({
      spot: {
        assets: [...ASSETS],
        side: "buy",
        qty: { amount: "10", asset: ASSETS[0], decimals: 0 },
        type: "market",
      },
    });
    const by = { kind: "user" as const };

    setDemoMaxTrades(null);
    const first = admitEntry(db, 1, 1, trade, by, undefined, 2);
    const second = admitEntry(db, 1, 1, trade, by, undefined, 2);
    expect(first.kind).toBe("trade");
    expect(second.kind).toBe("trade");

    let caught: unknown = null;
    try {
      admitEntry(db, 1, 1, trade, by, undefined, 2);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DemoTradeLimitRefused);
    expect((caught as DemoTradeLimitRefused).status).toBe(403);
    expect((caught as DemoTradeLimitRefused).message).toContain("2 trades max per workspace");

    // Book a fill on the first entry so there is a closable position, then verify admitClose is NOT blocked.
    db.run("UPDATE actions SET state = 'done' WHERE id = ?", [first.id]);
    const qty = { amount: "10", asset: ASSETS[0], decimals: 0 };
    const seq = append(db, {
      sector_id: 1,
      mission_id: 1,
      type: "fill",
      by: { kind: "door" },
      cause: first.id,
      content: {
        action_id: first.id,
        mission_id: 1,
        assets: [...ASSETS],
        trade: trade.json,
        qty,
        price: "100",
        simulated: true,
      },
    });
    post(db, {
      sectorId: 1,
      orbId: 1,
      seq,
      entry: `fill:${first.id}:${seq}`,
      legs: fillLegs({ missionId: 1, opens: true, qty }),
    });

    setDemoMaxTrades(2);
    try {
      const closes = admitClose(db, 1, by, undefined, undefined, first.id);
      expect(closes).not.toBeNull();
      expect(closes!.length).toBe(1);
    } finally {
      setDemoMaxTrades(null);
    }
  });
});

describe("loadConfig", () => {
  test("parses AGENTIX_MASTER_KEY and AGENTIX_DEMO_MAX_TRADES cleanly", () => {
    const empty = loadConfig({});
    expect(empty.masterKey).toBeNull();
    expect(empty.demoMaxTrades).toBeNull();
    expect(empty.hostname).toBe("127.0.0.1");

    const key = randomBytes(32).toString("hex");
    const full = loadConfig({
      AGENTIX_HOST: "  0.0.0.0  ",
      AGENTIX_MASTER_KEY: `0x${key}`,
      AGENTIX_DEMO_MAX_TRADES: "25",
    });
    expect(full.hostname).toBe("0.0.0.0");
    expect(full.masterKey).toBe(`0x${key}`);
    expect(full.demoMaxTrades).toBe(25);
  });

  test("rejects invalid AGENTIX_MASTER_KEY and AGENTIX_DEMO_MAX_TRADES", () => {
    expect(() => loadConfig({ AGENTIX_MASTER_KEY: "bad-key" })).toThrow(SecretRefused);
    expect(() => loadConfig({ AGENTIX_DEMO_MAX_TRADES: "0" })).toThrow();
    expect(() => loadConfig({ AGENTIX_DEMO_MAX_TRADES: "-5" })).toThrow();
    expect(() => loadConfig({ AGENTIX_DEMO_MAX_TRADES: "2.5" })).toThrow();
    expect(() => loadConfig({ AGENTIX_DEMO_MAX_TRADES: "abc" })).toThrow();
  });
});
