import type { Migration } from "./0001-core";

/**
 * The latest replay of each exact set of rules and window, so a strategy you open again, or a window you switch
 * back to, shows its last replay at once instead of replaying for ~12 s. `key` is the hash of the strategy file and
 * the replay's settings (days, capital, fees, slippage, pool); `report` is the whole answer, sweep included once it
 * lands. One row per key: a new replay of the same rules replaces it. A draft's replays are kept too (no version).
 */
export const m0005Replays: Migration = {
  id: "0005-replays",
  sql: `
    CREATE TABLE replays (
      key        TEXT PRIMARY KEY,
      sector_id  INTEGER NOT NULL REFERENCES sectors (id),
      report     TEXT NOT NULL,
      at         INTEGER NOT NULL
    ) STRICT;
  `,
  verify(db) {
    db.query("SELECT 1 FROM replays LIMIT 1").all();
  },
};
