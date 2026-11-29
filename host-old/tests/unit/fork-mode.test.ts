import { describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sha256 } from "@agentix/kernel";
import { publicRelease } from "../../src/api/server";
import { migrate, openDatabase } from "../../src/infrastructure/database";
import { createTest } from "../../src/reflex/studio";
import { workerdConfig } from "../../src/sandbox/config";
import { resolveSandboxRuntime } from "../../src/sandbox/sandboxes";
import { isOffline, isSimulated, Manifest, supportsFork } from "../../src/threads/manifest";
import { admit, discoverReleases, listReleases, trustRelease } from "../../src/threads/releases";
import { Refusal } from "../../src/tradespace/errors";
import * as orbs from "../../src/tradespace/orbs";
import * as sectors from "../../src/tradespace/sectors";
import { installEverything } from "../fixtures/install";

const THREADS_DIR = resolve(import.meta.dir, "../../../threads");

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-fork-mode-"));
  const db = openDatabase(join(dir, "agentix.db"));
  migrate(db);
  discoverReleases(db, THREADS_DIR, dir, () => {});
  for (const r of listReleases(db)) {
    if (r.state === "scanned") trustRelease(db, r.hash);
  }
  return {
    db,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeRealNetwork(name: string, opts: { fork?: boolean; offline?: boolean } = {}) {
  return Manifest.parse({
    name,
    version: "1.0.0",
    author: "test",
    ...(opts.offline !== undefined ? { offline: opts.offline } : {}),
    network: { id: name, custody: "thread" },
    hosts: ["https://api.example.com"],
    permissions: ["secrets", "storage::isolated"],
    account: "Trades on example venue.",
    capabilities: {
      ...(opts.fork !== undefined ? { fork: opts.fork } : {}),
      instruments: { kinds: ["spot"] },
      trade: { spot: { order_types: ["market"] } },
      statement: {},
      credentials: { kinds: ["api_key"] },
    },
  });
}

function makeRealExtension(name: string, networkId: string, opts: { fork?: boolean } = {}) {
  return Manifest.parse({
    name,
    version: "1.0.0",
    author: "test",
    requires: { network: `${networkId}@^1` },
    hosts: ["https://api.example.com"],
    permissions: ["secrets"],
    account: "Extension on example venue.",
    capabilities: {
      ...(opts.fork !== undefined ? { fork: opts.fork } : {}),
      instruments: { kinds: ["spot"] },
      trade: { spot: { order_types: ["market"] } },
      credentials: { kinds: ["api_key"] },
    },
  });
}

describe("fork mode manifest & capabilities schema", () => {
  test("offline top-level boolean and capabilities.fork parse and validate", () => {
    const forkNet = makeRealNetwork("fork-net", { fork: true, offline: false });
    expect(isOffline(forkNet)).toBe(false);
    expect(isSimulated(forkNet)).toBe(false);
    expect(supportsFork(forkNet)).toBe(true);

    const liveOnly = makeRealNetwork("live-only");
    expect(isOffline(liveOnly)).toBe(false);
    expect(supportsFork(liveOnly)).toBe(false);

    const offlineData = Manifest.parse({
      name: "local-ind",
      version: "1.0.0",
      author: "test",
      offline: true,
      hosts: [],
      permissions: [],
      capabilities: {},
    });
    expect(isOffline(offlineData)).toBe(true);
    expect(supportsFork(offlineData)).toBe(false);
  });

  test("simulated + fork is refused by manifest rules", () => {
    const res = Manifest.safeParse({
      name: "bad-sim",
      version: "1.0.0",
      author: "test",
      network: { id: "bad", custody: "thread" },
      hosts: [],
      permissions: [],
      capabilities: {
        simulated: true,
        fork: true,
      },
    });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.some((i) => i.message.includes("a simulated thread is already fake money; it doesn't declare fork"))).toBe(true);
    }
  });

  test("all bundled thread manifests declare the expected offline boolean", () => {
    const expected: Record<string, boolean> = {
      "paper-net": true,
      "paper-dex": true,
      "indicators": true,
      "binance-testnet": false,
      "truemarkets-uat": false,
    };
    for (const [name, wantOffline] of Object.entries(expected)) {
      const raw = JSON.parse(readFileSync(join(THREADS_DIR, name, "agx.json"), "utf8"));
      const parsed = Manifest.parse(raw);
      expect(parsed.offline).toBe(wantOffline);
      expect(isOffline(parsed)).toBe(wantOffline);
    }
  });
});

describe("paper/live sector enforcement & sensible defaults in createOrb / attachExtension", () => {
  test("paper sector accepts simulated threads and fork-capable real threads, and refuses live-only real threads", () => {
    const { db, cleanup } = freshDb();
    try {
      const forkNet = makeRealNetwork("fork-net", { fork: true });
      const liveOnly = makeRealNetwork("live-only");
      const forkExt = makeRealExtension("fork-ext", "fork-net", { fork: true });
      const liveOnlyExt = makeRealExtension("live-ext", "fork-net");

      for (const m of [forkNet, liveOnly, forkExt, liveOnlyExt]) {
        const hash = sha256(JSON.stringify(m));
        admit(db, m, {}, hash, () => {});
      }

      const { sector: paper } = sectors.createSector(db, { command_id: "sec-paper", name: "Paper", mode: "paper" });
      installEverything(db, paper.id);
      const { sector: live } = sectors.createSector(db, { command_id: "sec-live", name: "Live", mode: "live" });
      installEverything(db, live.id);

      // Paper sector accepts simulated threads (paper-net, binance-testnet)
      const paperOrb = orbs.createOrb(db, { command_id: "orb-paper-net", sector_id: paper.id, name: "Paper Net", network: "paper-net" }).orb;
      expect(paperOrb.network).toBe("paper");

      const testnetOrb = orbs.createOrb(db, { command_id: "orb-testnet", sector_id: paper.id, name: "Testnet", network: "binance-testnet" }).orb;
      expect(testnetOrb.network).toBe("binance-testnet");

      // Paper sector accepts real thread with fork: true (and fork-capable extension)
      const forkOrb = orbs.createOrb(db, { command_id: "orb-fork", sector_id: paper.id, name: "Fork Orb", network: "fork-net", extensions: ["fork-ext"] }).orb;
      expect(forkOrb.network).toBe("fork-net");
      expect(forkOrb.threads.map((t) => t.name)).toEqual(["fork-net", "fork-ext"]);

      // Paper sector refuses live-only real network thread without fork: true
      expect(() =>
        orbs.createOrb(db, { command_id: "orb-live-only-in-paper", sector_id: paper.id, name: "Nope", network: "live-only" }),
      ).toThrow(new Refusal(400, "live-only does not support fork mode; it can only run in a live sector"));

      // Paper sector refuses live-only real extension at createOrb and attachExtension
      expect(() =>
        orbs.createOrb(db, { command_id: "orb-live-ext-in-paper", sector_id: paper.id, name: "Nope Ext", network: "fork-net", extensions: ["live-ext"] }),
      ).toThrow(new Refusal(400, "live-ext does not support fork mode; it can only run in a live sector"));

      expect(() => orbs.attachExtension(db, forkOrb.id, "live-ext")).toThrow(
        new Refusal(400, "live-ext does not support fork mode; it can only run in a live sector"),
      );

      // Live sector accepts live-only real thread and refuses simulated threads
      const liveOrb = orbs.createOrb(db, { command_id: "orb-live-ok", sector_id: live.id, name: "Live OK", network: "live-only" }).orb;
      expect(liveOrb.network).toBe("live-only");

      expect(() =>
        orbs.createOrb(db, { command_id: "orb-sim-in-live", sector_id: live.id, name: "Bad Sim", network: "paper-net" }),
      ).toThrow(Refusal);
    } finally {
      cleanup();
    }
  });

  test("createOrb defaults paper-net starting balance to 10,000 paper:usdc and non-paper forked networks to $10,000 fiat:usd", () => {
    const { db, cleanup } = freshDb();
    try {
      const forkNet = makeRealNetwork("fork-net", { fork: true });
      admit(db, forkNet, {}, sha256(JSON.stringify(forkNet)), () => {});

      const { sector: paper } = sectors.createSector(db, { command_id: "sec-default", name: "Paper", mode: "paper" });
      installEverything(db, paper.id);

      const { orb } = orbs.createOrb(db, { command_id: "orb-default-start", sector_id: paper.id, name: "Default Paper", network: "paper-net" });
      const stored = db.query("SELECT paper FROM orbs WHERE id = ?").get(orb.id);
      expect(stored).toEqual({
        paper: JSON.stringify({ starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }] }),
      });

      const { orb: forkOrb } = orbs.createOrb(db, { command_id: "orb-default-fork", sector_id: paper.id, name: "Default Fork", network: "fork-net" });
      const storedFork = db.query("SELECT paper FROM orbs WHERE id = ?").get(forkOrb.id);
      expect(storedFork).toEqual({
        paper: JSON.stringify({ starting: [{ asset: "fiat:usd", amount: "1000000000000", decimals: 8 }] }),
      });

      // Explicit starting is still respected
      const custom = [{ asset: "paper:usdc", amount: "5000000000", decimals: 6 }];
      const { orb: explicitOrb } = orbs.createOrb(db, {
        command_id: "orb-explicit-start",
        sector_id: paper.id,
        name: "Explicit Paper",
        network: "paper-net",
        starting: custom,
      });
      const storedExplicit = db.query("SELECT paper FROM orbs WHERE id = ?").get(explicitOrb.id);
      expect(storedExplicit).toEqual({ paper: JSON.stringify({ starting: custom }) });
    } finally {
      cleanup();
    }
  });
});

describe("Studio backtest fork-mode enforcement (createTest)", () => {
  test("createTest refuses live-only real thread with 400 and accepts simulated and fork-capable threads", () => {
    const { db, cleanup } = freshDb();
    try {
      const now = Date.now();
      db.run("INSERT INTO templates (id, name, command_id, command_hash, created_at) VALUES (1, 'T', 'tpl-1', 'ht1', ?)", [now]);
      db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v1', ?)", [now]);

      const makeBacktestReal = (name: string, fork: boolean) =>
        Manifest.parse({
          name,
          version: "1.0.0",
          author: "test",
          network: { id: name, custody: "thread" },
          hosts: ["https://api.example.com"],
          permissions: ["secrets"],
          account: "Trades on example venue.",
          capabilities: {
            ...(fork ? { fork: true } : {}),
            market_data: { intervals: ["1m"], history_days: 30, quotes: true },
            instruments: { kinds: ["spot"] },
            trade: { spot: { order_types: ["market"] } },
            statement: {},
            credentials: { kinds: ["api_key"] },
          },
        });

      const liveOnly = makeBacktestReal("live-bt", false);
      const forkable = makeBacktestReal("fork-bt", true);
      for (const m of [liveOnly, forkable]) {
        admit(db, m, {}, sha256(JSON.stringify(m)), () => {});
      }

      const trade = { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", qty: { amount: "100000000", asset: "paper:sol", decimals: 8 } } };
      const base = { version_id: 1, trade, interval: "1m", from: now - 3_600_000, to: now - 60_000 };

      expect(() => createTest(db, { ...base, command_id: "bt-live-only", thread: "live-bt" })).toThrow(
        new Refusal(400, "live-bt does not support fork mode, so it cannot run in a backtest"),
      );
      expect(createTest(db, { ...base, command_id: "bt-fork", thread: "fork-bt" }).created).toBe(true);
      expect(createTest(db, { ...base, command_id: "bt-sim", thread: "paper-dex" }).created).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("fork-native paper-kit.js bypass", () => {
  test("a thread exporting definition.fork runs its own fork.serves.trade and fork.serves.statement with env.mode='fork' and no PAPER/account bindings", async () => {
    mock.module("agentix:thread", () => ({
      thread: (cfg: unknown) => cfg,
      publish: () => {},
      publishError: () => {},
      Says: Error,
    }));
    mock.module("../../src/threads/kit/worker.js", () => ({
      default: { definition: { serves: {}, tools: {} } },
    }));

    const kitPath = "../../src/threads/kit/paper-kit.js";
    const { paperDefinition } = await import(kitPath);

    const seenEnvs: Record<string, unknown>[] = [];
    const forkDef = paperDefinition({
      serves: {
        quote: async () => ({ bid: "100", ask: "101", as_of: 1 }),
        trade: async () => {
          throw new Error("live trade must not be called in fork mode");
        },
        statement: async () => {
          throw new Error("live statement must not be called in fork mode");
        },
      },
      fork: {
        serves: {
          trade: async (input: unknown, env: Record<string, unknown>) => {
            seenEnvs.push(env);
            return { forked: true, input, mode: env.mode };
          },
          statement: async (_input: unknown, env: Record<string, unknown>) => {
            seenEnvs.push(env);
            return { as_of: 123, balances: [], mode: env.mode };
          },
        },
      },
    });

    // No MONEY_ROOMS guard when fork-native
    expect(forkDef.guard).toBeUndefined();

    const rawEnv = { mode: "fork", SCOPE: { orb_id: 1, sector_id: 1, mode: "fork" }, PAPER: { speaks: true }, account: { secret: true } };
    const tradeOut = await forkDef.serves.trade({ order: 1 }, rawEnv);
    const stmtOut = await forkDef.serves.statement({}, rawEnv);
    const quoteOut = await forkDef.serves.quote({}, rawEnv);

    expect(tradeOut).toEqual({ forked: true, input: { order: 1 }, mode: "fork" });
    expect(stmtOut).toEqual({ as_of: 123, balances: [], mode: "fork" });
    expect(quoteOut).toEqual({ bid: "100", ask: "101", as_of: 1 });
    for (const env of seenEnvs) {
      expect(env.mode).toBe("fork");
      expect("PAPER" in env).toBe(false);
      expect("account" in env).toBe(false);
    }
  });
});

describe("publicRelease & sandbox fork-mode security guard", () => {
  test("publicRelease exposes offline boolean", () => {
    const { db, cleanup } = freshDb();
    try {
      const releases = listReleases(db);
      const paperNet = releases.find((r) => r.name === "paper-net")!;
      const binance = releases.find((r) => r.name === "binance-testnet")!;
      expect(publicRelease(paperNet).offline).toBe(true);
      expect(publicRelease(binance).offline).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("sandbox fork guard strips secrets capability and sets mode='fork' for real threads in paper sectors", () => {
    const forkNet = makeRealNetwork("fork-net", { fork: true });
    const inPaper = resolveSandboxRuntime(forkNet, "paper", { isNetworkThread: true, onPaperOrb: true });
    expect(inPaper.mode).toBe("fork");
    expect(inPaper.fork).toBe(true);
    expect(inPaper.can.secrets).toBe(false);
    expect(inPaper.can.storage).toBe(true);

    const capnp = workerdConfig({
      modules: ["worker.js", "kit-entry.js"],
      socket: "/tmp/test.w",
      hostSocket: "/tmp/test.h",
      bindings: inPaper.can.secrets ? ["secrets", "storage"] : ["storage"],
      mode: inPaper.mode,
    });
    expect(capnp).toContain('(name = "mode", text = "fork")');
    expect(capnp).not.toContain('agentix:secrets');

    // In a live sector, the same real thread runs in live mode with secrets enabled
    const inLive = resolveSandboxRuntime(forkNet, "live", { isNetworkThread: true, onPaperOrb: false });
    expect(inLive.mode).toBe("live");
    expect(inLive.fork).toBe(false);
    expect(inLive.can.secrets).toBe(true);

    // Simulated external testnets (e.g. binance-testnet) in paper sectors keep their testnet secrets
    const testnetRaw = JSON.parse(readFileSync(join(THREADS_DIR, "binance-testnet/agx.json"), "utf8"));
    const testnet = Manifest.parse(testnetRaw);
    const testnetInPaper = resolveSandboxRuntime(testnet, "paper", { isNetworkThread: true, onPaperOrb: false });
    expect(testnetInPaper.mode).toBe("live");
    expect(testnetInPaper.fork).toBe(false);
    expect(testnetInPaper.can.secrets).toBe(true);
  });
});
