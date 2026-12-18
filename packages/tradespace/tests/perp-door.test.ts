import { describe, expect, test } from "bun:test";
import { canonicalHash, Refused } from "@agentix/kernel";
import { readTrade } from "@agentix/modes";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import { admitEntry, connected, ensureDefaultOrb, ensureDefaultPaperSector, type Manifest } from "../src/index";

// A perp thread's declared settings (docs/reference/modes/perp-isolated/overview.mdx, "A thread declares"):
// the door refuses an open on a side it didn't declare, or at more leverage than it declared.

const manifest = (settings: Record<string, unknown>): Manifest =>
  ({
    name: "paper-perp",
    version: "1.0.0",
    author: "agentix",
    hosts: [],
    permissions: [],
    network: { id: "paper", custody: "thread" },
    capabilities: {
      simulated: true,
      fork: true,
      market_data: { intervals: ["1m"], quotes: true },
      trade: { "perp::isolated": { order_types: ["market", "stop_loss"], ...settings } },
      instruments: { kinds: ["perp"] },
    },
    tools: {},
  }) as Manifest;

const ASSETS = ["paper:sol", "paper:usdc"];
const open = (side: string, extra: Record<string, unknown> = {}) =>
  readTrade({ "perp::isolated": { assets: ASSETS, side, type: "market", qty: { amount: "1000", asset: "contract:paper:sol-usdc", decimals: 3 }, ...extra } });

function world(settings: Record<string, unknown>) {
  const m = manifest(settings);
  const db = openDatabase(":memory:");
  migrate(db);
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)").run(canonicalHash(m), m.name, m.version, JSON.stringify(m), Date.now());
  const { sectorId } = ensureDefaultPaperSector(db);
  const { orb } = ensureDefaultOrb(db, sectorId, { name: "Perp Orb", thread: "paper-perp", startingUsdc: 10000 });
  connected(db, orb.id, "acct-perp");
  let n = 0;
  const mission = () =>
    Number(
      db
        .query("INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 'user', 'exploring', ?, ?, ?)")
        .run(sectorId, `cmd-${++n}`, `hash-${n}`, Date.now()).lastInsertRowid,
    );
  const enter = (t: ReturnType<typeof open>) => {
    try {
      admitEntry(db, mission(), orb.id, t, { kind: "user" });
      return undefined;
    } catch (e) {
      if (e instanceof Refused) return e;
      throw e;
    }
  };
  return { enter };
}

describe("the door holds a perp open to the thread's declared sides and max_leverage", () => {
  test("a long-only thread refuses a short open, and takes a long", () => {
    const { enter } = world({ sides: ["long"] });
    expect(enter(open("long"))).toBeUndefined();
    const r = enter(open("short"));
    expect(r?.step).toBe("kind");
    expect(r?.message).toBe("paper-perp doesn't declare short on perp::isolated");
  });

  test("no sides declared: both sides open", () => {
    const { enter } = world({});
    expect(enter(open("long"))).toBeUndefined();
    expect(enter(open("short"))).toBeUndefined();
  });

  test("leverage above the declared max_leverage is refused; at or under it, and with none asked, passes", () => {
    const { enter } = world({ max_leverage: 10 });
    expect(enter(open("long", { leverage: 10 }))).toBeUndefined();
    expect(enter(open("long"))).toBeUndefined();
    const r = enter(open("short", { leverage: 11 }));
    expect(r?.step).toBe("kind");
    expect(r?.message).toBe("paper-perp declares at most 10x on perp::isolated, and this asks 11x");
  });
});
