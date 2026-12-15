import { describe, expect, test } from "bun:test";
import { canonicalHash, Refused } from "@agentix/kernel";
import { readTrade } from "@agentix/modes";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import { admitClose, admitEntry, checkStart, connected, ensureDefaultOrb, ensureDefaultPaperSector, getOrb, post, setOrbPolicy, setSectorPolicy, type Manifest } from "../src/index";

// The limits a person sets on a sector or an orb (docs/reference/laws/policy.mdx), checked at the door.
// Count limits only: they need no price, so this runs without a thread.

const MANIFEST: Manifest = {
  name: "paper-net",
  version: "1.0.0",
  author: "agentix",
  hosts: [],
  permissions: [],
  network: { id: "paper", custody: "thread" },
  capabilities: {
    simulated: true,
    fork: true,
    market_data: {
      intervals: ["1m", "5m", "1h", "4h", "1d"],
      quotes: true,
    },
    trade: {
      spot: {
        order_types: ["market", "limit", "stop_loss"],
        brackets: false,
      },
    },
    instruments: {
      kinds: ["spot"],
    },
  },
  tools: {},
};

const ASSETS: [string, string] = ["paper:sol", "paper:usdc"];
const buy = readTrade({ spot: { assets: ASSETS, side: "buy", type: "market", qty: { amount: "1000000000", asset: "paper:sol", decimals: 9 } } });

function world() {
  const db = openDatabase(":memory:");
  migrate(db);
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)").run(
    canonicalHash(MANIFEST),
    MANIFEST.name,
    MANIFEST.version,
    JSON.stringify(MANIFEST),
    Date.now(),
  );
  const { sectorId } = ensureDefaultPaperSector(db);
  const { orb } = ensureDefaultOrb(db, sectorId, { name: "Limits Orb", thread: "paper-net", startingUsdc: 10000 });
  connected(db, orb.id, "acct-limits");
  post(db, {
    sectorId,
    orbId: orb.id,
    seq: 1,
    entry: "opening-balance",
    legs: [
      { account: "external", money: { asset: "paper:usdc", amount: "-10000000000", decimals: 6 } },
      { account: "asset:paper:usdc", money: { asset: "paper:usdc", amount: "10000000000", decimals: 6 } },
    ],
  });
  let n = 0;
  const mission = (state = "exploring") =>
    Number(
      db
        .query("INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 'user', ?, ?, ?, ?)")
        .run(sectorId, state, `cmd-${++n}`, `hash-${n}`, Date.now()).lastInsertRowid,
    );
  return { db, sectorId, orbId: orb.id, mission };
}

function refusal(fn: () => unknown): Refused | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof Refused) return e;
    throw e;
  }
  return undefined;
}

describe("limits set on a sector or an orb", () => {
  test("no limits: a new mission and an entry both pass", () => {
    const { db, orbId, mission } = world();
    expect(refusal(() => checkStart(db, { orb_id: orbId, assets: ASSETS, mode: "spot" }))).toBeUndefined();
    expect(refusal(() => admitEntry(db, mission(), orbId, buy, { kind: "user" }))).toBeUndefined();
  });

  test("sector: missions holding at once", () => {
    const { db, sectorId, orbId, mission } = world();
    mission("live"); // only missions that hold something count
    setSectorPolicy(db, sectorId, { max_open_missions: 1 });
    const r = refusal(() => checkStart(db, { orb_id: orbId, assets: ASSETS, mode: "spot" }));
    expect(r?.step).toBe("policy");
    expect(r?.message).toContain("1 open missions");
    setSectorPolicy(db, sectorId, { max_open_missions: 2 });
    expect(refusal(() => checkStart(db, { orb_id: orbId, assets: ASSETS, mode: "spot" }))).toBeUndefined();
  });

  test("sector: trades per mission", () => {
    const { db, sectorId, orbId, mission } = world();
    const m = mission();
    setSectorPolicy(db, sectorId, { max_trades_per_run: 1 });
    expect(refusal(() => admitEntry(db, m, orbId, buy, { kind: "user" }))).toBeUndefined();
    const r = refusal(() => admitEntry(db, m, orbId, buy, { kind: "user" }));
    expect(r?.step).toBe("policy");
    expect(r?.message).toContain("1 trades per run");
  });

  test("sector and orb: trades a day", () => {
    const { db, sectorId, orbId, mission } = world();
    setSectorPolicy(db, sectorId, { max_trades_per_day: 1 });
    expect(refusal(() => admitEntry(db, mission(), orbId, buy, { kind: "user" }))).toBeUndefined();
    expect(refusal(() => admitEntry(db, mission(), orbId, buy, { kind: "user" }))?.message).toContain("sector is at its limit of 1 trades per day");

    setSectorPolicy(db, sectorId, {});
    setOrbPolicy(db, getOrb(db, orbId), { max_trades_per_day: 1 });
    expect(refusal(() => admitEntry(db, mission(), orbId, buy, { kind: "user" }))?.message).toContain("orb is at its limit of 1 trades per day");
  });

  test("a limit never blocks closing what a mission holds", () => {
    const { db, sectorId, orbId, mission } = world();
    const m = mission();
    const a = admitEntry(db, m, orbId, buy, { kind: "user" });
    db.query("UPDATE actions SET state = 'done' WHERE id = ?").run(a.id);
    db.query("UPDATE missions SET state = 'live' WHERE id = ?").run(m);
    setSectorPolicy(db, sectorId, { max_open_missions: 0, max_trades_per_run: 0, max_trades_per_day: 0 });
    setOrbPolicy(db, getOrb(db, orbId), { max_trades_per_day: 0 });
    expect(refusal(() => admitClose(db, m, { kind: "user" }))).toBeUndefined();
  });
});
