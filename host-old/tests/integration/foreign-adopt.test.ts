// Step 9.4a (Q6 / Master A2): adopting a foreign position into a mission via POST /orbs/:id/adopt.
// proves: laws/reconciliation.9
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { serve } from "../../src/api/server";
import { adoptPosition, statementHeard } from "../../src/reflex/reconcile";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";
import { accounts, balanceOf } from "../../src/trading/books";
import { readMissionJournal } from "../../src/trading/journal";
import { standingKills } from "../../src/trading/kills";
import { actionsOf, getMission, positionOf, tradesOf } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";

const NET_MANIFEST = readFileSync(join(import.meta.dir, "../../../threads/paper-net/agx.json"), "utf8");
const DEX_MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");

const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ETH = (n: number) => ({ amount: String(BigInt(n) * 10n ** 8n), asset: "paper:eth", decimals: 8 });
const USDC = (n: number) => ({ amount: String(BigInt(n) * 10n ** 8n), asset: "paper:usdc", decimals: 8 });

function setupAdoptWorld() {
  const dir = mkdtempSync(join(tmpdir(), "agx-adopt-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agentix.db"));
  migrate(db);
  admit(db, Manifest.parse(JSON.parse(NET_MANIFEST)), {}, sha256(NET_MANIFEST), () => {});
  admit(db, Manifest.parse(JSON.parse(DEX_MANIFEST)), {}, sha256(DEX_MANIFEST), () => {});
  const { sector } = createSector(db, { command_id: "s1", name: "paper", mode: "paper" });
  installSectorThread(db, sector.id, "fault-dex");
  const { orb } = createOrb(db, {
    command_id: "o1",
    sector_id: sector.id,
    name: "orb",
    network: "fault-dex",
  });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

  let stmtAsOf = Date.now();
  const venueState: {
    balances: { amount: string; asset: string; decimals: number }[];
    positions: { assets: [string, string]; side: "long"; qty: { amount: string; asset: string; decimals: number } }[];
  } = {
    balances: [USDC(10_000)],
    positions: [],
  };

  const sandboxes: any = {
    gateOf: () => null,
    statementSaid: () => {},
    statementOf: async () => ({
      address: null,
      as_of: (stmtAsOf = Math.max(stmtAsOf + 1, Date.now() + 10)),
      next: "1",
      balances: venueState.balances,
      positions: venueState.positions,
      open_orders: [],
      lines: [],
      simulated: true,
    }),
    instrument: async () => ({
      assets: ["paper:eth", "paper:usdc"],
      display: "ETH/USDC",
      kind: "spot",
      base: "paper:eth",
      quote: "paper:usdc",
      qty_asset: "paper:eth",
      qty_decimals: 8,
      quote_decimals: 8,
      settle: "paper:usdc",
      price_asset: "paper:usdc",
      contract_size: "1",
      contract_asset: "paper:eth",
      lot_step: "0.0001",
      min_qty: "0.0001",
      tick_size: "0.01",
    }),
    ask: async (_scope: unknown, tool: string) => {
      if (tool === "quote") return { bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: true };
      throw new Error(`unexpected ask ${tool}`);
    },
    call: async (_scope: unknown, tool: string, input: any) => {
      const at = Date.now();
      if (tool === "trade") {
        const s = input.spot;
        if (s.type === "stop_loss") {
          return { action_id: input.action_id, state: "resting", filled: { ...s.qty, amount: "0" }, at, simulated: true };
        }
        return {
          action_id: input.action_id,
          state: "filled",
          filled: s.qty,
          price: "2000.00",
          moved: [{ ...s.qty, amount: `-${s.qty.amount}` }, USDC(6000)],
          at,
          simulated: true,
        };
      }
      throw new Error(`unexpected call ${tool}`);
    },
  };

  const trading = createTrading({
    db: () => db,
    sandboxes,
    valuation: { priced: async () => ({ usd: () => 2000n * 10n ** 8n, closed: false }) } as any,
    drainMs: 1000,
    evaluate: async () => ({ ok: true, value: false }) as any,
    dataDir: dir,
    log: () => {},
  });

  const token = "adopt-test-token";
  const server = serve({
    port: 0,
    token,
    db: () => db,
    trading: () => trading,
    valuation: () => null,
    managers: () => ({} as any),
    blockTool: () => (async () => ({})) as any,
    fitting: () => null,
    officer: () => ({} as any),
    sandboxesForIssues: () => sandboxes,
    studio: () => ({
      dataDir: dir,
      cel: {} as any,
      enqueueTest: async () => {},
      accept: async () => {},
      acceptPosition: async () => {},
      outsideCare: () => {},
      adopt: (o: any, assets: any, qty: any, commandId?: string) => adoptPosition(db, sandboxes, o, assets, qty, commandId),
      drill: async () => ({}),
    }),
    sandboxes: () => [],
    stopSandboxes: async () => {},
    leaveRevoked: async () => {},
    balances: async () => ({}),
    deposit: async (_orbId: number, _id: string, money: any[]) => {
      for (const m of money) venueState.balances.push(m);
      return { balances: venueState.balances };
    },
    onOrbCreated: async () => {},
    status: () => ({ state: "open" }),
    health: () => ({ ok: true }),
    subscribe: () => () => {},
    log: () => {},
  } as any);
  stops.push(() => server.stop(true));

  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  return { db, sector, orb, venueState, sandboxes, trading, call };
}

describe("POST /orbs/:id/adopt (9.4a Q6 / Master A2)", () => {
  test("a foreign position raises foreign_position kill; POST /orbs/:id/adopt starts a live mission with statement evidence, no asset leg, and lifts the kill on next reconcile", async () => {
    const { db, sector, orb, venueState, sandboxes, trading, call } = setupAdoptWorld();

    // Baseline statement first, then a foreign position appears on the venue.
    await statementHeard(db, sandboxes, orb, await sandboxes.statementOf());
    venueState.balances.push(ETH(3));
    venueState.positions.push({ assets: ["paper:eth", "paper:usdc"], side: "long", qty: ETH(3) });
    await statementHeard(db, sandboxes, orb, await sandboxes.statementOf());

    expect(standingKills(db, sector.id).some((k) => k.reason === "foreign_position")).toBe(true);
    const assetBefore = balanceOf(db, accounts.asset("paper:eth"), "paper:eth", orb.id);

    // Adopt the foreign position via POST /orbs/:id/adopt.
    const res = await call("POST", `/orbs/${orb.id}/adopt`, {
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(3),
    });
    expect(res.status).toBe(201);
    const missionId = res.body.id as number;
    expect(getMission(db, missionId)?.state).toBe("live");
    expect(getMission(db, missionId)?.started_by).toBe("user");

    // Master A2: opening action recorded as done, position posted against trading:<coin>, NO asset:<coin> leg.
    const entries = tradesOf(db, missionId);
    expect(entries.length).toBe(1);
    expect(entries[0]!.state).toBe("done");
    expect(positionOf(db, missionId, "paper:eth", orb.id)).toBe(BigInt(ETH(3).amount));
    expect(balanceOf(db, accounts.trading("paper:eth"), "paper:eth", orb.id)).toBe(-BigInt(ETH(3).amount));
    expect(balanceOf(db, accounts.asset("paper:eth"), "paper:eth", orb.id)).toBe(assetBefore);

    // Journal has mission.started, fill (with statement basis), and mission.live citing the fill seq.
    const journal = readMissionJournal(db, missionId);
    const types = journal.map((j) => j.type);
    expect(types).toEqual(["mission.started", "fill", "mission.live"]);
    const fillEntry = journal[1]!;
    expect((fillEntry.content as any).basis?.source).toBe("statement");
    expect((journal[2]!.content as any).fill).toBe(fillEntry.seq);

    // Master F2: full adoption lifts foreign_position kill synchronously inside the adoption tx (no wait for statementHeard).
    expect(standingKills(db, sector.id).some((k) => k.reason === "foreign_position")).toBe(false);

    // Next reconcile pass still agrees -> kill remains lifted.
    await statementHeard(db, sandboxes, orb, await sandboxes.statementOf());
    expect(standingKills(db, sector.id).some((k) => k.reason === "foreign_position")).toBe(false);

    // The adopted mission is a real mission: it can arm a resting stop and close cleanly!
    await trading.armStop(missionId, "1800.00");
    const stop = actionsOf(db, missionId).find((a) => a.kind === "trade" && a.id !== entries[0]!.id);
    expect(stop?.state).toBe("resting");

    // Re-adopting the same position is refused (already held by our mission).
    const dup = await call("POST", `/orbs/${orb.id}/adopt`, {
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(3),
    });
    expect(dup.status).toBe(409);
  });

  test("command_id replay returns the existing mission for the same hash and 409 for a different hash", async () => {
    const { orb, venueState, call } = setupAdoptWorld();
    venueState.balances.push(ETH(3));
    venueState.positions.push({ assets: ["paper:eth", "paper:usdc"], side: "long", qty: ETH(3) });

    const first = await call("POST", `/orbs/${orb.id}/adopt`, {
      command_id: "adopt-idem-1",
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(3),
    });
    expect(first.status).toBe(201);

    // Same command_id + same payload -> idempotent replay returning the same mission.
    const replay = await call("POST", `/orbs/${orb.id}/adopt`, {
      command_id: "adopt-idem-1",
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(3),
    });
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);

    // Same command_id + different payload -> 409 conflict.
    const conflict = await call("POST", `/orbs/${orb.id}/adopt`, {
      command_id: "adopt-idem-1",
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(2),
    });
    expect(conflict.status).toBe(409);
  });

  test("partial adoption keeps foreign_position kill standing until the remainder is adopted", async () => {
    const { db, sector, orb, venueState, sandboxes, call } = setupAdoptWorld();
    await statementHeard(db, sandboxes, orb, await sandboxes.statementOf());
    venueState.balances.push(ETH(3));
    venueState.positions.push({ assets: ["paper:eth", "paper:usdc"], side: "long", qty: ETH(3) });
    await statementHeard(db, sandboxes, orb, await sandboxes.statementOf());
    expect(standingKills(db, sector.id).some((k) => k.reason === "foreign_position")).toBe(true);

    // Adopt only 2 of 3 ETH -> 1 ETH still unowned, so foreign_position stays standing.
    const part1 = await call("POST", `/orbs/${orb.id}/adopt`, {
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(2),
    });
    expect(part1.status).toBe(201);
    expect(standingKills(db, sector.id).some((k) => k.reason === "foreign_position")).toBe(true);

    // Adopt the remaining 1 ETH -> all 3 ETH owned, kill lifts immediately.
    const part2 = await call("POST", `/orbs/${orb.id}/adopt`, {
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(1),
    });
    expect(part2.status).toBe(201);
    expect(standingKills(db, sector.id).some((k) => k.reason === "foreign_position")).toBe(false);
  });

  test("a coin deposited via POST /orbs/:id/deposit with no mission holding it can be adopted via POST /orbs/:id/adopt", async () => {
    const { db, orb, call } = setupAdoptWorld();
    const dep = await call("POST", `/orbs/${orb.id}/deposit`, { command_id: "dep-eth-1", money: [ETH(2)] });
    expect(dep.status).toBe(200);

    const res = await call("POST", `/orbs/${orb.id}/adopt`, {
      assets: ["paper:eth", "paper:usdc"],
      qty: ETH(2),
    });
    expect(res.status).toBe(201);
    const missionId = res.body.id as number;
    expect(getMission(db, missionId)?.state).toBe("live");
    expect(positionOf(db, missionId, "paper:eth", orb.id)).toBe(BigInt(ETH(2).amount));
  });
});
