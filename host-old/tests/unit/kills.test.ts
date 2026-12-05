// Build plan 1.1: the kill switch, against docs/reference/laws/kill-switch.mdx. Each rule on the page, and
// every level against every action, on real rows through the door's own functions.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { fillLegs, post } from "../../src/trading/books";
import { admitClose, admitStop, checkStart, Refused } from "../../src/trading/door";
import { append, type By } from "../../src/trading/journal";
import { type Act, KillRefused, killsOver, type Level, levelOf, liftKill, missionTarget, orbTarget, raiseKill, refusal, standingKills } from "../../src/trading/kills";
import { openIssues, syncIssues } from "../../src/reflex/adjustments";
import { actionsOf, getMission } from "../../src/trading/positions";
import { noticeSilence } from "../../src/reflex/reconcile";
import { STATEMENT_SILENT_MS } from "../../src/composition/host";

const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
const USER: By = { kind: "user" };
const HOST: By = { kind: "host" };
const REFLEX: By = { kind: "host" };
const MANAGER: By = { kind: "scout" };
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };

/**
 * One sector. Orb 1 runs release rel-a and holds missions 1 (deployment 7, 10 held) and 2 (5 held);
 * orb 2 runs rel-b and holds mission 3 (4 held). Every entry is done and filled.
 */
function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  for (const [orb, rel] of [[1, "rel-a"], [2, "rel-b"]] as const) {
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (?, 1, ?, 'paper-net', 'Main', 'connected', ?)", [orb, `c-o${orb}`, now]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', ?, 'installed', ?)", [rel, `fault-dex-${orb}`, MANIFEST, now]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (?, (SELECT sector_id FROM orbs WHERE id = ?), 'fault-dex', ?, 'attached', ?)", [orb, orb, rel, now]); db.run("UPDATE orbs SET instance_id = ? WHERE id = ?", [orb, orb]);
  }
  const mission = (id: number, orb: number, assets: readonly string[], held: string, deployment: number | null) => {
    db.run(
      "INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, ?, 'user', 'live', ?, 'x', ?)",
      [id, deployment, `c-m${id}`, now]
    );
    db.run(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)",
      [`act_e${id}`, orb, id, orb, JSON.stringify({ spot: { assets, side: "buy", qty: { ...QTY, amount: held }, type: "market" } }), `act_e${id}`, now]
    );
    // A fill goes into the journal and the books together, as the door's record of it does.
    const qty = { ...QTY, amount: held };
    const seq = append(db, { sector_id: 1, mission_id: id, type: "fill", by: { kind: "door" }, cause: `act_e${id}`, content: { action_id: `act_e${id}`, mission_id: id, assets, trade: { spot: { assets, side: "buy", qty, type: "market" } }, qty, price: "100", simulated: true } });
    post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:act_e${id}:${seq}`, legs: fillLegs({ missionId: id, opens: true, qty }) });
  };
  mission(1, 1, ["x:a", "x:USDC"], "10", 7);
  mission(2, 1, ["x:b", "x:USDC"], "5", null);
  mission(3, 2, ["x:c", "x:USDC"], "4", null);
  const m = (id: number) => getMission(db, id)!;
  const over = (id: number) => levelOf(killsOver(db, missionTarget(db, m(id))));
  const press = (scope: Parameters<typeof raiseKill>[2]["scope"], level: Level) => raiseKill(db, 1, { reason: "pressed", scope, level, detail: crypto.randomUUID(), why: `pressed ${level}` }, USER);
  return { db, m, over, press };
}

describe("the registry", () => {
  // proves: laws/kill-switch.6, laws/kill-switch.10
  test("a kill is raised by whoever its reason lists, and is on the record with who and why (rules 6 and 10)", () => {
    const { db, press } = world();
    const k = press({ kind: "orb", id: 1 }, "freeze");
    expect(standingKills(db, 1)).toEqual([{ ...k, by: "user", lifter: "you" }]);
    const entry = db.query("SELECT by_kind, content FROM journal WHERE type = 'kill'").get() as { by_kind: string; content: string };
    expect(entry.by_kind).toBe("user");
    expect(JSON.parse(entry.content)).toMatchObject({ reason: "pressed", level: "freeze", why: "pressed freeze" });
  });

  // proves: laws/kill-switch.4
  // the standing list names the declared lifter (9.3 Q2)
  test("standing kills name their lifter from the registry", () => {
    const { db, press } = world();
    press({ kind: "sector", id: 1 }, "reduce");
    raiseKill(db, 1, { reason: "threshold_reduce", scope: { kind: "sector", id: 1 }, why: "x" }, HOST);
    const lifters = Object.fromEntries(standingKills(db, 1).map((k) => [k.reason, k.lifter]));
    expect(lifters).toEqual({ pressed: "you", threshold_reduce: "condition" });
  });

  test("a raiser, scope or level the reason doesn't list is refused", () => {
    const { db } = world();
    const sector = { kind: "sector", id: 1 } as const;
    expect(() => raiseKill(db, 1, { reason: "threshold_reduce", scope: sector, why: "x" }, USER)).toThrow(KillRefused);
    expect(() => raiseKill(db, 1, { reason: "unanswering", scope: sector, why: "x" }, HOST)).toThrow(KillRefused);
    expect(() => raiseKill(db, 1, { reason: "unanswering", scope: { kind: "orb", id: 1 }, level: "freeze", why: "x" }, HOST)).toThrow(KillRefused);
    expect(standingKills(db, 1)).toEqual([]);
  });

  // proves: laws/kill-switch.7
  test("an agent can't raise flatten, and can't lift anything (rule 7)", () => {
    const { db, press } = world();
    expect(() => raiseKill(db, 1, { reason: "pressed", scope: { kind: "sector", id: 1 }, level: "flatten", why: "x" }, MANAGER)).toThrow(KillRefused);
    const k = press({ kind: "sector", id: 1 }, "reduce");
    expect(() => liftKill(db, 1, k.id, "x", MANAGER, "asLifter")).toThrow(KillRefused);
    expect(() => liftKill(db, 1, k.id, "x", { kind: "scout" }, "conditionMet")).toThrow(KillRefused);
  });

  test("raising one that already stands keeps one", () => {
    const { db } = world();
    const k = { reason: "unanswering", scope: { kind: "orb", id: 1 }, detail: "fault-dex", why: "x" } as const;
    raiseKill(db, 1, k, HOST);
    raiseKill(db, 1, k, HOST);
    expect(standingKills(db, 1)).toHaveLength(1);
  });
});

describe("a set, not a flag (rule 2)", () => {
  // proves: laws/kill-switch.2
  test("the strongest level over a thing wins, and a thing is covered by every scope above it", () => {
    const { over, press } = world();
    press({ kind: "sector", id: 1 }, "reduce");
    press({ kind: "orb", id: 1 }, "freeze");
    expect(over(1)).toBe("freeze");
    expect(over(3)).toBe("reduce");
  });

  // proves: laws/kill-switch.2
  test("a mission, a strategy and a release cover only what they name", () => {
    const { over, press } = world();
    press({ kind: "mission", id: 2 }, "flatten");
    expect([over(1), over(2), over(3)]).toEqual([null, "flatten", null]);
    press({ kind: "strategy", id: 7 }, "reduce");
    expect([over(1), over(2), over(3)]).toEqual(["reduce", "flatten", null]);
    press({ kind: "release", hash: "rel-b" }, "freeze");
    expect([over(1), over(2), over(3)]).toEqual(["reduce", "flatten", "freeze"]);
  });
});

describe("lifting", () => {
  // proves: laws/kill-switch.3
  test("lifting ends one kill only: the orb's still stands when the sector's lifts (rule 3)", () => {
    const { db, over, press } = world();
    const sector = press({ kind: "sector", id: 1 }, "reduce");
    press({ kind: "orb", id: 1 }, "reduce");
    liftKill(db, 1, sector.id, "done", USER, "asLifter");
    expect([over(1), over(3)]).toEqual(["reduce", null]);
  });

  // proves: laws/kill-switch.4
  test("only the declared lifter lifts: you can't lift one that ends on its own condition (rule 4)", () => {
    const { db } = world();
    const breach = raiseKill(db, 1, { reason: "threshold_reduce", scope: { kind: "sector", id: 1 }, detail: "t", why: "breached" }, REFLEX);
    expect(() => liftKill(db, 1, breach.id, "x", USER, "asLifter")).toThrow(KillRefused);
    expect(liftKill(db, 1, breach.id, "clear", REFLEX, "conditionMet")).toBe(true);
    const flat = raiseKill(db, 1, { reason: "threshold_flatten", scope: { kind: "sector", id: 1 }, detail: "t", why: "breached" }, REFLEX);
    expect(() => liftKill(db, 1, flat.id, "clear", REFLEX, "conditionMet")).toThrow(KillRefused);
    expect(liftKill(db, 1, flat.id, "you looked", USER, "asLifter")).toBe(true);
    expect(standingKills(db, 1)).toEqual([]);
  });
});

describe("every level against every action", () => {
  const ACTS: Act[] = ["start", "close", "close_part", "arm_stop"];
  // The page's table, for you and for a manager. true = it may go.
  const TABLE: Record<"none" | Level, Record<Act, [you: boolean, manager: boolean]>> = {
    none: { start: [true, true], close: [true, true], close_part: [true, true], arm_stop: [true, true] },
    reduce: { start: [false, false], close: [true, true], close_part: [true, true], arm_stop: [true, true] },
    flatten: { start: [false, false], close: [true, false], close_part: [true, false], arm_stop: [false, false] },
    freeze: { start: [false, false], close: [false, false], close_part: [false, false], arm_stop: [false, false] },
  };

  test("the rule, as the table says", () => {
    for (const [level, row] of Object.entries(TABLE) as ["none" | Level, Record<Act, [boolean, boolean]>][]) {
      for (const act of ACTS) {
        const lvl = level === "none" ? null : level;
        expect([refusal(lvl, act, "user") === null, refusal(lvl, act, "scout") === null]).toEqual(row[act]);
      }
    }
  });

  test("through the door, on real rows", () => {
    for (const level of ["none", "reduce", "flatten", "freeze"] as const) {
      const go = (f: () => unknown) => {
        try {
          f();
          return true;
        } catch (error) {
          if (error instanceof Refused) return false;
          throw error;
        }
      };
      const w = (setup?: (x: ReturnType<typeof world>) => void) => {
        const x = world();
        if (level !== "none") x.press({ kind: "orb", id: 1 }, level);
        setup?.(x);
        return x;
      };
      let x = w();
      expect([level, go(() => checkStart(x.db, { orb_id: 1, assets: ["x:new", "x:USDC"], mode: "spot" }))]).toEqual([level, TABLE[level].start[0]]);
      x = w();
      expect([level, go(() => admitClose(x.db, 1, USER))]).toEqual([level, TABLE[level].close[0]]);
      x = w();
      expect([level, go(() => admitClose(x.db, 1, MANAGER))]).toEqual([level, TABLE[level].close[1]]);
      x = w();
      expect([level, go(() => admitClose(x.db, 1, USER, 3n))]).toEqual([level, TABLE[level].close_part[0]]);
      x = w();
      expect([level, go(() => admitStop(x.db, 1, "90", USER))]).toEqual([level, TABLE[level].arm_stop[0]]);
      // Another orb is untouched by a kill on this one.
      x = w();
      expect(go(() => admitClose(x.db, 3, USER))).toBe(true);
    }
  });

  test("under flatten a part close closes the whole", () => {
    const { db, press } = world();
    press({ kind: "orb", id: 1 }, "flatten");
    const close = admitClose(db, 1, USER, 3n)![0]!;
    expect((close.trade as any).spot.qty.amount).toBe("10");
  });

  // proves: laws/kill-switch.9
  test("raising reduce leaves a resting stop alone (rule 9)", () => {
    const { db, press } = world();
    const stop = admitStop(db, 1, "90", USER);
    db.run("UPDATE actions SET state = 'resting' WHERE id = ?", [stop.id]);
    const before = actionsOf(db, 1);
    press({ kind: "orb", id: 1 }, "reduce");
    expect(actionsOf(db, 1)).toEqual(before);
    expect(orbTarget(db, 1, 1).releases).toEqual(["rel-a"]);
  });
});

describe("an outside assistant", () => {
  test("an assistant can stop things, and never lift one, even one it raised", () => {
    const { db } = world();
    const by = { kind: "compliance" as const };
    const k = raiseKill(db, 1, { reason: "finding", scope: { kind: "orb", id: 1 }, level: "reduce", why: "x" }, by);
    expect(k.by).toBe("compliance");
    expect(() => liftKill(db, 1, k.id, "no", by, "asLifter")).toThrow("never start them again");
    expect(() => raiseKill(db, 1, { reason: "pressed", scope: { kind: "orb", id: 1 }, level: "flatten", why: "x" }, by)).toThrow(KillRefused);
  });
});

describe("close_failed", () => {
  // proves: composer/overview.19, laws/reconciliation.1
  test("raising close_failed on a mission sets reduce on that mission only, opens an issue, isn't lifted by the host, and is lifted by the user", () => {
    const { db, over } = world();
    const k = raiseKill(db, 1, { reason: "close_failed", scope: { kind: "mission", id: 1 }, why: "close failed 3 times" }, HOST);
    expect(k.level).toBe("reduce");
    expect([over(1), over(2), over(3)]).toEqual(["reduce", null, null]);
    syncIssues(db, 1);
    const issues = openIssues(db, 1);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "close_failed", mission_id: 1 });
    expect(() => liftKill(db, 1, k.id, "clear", HOST, "conditionMet")).toThrow(KillRefused);
    expect(() => liftKill(db, 1, k.id, "done", HOST, "asLifter")).toThrow(KillRefused);
    expect(liftKill(db, 1, k.id, "you looked", USER, "asLifter")).toBe(true);
    expect(standingKills(db, 1)).toEqual([]);
    // One raise is enough: a second report of the same mission does not raise a second kill.
    raiseKill(db, 1, { reason: "close_failed", scope: { kind: "mission", id: 1 }, why: "close failed 3 times" }, HOST);
    raiseKill(db, 1, { reason: "close_failed", scope: { kind: "mission", id: 1 }, why: "close failed 3 times" }, HOST);
    expect(standingKills(db, 1)).toHaveLength(1);
  });

  test("6.9 spike 1: an orb kill covers only its orb; a strategy kill covers every orb", () => {
    const { db } = world();
    raiseKill(db, 1, { reason: "pressed", scope: { kind: "orb", id: 1 }, level: "reduce", why: "pause orb 1" }, USER);
    expect(levelOf(killsOver(db, { sectorId: 1, orbId: 1, missionId: 1, strategyId: 10 }))).toBe("reduce");
    expect(levelOf(killsOver(db, { sectorId: 1, orbId: 2, missionId: 1, strategyId: 10 }))).toBeNull();
    raiseKill(db, 1, { reason: "pressed", scope: { kind: "strategy", id: 10 }, level: "flatten", why: "stop strategy" }, USER);
    expect(levelOf(killsOver(db, { sectorId: 1, orbId: 1, missionId: 1, strategyId: 10 }))).toBe("flatten");
    expect(levelOf(killsOver(db, { sectorId: 1, orbId: 2, missionId: 1, strategyId: 10 }))).toBe("flatten");
  });
});


describe("6.9 M2b: a position dispute freezes only its own orb's lane", () => {
  const setup = () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-one', 1, 1, 1, 1, 'trade', '{}', 'a-one', 'done', 'user', 1)");
    return db;
  };

  test("an orb-2 dispute freezes orb 2's lane and leaves orb 1 alone", async () => {
    const { raiseKill, killsOver, missionTarget } = await import("../../src/trading/kills");
    const { getMission } = await import("../../src/trading/positions");
    const db = setup();
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "we hold 1 of erc20:eth on orb 2" }, { kind: "host" });
    const m = getMission(db, 1)!;
    const onOrb1 = killsOver(db, missionTarget(db, m, 1));
    const onOrb2 = killsOver(db, missionTarget(db, m, 2));
    expect(onOrb2.some((k) => k.reason === "position_disputed")).toBe(true);
    expect(onOrb1.some((k) => k.reason === "position_disputed")).toBe(false);
  });

  test("a legacy dispute (no orb in the key) freezes the home orb's lane only", async () => {
    const { raiseKill, killsOver, missionTarget } = await import("../../src/trading/kills");
    const { getMission } = await import("../../src/trading/positions");
    const db = setup();
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth" }, { kind: "host" });
    const m = getMission(db, 1)!;
    expect(killsOver(db, missionTarget(db, m, 1)).some((k) => k.reason === "position_disputed")).toBe(true);
    expect(killsOver(db, missionTarget(db, m, 2)).some((k) => k.reason === "position_disputed")).toBe(false);
  });

  test("without a target orb, a dispute still covers its mission", async () => {
    const { raiseKill, killsOver } = await import("../../src/trading/kills");
    const db = setup();
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "on orb 2" }, { kind: "host" });
    expect(killsOver(db, { sectorId: 1, missionId: 1 }).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("mission 1's orb-2 dispute covers neither mission 2 on orb 2 nor an orb-only lookup", async () => {
    const { raiseKill, killsOver, missionTarget, orbTarget } = await import("../../src/trading/kills");
    const { getMission } = await import("../../src/trading/positions");
    const db = setup();
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (2, 1, NULL, 'user', 'live', 'm-2', 'h', 1)");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "on orb 2" }, { kind: "host" });
    const m1 = getMission(db, 1)!;
    const m2 = getMission(db, 2)!;
    expect(killsOver(db, missionTarget(db, m1, 2)).some((k) => k.reason === "position_disputed")).toBe(true);
    expect(killsOver(db, missionTarget(db, m2, 2)).some((k) => k.reason === "position_disputed")).toBe(false);
    expect(killsOver(db, orbTarget(db, 1, 2)).some((k) => k.reason === "position_disputed")).toBe(false);
  });

  test("other kill kinds are untouched: a mission-scoped press still covers every orb", async () => {
    const { raiseKill, killsOver, missionTarget } = await import("../../src/trading/kills");
    const { getMission } = await import("../../src/trading/positions");
    const db = setup();
    raiseKill(db, 1, { reason: "pressed", scope: { kind: "mission", id: 1 }, why: "you pressed it" }, { kind: "user" });
    const m = getMission(db, 1)!;
    expect(killsOver(db, missionTarget(db, m, 1)).some((k) => k.reason === "pressed")).toBe(true);
    expect(killsOver(db, missionTarget(db, m, 2)).some((k) => k.reason === "pressed")).toBe(true);
  });

describe("6.9 M3: entries ride on the decided orb's lane", () => {
  const buy = (assets: string[]) => ({ spot: { assets, side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } });

  test("an orb kill refuses entry on its lane and admits the other", async () => {
    const { db, press } = world();
    const { admitEntry } = await import("../../src/trading/door");
    const { readTrade } = await import("../../src/modes");
    const trade = readTrade(buy(["x:a", "x:USDC"]));
    press({ kind: "orb", id: 1 }, "reduce");
    expect(() => admitEntry(db, 1, 1, trade, USER)).toThrow(Refused);
    expect(admitEntry(db, 1, 2, trade, USER).orb_id).toBe(2);
  });

  test("a strategy kill refuses entry on both lanes", async () => {
    const { db, press } = world();
    const { admitEntry } = await import("../../src/trading/door");
    const { readTrade } = await import("../../src/modes");
    const trade = readTrade(buy(["x:a", "x:USDC"]));
    press({ kind: "strategy", id: 7 }, "reduce");
    expect(() => admitEntry(db, 1, 1, trade, USER)).toThrow(Refused);
    expect(() => admitEntry(db, 1, 2, trade, USER)).toThrow(Refused);
  });

  test("flatten on orb 1 sells only orb 1's trade of a two-orb mission", async () => {
    const { db } = world();
    const { createTrading } = await import("../../src/trading/trading");
    const { actionsOf } = await import("../../src/trading/positions");
    // Give mission 1 a second trade on orb 2, against the same book (entry fill + postings, as the door writes them).
    const qty = { ...QTY, amount: "3" };
    const assets = ["x:a", "x:USDC"] as const;
    const cut = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "act_e1b", content: { action_id: "act_e1b", mission_id: 1, assets, trade: { spot: { assets, side: "buy", qty, type: "market" } }, qty, price: "100", simulated: true } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_e1b', 1, 2, 1, 2, 'trade', ?, 'act_e1b', 'done', 'user', ?)", [JSON.stringify({ spot: { assets, side: "buy", qty, type: "market" } }), Date.now()]);
    post(db, { sectorId: 1, orbId: 2, seq: cut, entry: `fill:act_e1b:${cut}`, legs: fillLegs({ missionId: 1, opens: true, qty }) });
    const instrument = (assets: string[]) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" });
    const sandboxes: any = { gateOf: () => null, instrument: async (_scope: any, assets: any) => instrument(assets), ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => ({ action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true }) };
    const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    await trading.exitScope(1, { kind: "orb", id: 1 }, USER);

    const sells = actionsOf(db, 1).filter((a) => a.mission_id === 1 && a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell");
    expect(sells.length).toBe(1);
    expect(sells[0]!.orb_id).toBe(1);
  });

  describe("round 2 (review #1 P1s)", () => {
    const sellsOf = (db: any, missionId: number) => actionsOf(db, missionId).filter((a: any) => a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell" && (a.trade as any)?.spot?.type !== "stop_loss");
    function secondTrade(db: any, qty: string, assets: readonly string[] = ["x:a", "x:USDC"]) {
      const q = { ...QTY, amount: qty };
      const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: `act_e1b`, content: { action_id: "act_e1b", mission_id: 1, assets, trade: { spot: { assets, side: "buy", qty: q, type: "market" } }, qty: q, price: "100", simulated: true } });
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_e1b', 1, 2, 1, 2, 'trade', ?, 'act_e1b', 'done', 'user', ?)", [JSON.stringify({ spot: { assets, side: "buy", qty: q, type: "market" } }), Date.now()]);
      post(db, { sectorId: 1, orbId: 2, seq, entry: `fill:act_e1b:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: q }) });
    }
    const stub = (stepFor: (assets: string[]) => string = (assets) => (assets[0] === "x:b" ? "10" : "1")) => (({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: stepFor(assets), min_qty: "1", tick_size: "1" }), ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any);

    test("standing orb-1 kill + sweepOnce leaves orb 2 unsold and the mission live", async () => {
      const { db, press } = world();
      secondTrade(db, "3");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      press({ kind: "orb", id: 1 }, "flatten");
      const trading = createTrading({ db: () => db, sandboxes: stub(), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.exitScope(1, { kind: "orb", id: 1 }, USER);
      await trading.sweepOnce();
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 2)).toHaveLength(0);
      expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    });

    test("a stop cancel completing inside exitScope sells orb 1 only, and the sell lands", async () => {
      const { db } = world();
      secondTrade(db, "3");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf, actionsOf } = await import("../../src/trading/positions");
      // A resting stop on the orb-1 trade (act_e1), and its ask result resting.
      const stopTrade = { spot: { assets: ["x:a", "x:USDC"], side: "sell", qty: { ...QTY, amount: "5" }, type: "stop_loss", trigger_price: "90" } };
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_stop1', 1, 1, 1, 1, 'trade', ?, 'act_stop1', 'sent', 'user', ?)", [JSON.stringify(stopTrade), Date.now()]);
      const trading = createTrading({ db: () => db, sandboxes: ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async (_scope: any, _kind: string, input: any) => ({ state: "cancelled", action_id: input?.action_id, at: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.exitScope(1, { kind: "orb", id: 1 }, USER);
      // The cancel completed, and the sell after it landed on orb 1 only.
      expect(actionsOf(db, 1).find((a: any) => a.id === "act_stop1")!.state).toBe("done");
      const sold = sellsOf(db, 1).find((a: any) => a.orb_id === 1);
      expect(sold).toBeDefined();
      expect(sold!.id).not.toBe("act_stop1");
      expect(sold!.state).toBe("done");
      expect(sellsOf(db, 1).filter((a: any) => a.orb_id === 2)).toHaveLength(0);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    });

    test("a dust-sized orb-2 holding is untouched by the orb-1 exit (no dust posted, no settle)", async () => {
      const { db } = world();
      // Orb-2 trade holds 3 against a lot step of 10: fit 0, so closer to 'dust left'.
      secondTrade(db, "3", ["x:b", "x:USDC"]);
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const trading = createTrading({ db: () => db, sandboxes: stub(), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.exitScope(1, { kind: "orb", id: 1 }, USER);
      // The covered lane sold fully: orb 1 has nothing left.
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      expect((db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'position.dust' AND mission_id = 1").get() as { n: number }).n).toBe(0);
      expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    });
  });

  describe("round 3 (review #2 P1s)", () => {
    const sellsOf = (db: any, missionId: number) => actionsOf(db, missionId).filter((a: any) => a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell" && (a.trade as any)?.spot?.type === "market");
    function secondTrade(db: any, qty: string, assets: readonly string[] = ["x:a", "x:USDC"], id = "act_e1b", orb = 2) {
      const q = { ...QTY, amount: qty };
      const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: id, content: { action_id: id, mission_id: 1, assets, trade: { spot: { assets, side: "buy", qty: q, type: "market" } }, qty: q, price: "100", simulated: true } });
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, 1, ?, 'trade', ?, ?, 'done', 'user', ?)", [id, orb, orb, JSON.stringify({ spot: { assets, side: "buy", qty: q, type: "market" } }), id, Date.now()]);
      post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:${id}:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: q }) });
    }

    test("a scoped drive on a live mission never dusts a frozen orb's holding", async () => {
      const { db, press } = world();
      secondTrade(db, "3", ["x:b", "x:USDC"]);
      press({ kind: "orb", id: 2 }, "freeze");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const stub = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: (assets[0] === "x:b" ? "10" : "1"), min_qty: "1", tick_size: "1" }), ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;
      const trading = createTrading({ db: () => db, sandboxes: stub, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.exitScope(1, { kind: "mission", id: 1 }, USER);
      // The frozen lane was skipped entirely: no dust, no sale. The covered lane sold flat.
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      expect((db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'position.dust' AND mission_id = 1").get() as { n: number }).n).toBe(0);
    });

    test("a delayed cancellation replays the scoped drive: the one-shot lane exit still lands", async () => {
      const { db } = world();
      secondTrade(db, "3");
      const stopTrade = { spot: { assets: ["x:a", "x:USDC"], side: "sell", qty: { ...QTY, amount: "5" }, type: "stop_loss", trigger_price: "90" } };
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_stop1', 1, 1, 1, 1, 'trade', ?, 'act_stop1', 'sent', 'user', ?)", [JSON.stringify(stopTrade), Date.now()]);
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      let asks = 0;
      const sandboxes = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async (_scope: any, _kind: string, input: any) => { const resting = asks < 1; asks++; return { state: resting ? "resting" : "cancelled", action_id: input?.action_id, at: Date.now() }; }, statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.exitScope(1, { kind: "orb", id: 1 }, USER);
      // Stop still resting: the immediate ask does not see it cancelled, so no sell can go out yet.
      expect(sellsOf(db, 1)).toHaveLength(0);
      await trading.sweepOnce();
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 1)).toHaveLength(1);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
    });

    test("a whole-mission close with a resting stop in the way sells both orbs, not just the first stop's lane", async () => {
      const { db } = world();
      secondTrade(db, "3");
      const stopTrade = { spot: { assets: ["x:a", "x:USDC"], side: "sell", qty: { ...QTY, amount: "5" }, type: "stop_loss", trigger_price: "90" } };
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_stop1', 1, 1, 1, 1, 'trade', ?, 'act_stop1', 'sent', 'user', ?)", [JSON.stringify(stopTrade), Date.now()]);
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      let asks = 0;
      const sandboxes = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async (_scope: any, _kind: string, input: any) => { const resting = asks < 1; asks++; return { state: resting ? "resting" : "cancelled", action_id: input?.action_id, at: Date.now() }; }, statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.close(1, undefined, USER);
      // The whole-mission close hits orb 1's stop first; only the cancel landed so far.
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 2)).toHaveLength(0);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      await trading.sweepOnce();
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 1)).toHaveLength(1);
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 2)).toHaveLength(1);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
    });

    test("an in-flight, not-yet-filled entry on an uncovered orb keeps the mission live", async () => {
      const { db } = world();
      const inflight = { spot: { assets: ["x:a", "x:USDC"], side: "buy", qty: { ...QTY, amount: "3" }, type: "market" } };
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_e1c', 1, 2, 1, 2, 'trade', ?, 'act_e1c', 'sent', 'user', ?)", [JSON.stringify(inflight), Date.now()]);
      const { createTrading } = await import("../../src/trading/trading");
      const sandboxes = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => ({ action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }) }) as any;
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.exitScope(1, { kind: "orb", id: 1 }, USER);
      expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    });
    });
  });

  describe("round 4 (review #3 P1s)", () => {
    const sellsOf = (db: any, missionId: number) => actionsOf(db, missionId).filter((a: any) => a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell" && (a.trade as any)?.spot?.type === "market");
    function secondTrade(db: any, qty: string, assets: readonly string[] = ["x:a", "x:USDC"], id = "act_e1b", orb = 2) {
      const q = { ...QTY, amount: qty };
      const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: id, content: { action_id: id, mission_id: 1, assets, trade: { spot: { assets, side: "buy", qty: q, type: "market" } }, qty: q, price: "100", simulated: true } });
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, 1, ?, 'trade', ?, ?, 'done', 'user', ?)", [id, orb, orb, JSON.stringify({ spot: { assets, side: "buy", qty: q, type: "market" } }), id, Date.now()]);
      post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:${id}:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: q }) });
    }
    const stub = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;

    test("a partial close on one lane never becomes a mission-wide retry", async () => {
      const { db } = world();
      secondTrade(db, "3");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const trading = createTrading({ db: () => db, sandboxes: stub, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.close(1, undefined, USER, { orbId: 1 });
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      await trading.sweepOnce();
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 2)).toHaveLength(0);
    });

    test("later lane intents union instead of erasing an unsettled one", async () => {
      const { db } = world();
      secondTrade(db, "3");
      const stopTrade = { spot: { assets: ["x:a", "x:USDC"], side: "sell", qty: { ...QTY, amount: "5" }, type: "stop_loss", trigger_price: "90" } };
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_stop1', 1, 1, 1, 1, 'trade', ?, 'act_stop1', 'sent', 'user', ?)", [JSON.stringify(stopTrade), Date.now()]);
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      let asks = 0;
      const sandboxes = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async (_scope: any, _kind: string, input: any) => { const resting = asks < 1; asks++; return { state: resting ? "resting" : "cancelled", action_id: input?.action_id, at: Date.now() }; }, statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      // Lane 1's exit waits on the resting stop; lane 2 settles immediately.
      await trading.exitScope(1, { kind: "orb", id: 1 }, USER);
      await trading.exitScope(1, { kind: "orb", id: 2 }, USER);
      await trading.sweepOnce();
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 1)).toHaveLength(1);
      expect(sellsOf(db, 1).filter((a) => a.orb_id === 2)).toHaveLength(1);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
    });

    test("a freeze raised mid-fitting stops a dust posting on that lane", async () => {
      const { db } = world();
      const { press } = worldHelpers(db);
      secondTrade(db, "3", ["x:b", "x:USDC"]);
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      let fitted = false;

      const sandboxes = ({ instrument: async (_scope: any, assets: any) => { if (!fitted) { fitted = true; press({ kind: "orb", id: 2 }, "freeze"); } return { assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: assets[0] === "x:b" ? "10" : "1", min_qty: "1", tick_size: "1" }; }, ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      db.run("UPDATE missions SET state = 'closing' WHERE id = 1");
      // The sweep's first drive raises the freeze itself mid-fitting, the report above.
      await trading.sweepOnce();
      expect((db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'position.dust' AND mission_id = 1").get() as { n: number }).n).toBe(0);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
    });

    describe("round 6 (helper review #5, Gemini)", () => {
      const sellsOf2 = (db: any, missionId: number) => actionsOf(db, missionId).filter((a: any) => a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell" && (a.trade as any)?.spot?.type === "market");
      function tradeOn2(db: any, qty: string, assets: readonly string[], id: string, orb = 2, missionId = 1) {
        const q = { ...QTY, amount: qty };
        const seq = append(db, { sector_id: 1, mission_id: missionId, type: "fill", by: { kind: "door" }, cause: id, content: { action_id: id, mission_id: missionId, assets, trade: { spot: { assets, side: "buy", qty: q, type: "market" } }, qty: q, price: "100", simulated: true } });
        db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)", [id, orb, missionId, orb, JSON.stringify({ spot: { assets, side: "buy", qty: q, type: "market" } }), id, Date.now()]);
        post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:${id}:${seq}`, legs: fillLegs({ missionId, opens: true, qty: q }) });
      }
      function stopOn(db: any, id: string, qty: string, assets: readonly string[], orb: number) {
        const t = { spot: { assets, side: "sell", qty: { ...QTY, amount: qty }, type: "stop_loss", trigger_price: "90" } };
        db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, 1, ?, 'trade', ?, ?, 'sent', 'user', ?)", [id, orb, orb, JSON.stringify(t), id, Date.now()]);
      }
      const stub2 = (asks: { n: number }) => ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async (_scope: any, _kind: string, input: any) => { asks.n++; return { state: "cancelled", action_id: input?.action_id, at: Date.now() }; }, statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;

      test("round 6 #1: a coin-scoped close with a resting stop never sells a sibling coin when the cancel completes", async () => {
        const { db } = world();
        tradeOn2(db, "3", ["x:b", "x:USDC"], "act_e1c", 1); // Coin B on orb 1
        stopOn(db, "act_stopA", "10", ["x:a", "x:USDC"], 1); // resting stop on Coin A
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub2({ n: 0 }), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        // Coin A held 10 (world), Coin B held 3. Close only A; the cancel completion carries the intent's scope.
        await trading.close(1, undefined, USER, { orbId: 1, coin: ["x:a", "x:USDC"] });
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(3n);
        expect(sellsOf2(db, 1)).toHaveLength(1);
      });

      test("round 6 #2: cancel completion on a whole intent drives every orb, not an empty set", async () => {
        const { db } = world();
        tradeOn2(db, "3", ["x:b", "x:USDC"], "act_e1b", 2);
        stopOn(db, "act_stop1", "5", ["x:a", "x:USDC"], 1);
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub2({ n: 0 }), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        // A whole-mission close with a resting stop: the cancel completes the whole intent; orb 2 sells too.
        await trading.close(1, undefined, USER);
        await trading.sweepOnce();
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
      });

      test("round 6 #2b: cancel completion never resurrects a done lane", async () => {
        const { db } = world();
        const { press } = worldHelpers(db);
        tradeOn2(db, "3", ["x:b", "x:USDC"], "act_e1b", 2);
        stopOn(db, "act_stop2", "3", ["x:b", "x:USDC"], 2);
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub2({ n: 0 }), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        press({ kind: "orb", id: 2 }, "freeze");
        await trading.exitScope(1, { kind: "mission", id: 1 }, USER); // orb 1 sells; frozen orb 2 untouched (intent {1,2})
        await trading.sweepOnce(); // orb 1 settled → done; orb 2 open (frozen hold)
        tradeOn2(db, "5", ["x:a", "x:USDC"], "act_e1d", 1); // fresh entry on the done lane
        const { standingKills: sk, liftKill: lk } = await import("../../src/trading/kills");
        const frozen = sk(db, 1).find((k: any) => k.level === "freeze");
        if (frozen) lk(db, 1, frozen.id, "healed", USER, "asLifter");
        // Orb 2's stop cancels on the next drive; its completion must drive only the open lane.
        await trading.exitScope(1, { kind: "orb", id: 2 }, USER);
        await trading.sweepOnce();
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(5n);
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
      });

      test("round 6 #4: a standing flatten registered into a pending manual intent, lifted mid-flight, still opens every lane the union covers", async () => {
        const { db } = world();
        const { press } = worldHelpers(db);
        tradeOn2(db, "3", ["x:b", "x:USDC"], "act_e1b", 2); // orb-2 holding for the flatten scope
        stopOn(db, "act_stopA", "10", ["x:a", "x:USDC"], 1); // resting stop gating A's sale
        let restingLeft = 1;
        const asks = { n: 0 };
        const sandboxes: any = {
          instrument: async (_s: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }),
          ask: async (_s: any, _k: string, input: any) => { asks.n++; return { state: restingLeft-- > 0 ? "resting" : "cancelled", action_id: input?.action_id, at: Date.now() }; },
          statementOf: async () => null,
          call: async (_s: any, _kk: string, input: any) => { if (_kk === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; },
        };
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        // A coin-scoped close on orb 1 registers its intent before anything is sent, then waits
        // on the resting stop's cancellation; the sale only lands once the cancel completes.
        const closed = trading.close(1, undefined, USER, { orbId: 1, coin: ["x:a", "x:USDC"] });
        for (let i = 0; i < 100 && asks.n < 1; i++) await new Promise((r) => setImmediate(r)); // ladder at its first ask
        const flatten = press({ kind: "orb", id: 2 }, "flatten"); // standing flatten on orb 2
        await trading.exitScope(1, { kind: "orb", id: 2 }, USER, true, flatten.id); // as the sweep runs it: registers into the manual intent
        liftKill(db, 1, flatten.id, "done", USER, "asLifter"); // lift must NOT drop the manual close
        await trading.sweepOnce(); // the sweep asks the stop; the manual intent drives the sale
        await closed;
        // The manual orb-1 close kept landing through the lift: A sold flat, and orb 2's
        // flatten sold its own lane too (the union covers both lanes, whatever the intent's coin).
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
      });

      test("round 6 #3: a broader close clears an earlier coin-scoped intent's coin", async () => {
        const { db } = world();
        tradeOn2(db, "3", ["x:c", "x:USDC"], "act_e1c", 1); // Coin B (distinct coin, same venue)
        stopOn(db, "act_stopB", "3", ["x:c", "x:USDC"], 1); // resting stop on Coin B
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const { actionsOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub2({ n: 0 }), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        await trading.close(1, undefined, USER, { orbId: 1, coin: ["x:a", "x:USDC"] }); // sell A, keep coin-scoped intent
        await trading.close(1, undefined, USER); // whole close clears the coin; B's stop cancels, B sells
        
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
        expect(positionOf(db, 1, "paper:sol", 1)).toBe(0n); // noise asset: never booked
      });
    });

    function worldHelpers(db: any) {
      return { press: (scope: any, level: any) => raiseKill(db, 1, { reason: "pressed", scope, level, detail: crypto.randomUUID(), why: `pressed ${level}` }, USER) };
    }

});

  describe("round 5 (review #4 P1s)", () => {
    const sellsOf = (db: any, missionId: number) => actionsOf(db, missionId).filter((a: any) => a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell" && (a.trade as any)?.spot?.type === "market");
    function tradeOn(db: any, qty: string, assets: readonly string[], id: string, orb = 2, missionId = 1) {
      const q = { ...QTY, amount: qty };
      const seq = append(db, { sector_id: 1, mission_id: missionId, type: "fill", by: { kind: "door" }, cause: id, content: { action_id: id, mission_id: missionId, assets, trade: { spot: { assets, side: "buy", qty: q, type: "market" } }, qty: q, price: "100", simulated: true } });
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)", [id, orb, missionId, orb, JSON.stringify({ spot: { assets, side: "buy", qty: q, type: "market" } }), id, Date.now()]);
      post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:${id}:${seq}`, legs: fillLegs({ missionId, opens: true, qty: q }) });
    }
    const stub = ({ instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }), statementOf: async () => null, call: async (_scope: any, _kind: string, input: any) => { if (_kind === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;

    test("a coin-scoped close retries only its coin (intent carries coin)", async () => {
      const { db } = world();
      tradeOn(db, "7", ["x:c", "x:USDC"], "act_e1c", 1);
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const trading = createTrading({ db: () => db, sandboxes: stub, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.close(1, undefined, USER, { orbId: 1, coin: ["x:a", "x:USDC"] });
      await trading.sweepOnce();
      // Coin A (10 held) closed, coin B (7 held) on the same lane is untouched.
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(7n);
      expect(sellsOf(db, 1)).toHaveLength(1);
    });

    test("the sweep drops settled lanes individually: a fresh entry on a settled lane is not sold", async () => {
      const { db } = world();
      const { press } = worldHelpers(db);
      tradeOn(db, "3", ["x:b", "x:USDC"], "act_e1b", 2);
      press({ kind: "orb", id: 2 }, "freeze");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const { actionsOf } = await import("../../src/trading/positions");
      const trading = createTrading({ db: () => db, sandboxes: stub, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      // A mission-wide exit sells orb 1 flat; orb 2 stays frozen, so the mission stays live and
      // the retained intent keeps covering both lanes.
      await trading.exitScope(1, { kind: "mission", id: 1 }, USER);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(positionOf(db, 1, "paper:eth", 2)).toBe(3n);
      expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
      await trading.sweepOnce(); // the sweep drops orb 1's settled lane; orb 2 is still frozen
      tradeOn(db, "5", ["x:a", "x:USDC"], "act_e1d", 1); // fresh entry on the settled lane
      await trading.sweepOnce();
      expect(sellsOf(db, 1).filter((a: any) => a.orb_id === 1)).toHaveLength(1);
      // The retained intent settled orb 1 already: its lane is dropped, so the fresh entry survives.
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(5n);
      expect(sellsOf(db, 1).filter((a: any) => a.orb_id === 1)).toHaveLength(1);
    });

    test("a lifted flatten drops its standing intent: no sell after lift", async () => {
      const { db } = world();
      const { press } = worldHelpers(db);
      const flatten = press({ kind: "orb", id: 1 }, "flatten");
      const freeze = press({ kind: "orb", id: 1 }, "freeze");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const trading = createTrading({ db: () => db, sandboxes: stub, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.sweepOnce(); // standing order registers the intent; the freeze blocks the sale
      liftKill(db, 1, flatten.id, "done", USER, "asLifter");
      liftKill(db, 1, freeze.id, "done", USER, "asLifter");
      await trading.sweepOnce();
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(10n);
      expect(sellsOf(db, 1)).toHaveLength(0);
      expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    });

    test("a no_statement refusal on a later orb never orphans an earlier orb's minted sell", async () => {
      const { db } = world();
      tradeOn(db, "3", ["x:b", "x:USDC"], "act_e1b", 2);
      raiseKill(db, 1, { reason: "no_statement", scope: { kind: "orb", id: 2 }, why: "no statement for 61 seconds" }, HOST);
      db.run("UPDATE missions SET state = 'closing' WHERE id = 1");
      const { createTrading } = await import("../../src/trading/trading");
      const { positionOf } = await import("../../src/trading/positions");
      const { actionsOf } = await import("../../src/trading/positions");
      let calls = 0;
      const realCall = (stub as any).call;
      const sandboxes = { ...(stub as any), call: async (scope: any, kind: string, input: any) => { calls++; return realCall(scope, kind, input); } } as any;
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      await trading.sweepOnce();
      expect(calls).toBe(1);
      expect(actionsOf(db, 1).every((a: any) => a.state !== "requested")).toBe(true);
      expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
      expect(sellsOf(db, 1)).toHaveLength(1);
    });

    describe("round 7 (manager: independent intents)", () => {
      const sellsOf3 = (db: any, missionId: number) => actionsOf(db, missionId).filter((a: any) => a.kind === "trade" && String((a.trade as any)?.spot?.side) === "sell" && (a.trade as any)?.spot?.type === "market");
      function tradeOn3(db: any, qty: string, assets: readonly string[], id: string, orb = 2, missionId = 1) {
        const q = { ...QTY, amount: qty };
        const seq = append(db, { sector_id: 1, mission_id: missionId, type: "fill", by: { kind: "door" }, cause: id, content: { action_id: id, mission_id: missionId, assets, trade: { spot: { assets, side: "buy", qty: q, type: "market" } }, qty: q, price: "100", simulated: true } });
        db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)", [id, orb, missionId, orb, JSON.stringify({ spot: { assets, side: "buy", qty: q, type: "market" } }), id, Date.now()]);
        post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:${id}:${seq}`, legs: fillLegs({ missionId, opens: true, qty: q }) });
      }
      function stopOn3(db: any, id: string, qty: string, assets: readonly string[], orb: number) {
        const t = { spot: { assets, side: "sell", qty: { ...QTY, amount: qty }, type: "stop_loss", trigger_price: "90" } };
        db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, 1, ?, 'trade', ?, ?, 'sent', 'user', ?)", [id, orb, orb, JSON.stringify(t), id, Date.now()]);
      }
      const stub3 = (asks: { n: number }, resting = 0) => ({ instrument: async (_s: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }), ask: async (_s: any, _k: string, input: any) => { asks.n++; return { state: asks.n <= resting ? "resting" : "cancelled", action_id: input?.action_id, at: Date.now() }; }, statementOf: async () => null, call: async (_s: any, _kk: string, input: any) => { if (_kk === "cancel") return { action_id: input.action_id, state: "cancelled", at: Date.now() }; if (input.spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() }; return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() }; } }) as any;

      test("round 7 #1: a narrow close after a broader one does not narrow the broader intent", async () => {
        const { db } = world();
        tradeOn3(db, "3", ["x:b", "x:USDC"], "act_e1b", 2); // orb-2 holding
        tradeOn3(db, "3", ["x:b", "x:USDC"], "act_e1c", 1); // Coin B on orb 1
        stopOn3(db, "act_stopA", "10", ["x:a", "x:USDC"], 1); // resting stop gating A's sale on orb 1
        const asks = { n: 0 };
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub3(asks, 1), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        // A whole-mission close arrives first and stays pending on the resting stop.
        const whole = trading.close(1, undefined, USER);
        for (let i = 0; i < 100 && asks.n < 1; i++) await new Promise((r) => setImmediate(r)); // the stop is resting
        // A narrower coin-scoped close lands while the broader intent is still pending; it must
        // never overwrite the broader intent's coin, or Coin B on orb 1 is never sold.
        await trading.close(1, undefined, USER, { orbId: 1, coin: ["x:a", "x:USDC"] });
        await whole;
        await trading.sweepOnce();
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(0n);
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
      });

      test("round 7 #2: standing-first + manual-second: lifting the kill keeps the manual close", async () => {
        const { db } = world();
        const { press } = worldHelpers(db);
        tradeOn3(db, "3", ["x:b", "x:USDC"], "act_e1b", 2); // orb-2 holding for the flatten scope
        tradeOn3(db, "3", ["x:b", "x:USDC"], "act_e1c", 1); // Coin B on orb 1 (must survive the coin-scoped close)
        stopOn3(db, "act_stopA", "10", ["x:a", "x:USDC"], 1); // resting stop gating A's sale on orb 1
        const asks = { n: 0 };
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub3(asks, 2), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        // Standing first: a flatten on orb 2 registers its own intent (sell it so the lane is flat).
        const flatten = press({ kind: "orb", id: 2 }, "flatten");
        await trading.exitScope(1, { kind: "orb", id: 2 }, USER, true, flatten.id);
        // Manual second: a coin-scoped close on orb 1, pending on the resting stop.
        const closed = trading.close(1, undefined, USER, { orbId: 1, coin: ["x:a", "x:USDC"] });
        for (let i = 0; i < 100 && asks.n < 1; i++) await new Promise((r) => setImmediate(r)); // ladder at its first ask
        liftKill(db, 1, flatten.id, "done", USER, "asLifter"); // lift must NOT drop the manual close
        await trading.sweepOnce(); // ask #2 resting; the pending loop would delete the merged entry here
        await trading.sweepOnce(); // ask #3 cancelled: completion drives only the surviving manual intent
        await closed;
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(3n); // A sold; B survives (coin-scoped)
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
      });

      test("round 7 #3: cancel-completion on an all:true intent never resurrects a done lane", async () => {
        const { db } = world();
        tradeOn3(db, "3", ["x:b", "x:USDC"], "act_e1b", 2); // orb-2 holding
        stopOn3(db, "act_stop2", "3", ["x:b", "x:USDC"], 2); // resting stop on orb 2
        const asks = { n: 0 };
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub3(asks, 2), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        // A whole-mission close: orb 1 sells, orb 2 waits on the resting stop.
        const whole = trading.close(1, undefined, USER);
        for (let i = 0; i < 100 && asks.n < 1; i++) await new Promise((r) => setImmediate(r)); // ask #1 resting
        await trading.sweepOnce(); // ask #2 resting; the pending loop marks orb 1 done
        tradeOn3(db, "5", ["x:a", "x:USDC"], "act_e1d", 1); // fresh entry on the done lane
        await trading.sweepOnce(); // ask #3 cancelled: completion on the all:true intent must skip orb 1
        await whole;
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(5n); // fresh entry survived
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
      });

      test("round 7 #4: an early group's refusal is journalled when a later group mints", async () => {
        const { db } = world();
        tradeOn3(db, "3", ["x:b", "x:USDC"], "act_e1b", 2);
        raiseKill(db, 1, { reason: "no_statement", scope: { kind: "orb", id: 1 }, why: "no statement for 61 seconds" }, HOST);
        db.run("UPDATE missions SET state = 'closing' WHERE id = 1");
        const asks = { n: 0 };
        const { createTrading } = await import("../../src/trading/trading");
        const { positionOf } = await import("../../src/trading/positions");
        const trading = createTrading({ db: () => db, sandboxes: stub3(asks), log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
        await trading.sweepOnce(); // orb 1 refuses (no_statement), orb 2 mints
        expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n); // orb 2's sell landed (not orphaned)
        expect(positionOf(db, 1, "paper:eth", 1)).toBe(10n); // orb 1's lane refused, untouched
        expect((db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'refused' AND mission_id = 1").get() as { n: number }).n).toBeGreaterThan(0); // the early refusal was journalled
      });
    });

    function worldHelpers(db: any) {
      return { press: (scope: any, level: any) => raiseKill(db, 1, { reason: "pressed", scope, level, detail: crypto.randomUUID(), why: `pressed ${level}` }, USER) };
    }
  });
});

describe("9.4c: a spend order's fill is bounded by its spend", () => {
  const spend = (amount: string) => ({ spot: { assets: ["x:new", "x:USDC"], side: "buy", type: "market", quote_qty: { amount, asset: "x:USDC", decimals: 0 } } });
  const baseQty = { amount: "2", asset: "paper:eth", decimals: 0 };
  const fillBody = (moved: Array<{ amount: string; asset: string; decimals: number }> | undefined, extra: Record<string, unknown> = {}) => ({ action_id: "", state: "filled", filled: baseQty, price: "100", side: "buy", simulated: true, moved, ...extra });

  async function spendTrading(report: ReturnType<typeof fillBody>) {
    const { db } = world();
    const { createTrading } = await import("../../src/trading/trading");
    const sandboxes: any = {
      gateOf: () => null,
      instrument: async (_scope: any, assets: any) => ({ assets, display: "stub", kind: "spot", base: assets[0], quote: assets[1], quote_decimals: 0, settle: assets[1], price_asset: assets[1], qty_asset: "paper:eth", qty_decimals: 0, contract_size: "1", contract_asset: assets[0], lot_step: "1", min_qty: "1", tick_size: "1" }),
      ask: async () => ({ bid: "100", ask: "100", as_of: Date.now() }),
      statementOf: async () => null,
      call: async (_scope: any, _kind: string, input: any) => ({ ...report, action_id: input.action_id, at: Date.now() }),
    };
    const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    return { db, trading };
  }
  const notApplied = (db: any) => (db.query("SELECT content FROM journal WHERE type = 'fill.not_applied'").all() as { content: string }[]).map((r) => JSON.parse(r.content));
  const fills = (db: any) => (db.query("SELECT content FROM journal WHERE type = 'fill'").all() as { content: string }[]).map((r) => JSON.parse(r.content)).filter((c) => String(c.assets?.[0]) === "x:new");

  test("a fill that spent more than the spend is a mismatch (9.4c done-when 3)", async () => {
    const { db, trading } = await spendTrading(fillBody([{ amount: "2", asset: "paper:eth", decimals: 0 }, { amount: "-250", asset: "x:USDC", decimals: 0 }]));
    await trading.enter(2, 1, spend("200"));
    const miss = notApplied(db);
    expect(miss).toHaveLength(1);
    expect(miss[0].reason).toContain("spends 250");
    expect(miss[0].reason).toContain("x:USDC");
    expect(fills(db)).toEqual([]);
  });

  test("a fill that spent less than the spend is accepted, even beyond fee netting (9.4c done-when 4)", async () => {
    // Moved quote 210, of which 10 is a quote fee: net spend = 200 = spend, acceptable.
    const { db, trading } = await spendTrading(fillBody([{ amount: "2", asset: "paper:eth", decimals: 0 }, { amount: "-210", asset: "x:USDC", decimals: 0 }], { fee: { amount: "10", asset: "x:USDC", decimals: 0 } }));
    const { positionOf } = await import("../../src/trading/positions");
    await trading.enter(2, 1, spend("200"));
    expect(notApplied(db)).toEqual([]);
    expect(positionOf(db, 2, "paper:eth", 1)).toBe(7n); // 5 from the setup entry plus the new 2
  });

  test("with no moved legs, the fill at its price is bounded the same way", async () => {
    const { db, trading } = await spendTrading(fillBody(undefined, { fee: undefined }));
    await trading.enter(3, 2, spend("150"));
    // 2 units at 100 = 200 > 150: mismatch on the fallback.
    const miss = notApplied(db).filter((c) => c.reason?.includes("spends 200"));
    expect(miss).toHaveLength(1);
    const ok = await spendTrading(fillBody(undefined, { fee: undefined }));
    await ok.trading.enter(3, 2, spend("250"));
    expect(notApplied(ok.db)).toEqual([]);
  });
});


// laws/reconciliation.mdx: "No statement for 60 seconds" makes the orb unverified. One host default, not per
// thread and not tied to the recheck clock; a gate wait is not silence (threads/errors). The Master, 2026-11-21, docs-drift #1.
describe("silence before an orb goes unverified (M4)", () => {
  const silentDb = () => {
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
    return db;
  };
  const unverified = (db: Database) => standingKills(db, 1).some((k) => k.reason === "no_statement");
  const orb = { id: 1, sector_id: 1 };

  test("the host's default is 60 seconds", () => {
    expect(STATEMENT_SILENT_MS).toBe(60_000);
  });

  test("silent under the limit stays verified, and at the limit it is unverified", () => {
    const db = silentDb();
    const sb = { statementGateSince: () => null, gateMaxMs: 0 };
    const t0 = 100_000;
    noticeSilence(db, sb, orb, STATEMENT_SILENT_MS, t0);
    noticeSilence(db, sb, orb, STATEMENT_SILENT_MS, t0 + STATEMENT_SILENT_MS - 1);
    expect(unverified(db)).toBe(false);
    // At the limit is past it: 60 seconds is 60 seconds (the manager's ruling on review #7, 2026-11-22).
    noticeSilence(db, sb, orb, STATEMENT_SILENT_MS, t0 + STATEMENT_SILENT_MS);
    expect(unverified(db)).toBe(true);
  });

  test("a gate wait past the limit but within gateMaxMs stays verified; past gateMaxMs it is unverified", () => {
    const db = silentDb();
    const t0 = 100_000;
    const sb = { statementGateSince: () => t0, gateMaxMs: 5 * STATEMENT_SILENT_MS };
    noticeSilence(db, sb, orb, STATEMENT_SILENT_MS, t0 + 2 * STATEMENT_SILENT_MS);
    expect(unverified(db)).toBe(false);
    noticeSilence(db, sb, orb, STATEMENT_SILENT_MS, t0 + 5 * STATEMENT_SILENT_MS + 1);
    expect(unverified(db)).toBe(true);
  });
});
