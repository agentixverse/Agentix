// Build plan 1.1: the kill switch, against docs/reference/laws/kill-switch.mdx. Each rule on the page, and
// every level against every action, on real rows through the door's own functions.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../src/infrastructure/database";
import { fillLegs, post } from "../src/trading/books";
import { admitClose, admitStop, checkStart, Refused } from "../src/trading/door";
import { append, type By } from "../src/trading/journal";
import { type Act, KillRefused, killsOver, type Level, levelOf, liftKill, missionTarget, orbTarget, raiseKill, refusal, standingKills } from "../src/trading/kills";
import { openIssues, syncIssues } from "../src/reflex/adjustments";
import { actionsOf, getMission } from "../src/trading/positions";

const MANIFEST = readFileSync(join(import.meta.dir, "fixtures/fault-threads/fault-dex/agx.json"), "utf8");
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
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (?, ?, ?, 'fault-dex', 'extension', 'attached', ?)", [orb, orb, rel, now]);
  }
  const mission = (id: number, orb: number, assets: readonly string[], held: string, deployment: number | null) => {
    db.run(
      "INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, ?, ?, ?, 'user', 'live', ?, 'x', ?)",
      [id, orb, orb, deployment, `c-m${id}`, now]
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
    expect(standingKills(db, 1)).toEqual([{ ...k, by: "user" }]);
    const entry = db.query("SELECT by_kind, content FROM journal WHERE type = 'kill'").get() as { by_kind: string; content: string };
    expect(entry.by_kind).toBe("user");
    expect(JSON.parse(entry.content)).toMatchObject({ reason: "pressed", level: "freeze", why: "pressed freeze" });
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

