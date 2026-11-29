// Build plan 10.1e (Master ruling 2026-11-24 on the revoke change): a strategy file reads a thread through any of its
// connections, each naming that thread, so revoking the thread winds the strategy down, keeping what it holds:
// a tool it calls (`function: <thread>.<tool>`), a market room (`market.<thread>.…`), a data room (`data.<thread>.…`).
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { migrate } from "../../src/infrastructure/database";
import { revokeRelease } from "../../src/trading/revoking";
import { standingKills } from "../../src/trading/kills";

const manifestOf = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const RELEASES = {
  indicators: manifestOf("../../../threads/indicators/agx.json"),
  "fault-dex": manifestOf("../fixtures/fault-threads/fault-dex/agx.json"),
  "news-feed": manifestOf("../fixtures/parity-threads/news-feed/agx.json"),
} as const;

// One file per way of reading a thread; each trades on a venue none of them is.
const reading = (extra: { uses?: Record<string, unknown>; rooms?: Record<string, unknown> }) =>
  JSON.stringify({
    agentix: 2,
    name: "r",
    directions: "d",
    explore: { every: "1m" },
    uses: { main: { orb: "paper-dex" }, ...(extra.uses ?? {}) },
    ...(extra.rooms ? { rooms: extra.rooms } : {}),
    tree: { id: "t_0", kind: "line", title: "t", children: [] },
  });
const FILES = {
  indicators: reading({ uses: { indicators: { thread: "indicators" } } }),
  "fault-dex": reading({ uses: { fd: { orb: "fault-dex" } }, rooms: { bars: { from: "fd", room: "market.{assets}.bar.1m", last: 1, wake: "each" } } }),
  "news-feed": reading({ uses: { nf: { thread: "news-feed" } }, rooms: { news: { from: "nf", room: "data.news-feed.news-eth", last: 1, wake: "each" } } }),
} as const;

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', ?)", [now]);
  for (const [name, manifest] of Object.entries(RELEASES)) db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', ?, 'installed', 1)", [`h-${name}`, name, manifest]);
  // Deployment 1 reads indicators, 2 fault-dex, 3 news-feed; 4 reads nothing of them. Each holds a live trade.
  const files = [...Object.values(FILES), reading({})];
  files.forEach((file, i) => {
    const id = i + 1;
    db.run("INSERT INTO deployments (id, sector_id, version_id, state, file, command_id, command_hash, created_at) VALUES (?, 1, 1, 'deployed', ?, ?, 'h', ?)", [id, file, `c-d${id}`, now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, ?, 1, 'composer', 'live', ?, 'h', ?)", [id, id, `c-m${id}`, now]);
  });
  return db;
}

const stateOf = (db: Database, id: number) => (db.query("SELECT state FROM deployments WHERE id = ?").get(id) as { state: string }).state;

describe("revoking a thread winds down every strategy that reads it, keeping what it holds", () => {
  for (const [n, name, how] of [[1, "indicators", "a tool it calls"], [2, "fault-dex", "a market room"], [3, "news-feed", "a data room"]] as const) {
    test(`${how}: revoking ${name}`, () => {
      const db = world();
      revokeRelease(db, `h-${name}`, {});
      // Only the strategy reading it: wound down at reduce, its trade still live.
      expect([1, 2, 3, 4].map((id) => stateOf(db, id))).toEqual([1, 2, 3, 4].map((id) => (id === n ? "winding_down" : "deployed")));
      expect((db.query("SELECT state FROM missions WHERE id = ?").get(n) as { state: string }).state).toBe("live");
      expect(standingKills(db, 1).filter((k) => k.reason === "wound_down").map((k) => [k.scope, k.level])).toEqual([[{ kind: "strategy", id: n }, "reduce"]]);
    });
  }
});
