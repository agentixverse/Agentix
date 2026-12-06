import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, row, rows } from "@agentix/kernel";

export type Migration = {
  id: string;
  sql: string;
  /** Throws if the data isn't ready for it, before anything changes. Runs inside its transaction. */
  requires?(db: Database): void;
  /** Throws if the migration didn't do what it says. Runs inside its transaction. */
  verify(db: Database): void;
};

function hasColumns(db: Database, table: string, columns: string[]) {
  const found = db.query(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[];
  for (const c of columns) {
    if (!found.some((f) => f.name === c)) throw new Error(`${table}.${c} is missing`);
  }
}

// The entry types whose writer put their mission in `cause` (build plan 6.7a). The migration reads a mission from cause
// for these types only: any other cause is an id of something else.
const MISSION_IN_CAUSE = "'mission.closed', 'refused', 'reconcile.position', 'reconcile.disputed', 'position.dust', 'entry.levels', 'manager.said', 'manager.failed', 'chat'";

// Append only. Once a migration has run anywhere its text can't change, and boot enforces that.
export const MIGRATIONS: Migration[] = [
  {
    id: "0001-boots",
    sql: `
      CREATE TABLE boots (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        state      TEXT NOT NULL CHECK (state IN ('down', 'recovering', 'open', 'draining')),
        pid        INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        opened_at  INTEGER,
        down_at    INTEGER,
        ended      TEXT CHECK (ended IN ('clean', 'crash', 'failed')),
        reason     TEXT
      ) STRICT;
    `,
    verify: (db) =>
      hasColumns(db, "boots", ["state", "pid", "started_at", "opened_at", "down_at", "ended", "reason"]),
  },
  {
    id: "0002-tradespace",
    // What is fixed for life is enforced here, not only in code: a second path to these tables
    // can't move an orb to another sector, change its network, or detach its network thread.
    sql: `
      CREATE TABLE users (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at INTEGER NOT NULL
      ) STRICT;
      INSERT INTO users (id, created_at) VALUES (1, unixepoch() * 1000);

      CREATE TABLE sectors (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id    INTEGER NOT NULL REFERENCES users (id),
        command_id TEXT NOT NULL UNIQUE,
        name       TEXT NOT NULL,
        mode       TEXT NOT NULL CHECK (mode IN ('paper', 'live')),
        scout_on   INTEGER NOT NULL DEFAULT 1 CHECK (scout_on IN (0, 1)),
        state      TEXT NOT NULL CHECK (state IN ('active', 'archived')),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TRIGGER sectors_fixed BEFORE UPDATE OF mode, user_id, command_id ON sectors
      BEGIN SELECT RAISE(ABORT, 'a sector''s mode and owner are fixed'); END;

      CREATE TABLE thread_registry (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        hash       TEXT NOT NULL UNIQUE,
        name       TEXT NOT NULL,
        version    TEXT NOT NULL,
        manifest   TEXT NOT NULL,
        scan       TEXT,
        trusted_by TEXT CHECK (trusted_by IN ('bundled', 'user')),
        state      TEXT NOT NULL CHECK (state IN ('found', 'scanned', 'trusted', 'installed', 'declined', 'superseded')),
        found_at   INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX one_installed_release ON thread_registry (name) WHERE state = 'installed';
      CREATE TRIGGER releases_fixed BEFORE UPDATE OF hash, name, version, manifest ON thread_registry
      BEGIN SELECT RAISE(ABORT, 'a release is named by its hash and never changes'); END;

      CREATE TABLE orbs (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id  INTEGER NOT NULL REFERENCES sectors (id),
        command_id TEXT NOT NULL UNIQUE,
        network    TEXT NOT NULL,
        name       TEXT NOT NULL,
        context    TEXT NOT NULL DEFAULT '',
        address    TEXT,
        last_error TEXT,
        state      TEXT NOT NULL CHECK (state IN ('created', 'connected', 'archived')),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TRIGGER orbs_fixed BEFORE UPDATE OF sector_id, network, command_id ON orbs
      BEGIN SELECT RAISE(ABORT, 'an orb''s sector and network are fixed for life'); END;

      CREATE TABLE threads (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        orb_id       INTEGER NOT NULL REFERENCES orbs (id),
        release_hash TEXT NOT NULL REFERENCES thread_registry (hash),
        name         TEXT NOT NULL,
        role         TEXT NOT NULL CHECK (role IN ('network', 'extension')),
        state        TEXT NOT NULL CHECK (state IN ('attached', 'detached')),
        created_at   INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX one_network_per_orb ON threads (orb_id) WHERE role = 'network';
      CREATE UNIQUE INDEX one_of_each_thread ON threads (orb_id, name) WHERE state = 'attached';
      CREATE TRIGGER network_thread_stays BEFORE UPDATE OF state ON threads
      WHEN OLD.role = 'network' AND NEW.state != 'attached'
      BEGIN SELECT RAISE(ABORT, 'a network thread is fixed for the orb''s life'); END;
    `,
    verify(db) {
      hasColumns(db, "sectors", ["command_id", "mode", "scout_on", "state"]);
      hasColumns(db, "thread_registry", ["hash", "scan", "state"]);
      hasColumns(db, "orbs", ["sector_id", "command_id", "network", "context", "address", "state"]);
      hasColumns(db, "threads", ["orb_id", "release_hash", "role", "state"]);
      if (!db.query("SELECT id FROM users WHERE id = 1").get()) throw new Error("the tradespace row is missing");
    },
  },
  {
    id: "0003-thread-storage",
    sql: `
      CREATE TABLE thread_storage (
        thread     TEXT NOT NULL,
        orb_id     INTEGER NOT NULL REFERENCES orbs (id),
        data       TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (thread, orb_id)
      ) STRICT;
    `,
    verify: (db) => hasColumns(db, "thread_storage", ["thread", "orb_id", "data"]),
  },
  {
    id: "0004-permutation-fixes",
    // command_hash: a retry compares against what was asked for, not what the row says now, so
    // renaming an orb doesn't turn a retry into a conflict.
    // version: storage writes must name the version they read, so two writers can't silently
    // overwrite each other (07 F07).
    sql: `
      ALTER TABLE sectors ADD COLUMN command_hash TEXT NOT NULL DEFAULT '';
      ALTER TABLE orbs ADD COLUMN command_hash TEXT NOT NULL DEFAULT '';
      ALTER TABLE thread_storage ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
    `,
    verify(db) {
      hasColumns(db, "sectors", ["command_hash"]);
      hasColumns(db, "orbs", ["command_hash"]);
      hasColumns(db, "thread_storage", ["version"]);
    },
  },
  {
    id: "0005-door",
    // Append-only and final-is-final are enforced here too, so a second path can't break them.
    sql: `
      ALTER TABLE sectors ADD COLUMN policy TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE orbs ADD COLUMN policy TEXT NOT NULL DEFAULT '{}';

      CREATE TABLE journal (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id  INTEGER NOT NULL REFERENCES sectors (id),
        seq        INTEGER NOT NULL,
        type       TEXT NOT NULL,
        at         INTEGER NOT NULL,
        visible_at INTEGER NOT NULL,
        by_kind    TEXT NOT NULL,
        by_id      TEXT,
        cause      TEXT,
        content    TEXT NOT NULL,
        UNIQUE (sector_id, seq)
      ) STRICT;
      CREATE INDEX journal_cause ON journal (cause);
      CREATE TRIGGER journal_no_update BEFORE UPDATE ON journal
      BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
      CREATE TRIGGER journal_no_delete BEFORE DELETE ON journal
      BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;

      CREATE TABLE missions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        thread_id     INTEGER NOT NULL REFERENCES threads (id),
        deployment_id INTEGER,
        pair          TEXT NOT NULL,
        side          TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
        started_by    TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('opening', 'live', 'closing', 'closed')),
        entry_tried   INTEGER NOT NULL DEFAULT 0,
        command_id    TEXT NOT NULL UNIQUE,
        command_hash  TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX one_open_mission_per_pair ON missions (orb_id, pair) WHERE state != 'closed';
      CREATE TRIGGER mission_closed_stays BEFORE UPDATE OF state ON missions
      WHEN OLD.state = 'closed' BEGIN SELECT RAISE(ABORT, 'a closed mission stays closed'); END;

      CREATE TABLE actions (
        id            TEXT PRIMARY KEY,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        mission_id    INTEGER REFERENCES missions (id),
        thread_id     INTEGER NOT NULL REFERENCES threads (id),
        kind          TEXT NOT NULL,
        effect        TEXT NOT NULL CHECK (effect IN ('open', 'close', 'stop', 'cancel')),
        target_id     TEXT REFERENCES actions (id),
        pair          TEXT,
        side          TEXT CHECK (side IN ('buy', 'sell')),
        qty_amount    TEXT NOT NULL,
        qty_asset     TEXT NOT NULL,
        qty_decimals  INTEGER NOT NULL,
        trigger_price TEXT,
        state         TEXT NOT NULL CHECK (state IN ('requested', 'sent', 'unknown', 'resting', 'done', 'failed')),
        started_by    TEXT NOT NULL,
        mismatches    INTEGER NOT NULL DEFAULT 0,
        reason        TEXT,
        created_at    INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX actions_by_mission ON actions (mission_id);
      CREATE INDEX actions_by_state ON actions (state);
      CREATE TRIGGER action_final_stays BEFORE UPDATE OF state ON actions
      WHEN OLD.state IN ('done', 'failed') BEGIN SELECT RAISE(ABORT, 'done and failed are final'); END;
    `,
    verify(db) {
      hasColumns(db, "journal", ["seq", "type", "visible_at", "cause", "content"]);
      hasColumns(db, "missions", ["orb_id", "pair", "state", "command_id"]);
      hasColumns(db, "actions", ["mission_id", "effect", "state", "qty_amount", "started_by"]);
    },
  },
  {
    id: "0006-reflex",
    sql: `
      CREATE TABLE tape (
        hash     TEXT PRIMARY KEY,
        thread   TEXT NOT NULL,
        uri      TEXT NOT NULL,
        from_ms  INTEGER NOT NULL,
        to_ms    INTEGER NOT NULL,
        bars     TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE templates (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        command_id   TEXT NOT NULL UNIQUE,
        command_hash TEXT NOT NULL,
        name         TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE template_versions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        template_id INTEGER NOT NULL REFERENCES templates (id),
        hash        TEXT NOT NULL,
        blocks      TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      ) STRICT;
      CREATE TRIGGER versions_are_fixed BEFORE UPDATE ON template_versions
      BEGIN SELECT RAISE(ABORT, 'a template version never changes'); END;

      CREATE TABLE deployments (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id    INTEGER NOT NULL REFERENCES sectors (id),
        orb_id       INTEGER NOT NULL REFERENCES orbs (id),
        version_id   INTEGER NOT NULL REFERENCES template_versions (id),
        pair         TEXT NOT NULL,
        interval     TEXT NOT NULL,
        qty          TEXT NOT NULL,
        state        TEXT NOT NULL CHECK (state IN ('fitting', 'awaiting_approval', 'deployed', 'paused', 'winding_down', 'stopped')),
        command_id   TEXT NOT NULL UNIQUE,
        command_hash TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE tests (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        version_id   INTEGER NOT NULL REFERENCES template_versions (id),
        setup        TEXT NOT NULL,
        state        TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        report       TEXT,
        reason       TEXT,
        command_id   TEXT NOT NULL UNIQUE,
        command_hash TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      ) STRICT;
    `,
    verify(db) {
      hasColumns(db, "tape", ["hash", "bars"]);
      hasColumns(db, "deployments", ["orb_id", "version_id", "state"]);
      hasColumns(db, "tests", ["version_id", "state", "report"]);
    },
  },
  {
    // Flow 06. A manager per mission: where it has read the journal to, so a crash re-delivers
    // what it hadn't finished. Its conversation lives in Mastra's memory, never here. A brief is
    // what the scout saw, kept under its hash.
    id: "0007-agents",
    sql: `
      CREATE TABLE managers (
        id         INTEGER PRIMARY KEY REFERENCES missions (id), -- one per mission, so its id
        sector_id  INTEGER NOT NULL REFERENCES sectors (id),
        state      TEXT NOT NULL CHECK (state IN ('asleep', 'thinking', 'ended')),
        seen_seq   INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE briefs (
        hash       TEXT PRIMARY KEY,
        content    TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TRIGGER briefs_are_fixed BEFORE UPDATE ON briefs
      BEGIN SELECT RAISE(ABORT, 'a brief never changes'); END;
    `,
    verify(db) {
      hasColumns(db, "managers", ["id", "state", "seen_seq"]);
      hasColumns(db, "briefs", ["hash", "content"]);
    },
  },
  {
    // Flow 07. A template is a recipe that states its own values, the defaults a deployment
    // starts from. A deployment records where each of its values came from, for you to approve.
    id: "0008-recipes",
    sql: `
      ALTER TABLE template_versions ADD COLUMN defaults TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE deployments ADD COLUMN sources TEXT NOT NULL DEFAULT '{}';
    `,
    verify(db) {
      hasColumns(db, "template_versions", ["defaults"]);
      hasColumns(db, "deployments", ["sources"]);
    },
  },
  {
    // Build plan 1.1, the kill switch. A threshold's effect is the level of the kill it raises.
    // Halts were journal entries, and the journal can't be rewritten, so an open one is refused
    // rather than carried over silently: lift it with the version that raised it, then upgrade.
    id: "0009-kill-switch",
    sql: `
      UPDATE sectors SET policy = replace(replace(policy, '"effect":"halt"', '"effect":"reduce"'), '"effect":"force_exit"', '"effect":"flatten"');
    `,
    verify(db) {
      const open = new Map<string, string>();
      const Halt = z.object({ scope: z.object({ kind: z.string(), id: z.number() }), key: z.string(), reason: z.string().optional() });
      for (const e of rows(z.object({ type: z.string(), content: z.string() }), db.query("SELECT type, content FROM journal WHERE type IN ('halt', 'halt.lifted') ORDER BY sector_id, seq").all())) {
        const c = Halt.parse(JSON.parse(e.content));
        const id = `${c.scope.kind}:${c.scope.id}:${c.key}`;
        if (e.type === "halt") open.set(id, c.reason ?? c.key);
        else open.delete(id);
      }
      // A thread's unanswering halt was lifted at every boot anyway.
      const left = [...open].filter(([id]) => !id.includes(":unhealthy:"));
      if (left.length) throw new Error(`halts still open, which the kill switch can't carry over: ${left.map(([id, why]) => `${id} (${why})`).join("; ")}. Lift them first`);
      const old = db.query(`SELECT id FROM sectors WHERE policy LIKE '%"effect":"halt"%' OR policy LIKE '%"effect":"force_exit"%'`).get();
      if (old) throw new Error("a sector's policy still names a halt effect");
    },
  },
  {
    // Build plan 1.2, the books: double entry per orb. Each row is one leg of an entry; an entry's
    // legs cancel out coin by coin, which the code checks before writing. Amounts are whole
    // numbers in text, since a coin's smallest units outgrow SQLite's integers. Positions and
    // balances are read from here. Fills from before the books have no entries, so a database
    // that has any is refused: rebuilding them would be a second, untested writer.
    id: "0010-books",
    sql: `
      CREATE TABLE postings (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id INTEGER NOT NULL REFERENCES sectors (id),
        orb_id    INTEGER NOT NULL REFERENCES orbs (id),
        seq       INTEGER NOT NULL,
        entry     TEXT NOT NULL,
        account   TEXT NOT NULL,
        asset     TEXT NOT NULL,
        decimals  INTEGER NOT NULL,
        amount    TEXT NOT NULL CHECK (amount GLOB '[0-9]*' OR amount GLOB '-[0-9]*')
      ) STRICT;
      CREATE INDEX postings_account ON postings (account);
      CREATE INDEX postings_orb ON postings (orb_id, seq);
      CREATE TRIGGER postings_no_update BEFORE UPDATE ON postings
      BEGIN SELECT RAISE(ABORT, 'the books are append-only'); END;
      CREATE TRIGGER postings_no_delete BEFORE DELETE ON postings
      BEGIN SELECT RAISE(ABORT, 'the books are append-only'); END;
    `,
    verify(db) {
      hasColumns(db, "postings", ["sector_id", "orb_id", "seq", "entry", "account", "asset", "decimals", "amount"]);
      if (db.query("SELECT 1 FROM journal WHERE type = 'fill' LIMIT 1").get()) throw new Error("this database has fills from before the books; start a new data folder");
    },
  },
  {
    // Build plan 1.3. Bars are the market thread's, in its own store. A decision keeps a
    // fingerprint of what it read, and Agentix keeps no bars.
    id: "0011-no-stored-bars",
    sql: `DROP TABLE tape;`,
    verify(db) {
      if (db.query("SELECT 1 FROM sqlite_master WHERE name = 'tape'").get()) throw new Error("the tape table is still here");
    },
  },
  {
    // Build plan 1.3. The bus's log: what must arrive, in order per subject, so a subscriber that
    // was away or fell behind can read it again from any seq.
    id: "0012-bus-log",
    sql: `
      CREATE TABLE bus_log (
        id         TEXT PRIMARY KEY,
        source     TEXT NOT NULL,
        type       TEXT NOT NULL,
        subject    TEXT NOT NULL,
        seq        INTEGER NOT NULL,
        time       INTEGER NOT NULL,
        visible_at INTEGER NOT NULL,
        schema     INTEGER NOT NULL,
        body       TEXT NOT NULL,
        UNIQUE (subject, seq)
      ) STRICT;
    `,
    verify(db) {
      hasColumns(db, "bus_log", ["id", "source", "type", "subject", "seq", "time", "visible_at", "schema", "body"]);
    },
  },
  {
    // Build plan 1.4. Where your prices come from: a thread you chose, none until you do.
    id: "0013-price-source",
    sql: `ALTER TABLE users ADD COLUMN price_source TEXT;`,
    verify(db) {
      hasColumns(db, "users", ["price_source"]);
    },
  },
  {
    // Build plan 2.1b. What a paper orb's account starts with, and what its fills cost.
    id: "0014-paper-account",
    sql: `ALTER TABLE orbs ADD COLUMN paper TEXT;`,
    verify(db) {
      hasColumns(db, "orbs", ["paper"]);
    },
  },
  {
    // Build plan 2.2. Where the next statement starts, and the positions you marked as not Agentix's business.
    id: "0015-statement",
    sql: `
      ALTER TABLE orbs ADD COLUMN statement_next TEXT;
      ALTER TABLE orbs ADD COLUMN outside_care TEXT;
    `,
    verify(db) {
      hasColumns(db, "orbs", ["statement_next", "outside_care"]);
    },
  },
  {
    // Build plan 2.3. A version's entry; a mission keeps the version it started under; a deployment
    // remembers the last bar it ran, so every closed bar runs in order, across a restart too.
    id: "0016-reflex",
    sql: `
      ALTER TABLE template_versions ADD COLUMN entry TEXT;
      ALTER TABLE missions ADD COLUMN version_id INTEGER;
      ALTER TABLE deployments ADD COLUMN last_bar INTEGER;
    `,
    verify(db) {
      hasColumns(db, "template_versions", ["entry"]);
      hasColumns(db, "missions", ["version_id"]);
      hasColumns(db, "deployments", ["last_bar"]);
    },
  },
  {
    // Build plan 2.4b. What a strategy needs, and what a deployment's values make of its blocks.
    id: "0017-needs",
    sql: `
      ALTER TABLE template_versions ADD COLUMN needs TEXT;
      ALTER TABLE deployments ADD COLUMN fitted TEXT;
    `,
    verify(db) {
      hasColumns(db, "template_versions", ["needs"]);
      hasColumns(db, "deployments", ["fitted"]);
    },
  },
  {
    // Build plan 2.5. What needs you, and what a clerk proposed to clear it.
    id: "0018-issues",
    sql: `
      CREATE TABLE issues (
        id         INTEGER PRIMARY KEY,
        sector_id  INTEGER NOT NULL REFERENCES sectors (id),
        orb_id     INTEGER REFERENCES orbs (id),
        mission_id INTEGER REFERENCES missions (id),
        key        TEXT NOT NULL,
        kind       TEXT NOT NULL,
        state      TEXT NOT NULL CHECK (state IN ('open', 'resolved')),
        summary    TEXT NOT NULL,
        blocked    TEXT,
        seen_seq   INTEGER NOT NULL DEFAULT 0,
        opened_at  INTEGER NOT NULL,
        closed_at  INTEGER
      );
      CREATE UNIQUE INDEX issues_one_open ON issues (sector_id, key) WHERE state = 'open';
      CREATE TABLE adjustments (
        id          INTEGER PRIMARY KEY,
        issue_id    INTEGER NOT NULL REFERENCES issues (id),
        sector_id   INTEGER NOT NULL REFERENCES sectors (id),
        orb_id      INTEGER NOT NULL REFERENCES orbs (id),
        kind        TEXT NOT NULL CHECK (kind IN ('balance', 'position')),
        asset       TEXT,
        decimals    INTEGER,
        amount      TEXT,
        account     TEXT,
        explanation TEXT NOT NULL,
        cites       TEXT NOT NULL,
        state       TEXT NOT NULL CHECK (state IN ('proposed', 'posted', 'rejected', 'stale')),
        approved_by TEXT,
        created_at  INTEGER NOT NULL,
        decided_at  INTEGER
      );
    `,
    verify(db) {
      hasColumns(db, "issues", ["key", "state", "seen_seq"]);
      hasColumns(db, "adjustments", ["issue_id", "state", "cites"]);
    },
  },
  {
    id: "0019-secrets",
    sql: `
      CREATE TABLE secrets (
        thread TEXT NOT NULL,
        orb_id INTEGER NOT NULL REFERENCES orbs (id),
        name   TEXT NOT NULL,
        value  BLOB NOT NULL,
        size   INTEGER NOT NULL,
        set_at INTEGER NOT NULL,
        PRIMARY KEY (thread, orb_id, name)
      );
    `,
    verify(db) {
      hasColumns(db, "secrets", ["thread", "orb_id", "name", "value", "size"]);
    },
  },
  {
    // A CHECK can't be altered, so the table is rebuilt. Threads point at it, and those checks wait
    // for the commit, by when the same rows are back.
    id: "0020-revoking",
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TEMP TABLE thread_registry_was AS SELECT * FROM thread_registry;
      DROP TABLE thread_registry;
      CREATE TABLE thread_registry (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        hash       TEXT NOT NULL UNIQUE,
        name       TEXT NOT NULL,
        version    TEXT NOT NULL,
        manifest   TEXT NOT NULL,
        scan       TEXT,
        trusted_by TEXT CHECK (trusted_by IN ('bundled', 'user')),
        state      TEXT NOT NULL CHECK (state IN ('found', 'scanned', 'trusted', 'installed', 'declined', 'superseded', 'revoking', 'revoked')),
        found_at   INTEGER NOT NULL
      ) STRICT;
      INSERT INTO thread_registry (id, hash, name, version, manifest, scan, trusted_by, state, found_at)
        SELECT id, hash, name, version, manifest, scan, trusted_by, state, found_at FROM thread_registry_was;
      DROP TABLE thread_registry_was;
      CREATE UNIQUE INDEX one_installed_release ON thread_registry (name) WHERE state = 'installed';
      CREATE TRIGGER releases_fixed BEFORE UPDATE OF hash, name, version, manifest ON thread_registry
      BEGIN SELECT RAISE(ABORT, 'a release is named by its hash and never changes'); END;
    `,
    verify(db) {
      hasColumns(db, "thread_registry", ["hash", "scan", "state"]);
    },
  },
  {
    // A position is named by its list of assets, not a pair (build plan M2a). A name can't be turned
    // into ids without guessing, so this waits until nothing is open, and keeps the old name to show.
    id: "0021-assets",
    requires(db) {
      const open = row(z.object({ n: z.number() }), db.query("SELECT (SELECT COUNT(*) FROM missions WHERE state != 'closed') + (SELECT COUNT(*) FROM deployments WHERE state != 'stopped') AS n").get())?.n ?? 0;
      if (open) throw new Error(`close every open mission and stop every deployment before upgrading: ${open} still open. A pair can't be turned into asset ids without guessing`);
    },
    sql: `
      DROP INDEX one_open_mission_per_pair;
      ALTER TABLE missions RENAME COLUMN pair TO display;
      ALTER TABLE missions ADD COLUMN assets TEXT NOT NULL DEFAULT '[]';
      UPDATE missions SET assets = json_array(display);
      CREATE UNIQUE INDEX one_open_mission_per_position ON missions (orb_id, assets) WHERE state != 'closed';
      ALTER TABLE actions RENAME COLUMN pair TO display;
      ALTER TABLE actions ADD COLUMN assets TEXT;
      UPDATE actions SET assets = json_array(display) WHERE display IS NOT NULL;
      ALTER TABLE deployments RENAME COLUMN pair TO assets;
    `,
    verify(db) {
      hasColumns(db, "missions", ["assets", "display"]);
      hasColumns(db, "actions", ["assets", "display"]);
      hasColumns(db, "deployments", ["assets"]);
    },
  },
  {
    // A trade is its mode's own JSON, stored whole (build plan M2b). Every row so far is spot, the
    // only built mode, so each converts exactly and nothing has to wait. Shorting is a mode now,
    // not a switch on the sector, so `allow_short` goes from stored policies.
    id: "0022-trade",
    sql: `
      ALTER TABLE actions ADD COLUMN trade TEXT;
      UPDATE actions SET trade = json_object('spot', json_patch(
        json_object('assets', json(assets), 'side', side,
          'qty', json_object('amount', qty_amount, 'asset', qty_asset, 'decimals', qty_decimals),
          'order_type', CASE WHEN effect = 'stop' THEN 'stop' ELSE 'market' END),
        CASE WHEN trigger_price IS NULL THEN '{}' ELSE json_object('trigger_price', trigger_price) END))
      WHERE effect != 'cancel';
      ALTER TABLE actions DROP COLUMN side;
      ALTER TABLE actions DROP COLUMN qty_amount;
      ALTER TABLE actions DROP COLUMN qty_asset;
      ALTER TABLE actions DROP COLUMN qty_decimals;
      ALTER TABLE actions DROP COLUMN trigger_price;
      ALTER TABLE actions DROP COLUMN assets;
      ALTER TABLE actions DROP COLUMN display;
      ALTER TABLE missions DROP COLUMN side;
      ALTER TABLE deployments ADD COLUMN trade TEXT NOT NULL DEFAULT '{}';
      UPDATE deployments SET trade = json_object('spot',
        json_object('assets', json(assets), 'side', 'buy', 'qty', json(qty), 'order_type', 'market'));
      ALTER TABLE deployments DROP COLUMN assets;
      ALTER TABLE deployments DROP COLUMN qty;
      UPDATE sectors SET policy = json_remove(policy, '$.allow_short');
    `,
    verify(db) {
      hasColumns(db, "actions", ["trade"]);
      hasColumns(db, "deployments", ["trade"]);
      const lost = row(z.object({ n: z.number() }), db.query("SELECT (SELECT COUNT(*) FROM actions WHERE effect != 'cancel' AND trade IS NULL) + (SELECT COUNT(*) FROM deployments WHERE trade = '{}') AS n").get())?.n ?? 0;
      if (lost) throw new Error(`${lost} rows have no trade after converting`);
    },
  },
  {
    // Build plan 6.2a. A room keeps only its newest message, and the host keeps no history (rooms rule 10):
    // the past is the thread's `history` tool. So the bus's log goes.
    id: "0023-no-bus-log",
    sql: `DROP TABLE bus_log;`,
    verify(db) {
      if (db.query("SELECT 1 FROM sqlite_master WHERE name = 'bus_log'").get()) throw new Error("the bus_log table is still here");
    },
  },
  {
    // Build plan 6.2c. A thread's store (docs/reference/threads/bindings/store.mdx): its own files by key,
    // one store per thread, at most 100 MB (decision 45). Never the record of money.
    id: "0024-thread-store",
    sql: `
      CREATE TABLE thread_store (
        thread     TEXT NOT NULL,
        key        TEXT NOT NULL,
        value      TEXT NOT NULL,
        size       INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (thread, key)
      ) STRICT;
    `,
    verify(db) {
      hasColumns(db, "thread_store", ["thread", "key", "value", "size", "updated_at"]);
    },
  },
  {
    // Build plan 6.2e. A spot trade in the spot order's own words, as the door sends it (tools/trade):
    // `order_type` is `type`, and the stop is `stop_loss`.
    id: "0025-spot-order-words",
    sql: `
      UPDATE actions SET trade = json_set(json_remove(trade, '$.spot.order_type'), '$.spot.type',
        CASE json_extract(trade, '$.spot.order_type') WHEN 'stop' THEN 'stop_loss' ELSE COALESCE(json_extract(trade, '$.spot.order_type'), 'market') END)
      WHERE json_extract(trade, '$.spot') IS NOT NULL;
      UPDATE deployments SET trade = json_set(json_remove(trade, '$.spot.order_type'), '$.spot.type',
        CASE json_extract(trade, '$.spot.order_type') WHEN 'stop' THEN 'stop_loss' ELSE COALESCE(json_extract(trade, '$.spot.order_type'), 'market') END)
      WHERE json_extract(trade, '$.spot') IS NOT NULL;
    `,
    verify(db) {
      const left = row(z.object({ n: z.number() }), db.query("SELECT (SELECT COUNT(*) FROM actions WHERE json_extract(trade, '$.spot.order_type') IS NOT NULL) + (SELECT COUNT(*) FROM deployments WHERE json_extract(trade, '$.spot.order_type') IS NOT NULL) AS n").get())?.n ?? 0;
      if (left) throw new Error(`${left} trades still say order_type`);
    },
  },
  {
    // Build plan 6.7a. Every entry names its mission in a column of its own (journal rules 2 and 14). The column is
    // derived and no content changes: from content.mission_id when it is a whole number, or from cause for the types
    // in MISSION_IN_CAUSE. An entry with neither has no mission. The journal is append-only, so its update trigger is
    // lifted for the one UPDATE that fills the column, and put back.
    id: "0026-journal-mission",
    sql: `
      DROP TRIGGER journal_no_update;
      ALTER TABLE journal ADD COLUMN mission_id INTEGER REFERENCES missions (id);
      UPDATE journal SET mission_id = COALESCE(
        (SELECT m.id FROM missions m
          WHERE m.id = json_extract(journal.content, '$.mission_id')
            AND json_type(journal.content, '$.mission_id') = 'integer'
            AND m.sector_id = journal.sector_id),
        CASE WHEN journal.type IN (${MISSION_IN_CAUSE})
          THEN (SELECT m.id FROM missions m WHERE CAST(m.id AS TEXT) = journal.cause AND m.sector_id = journal.sector_id)
        END,
        CASE WHEN journal.type IN ('fill.not_applied', 'action.written_off')
          THEN (SELECT a.mission_id FROM actions a JOIN missions m ON m.id = a.mission_id
                WHERE a.id = journal.cause AND a.sector_id = journal.sector_id AND m.sector_id = journal.sector_id)
        END
      );
      CREATE TRIGGER journal_no_update BEFORE UPDATE ON journal
      BEGIN SELECT RAISE(ABORT, 'the journal is append-only'); END;
      CREATE INDEX journal_by_mission ON journal (sector_id, mission_id, seq);
    `,
    requires(db) {
      // A mission named in another sector can't be found without a guess: the boot stops, and says how many.
      const cross = row(
        z.object({ n: z.number() }),
        db
          .query(
            `SELECT COUNT(*) AS n FROM journal j WHERE
              (json_type(j.content, '$.mission_id') = 'integer'
                AND EXISTS (SELECT 1 FROM missions m WHERE m.id = json_extract(j.content, '$.mission_id') AND m.sector_id != j.sector_id))
              OR (j.type IN (${MISSION_IN_CAUSE}) AND j.cause IS NOT NULL
                AND EXISTS (SELECT 1 FROM missions m WHERE CAST(m.id AS TEXT) = j.cause AND m.sector_id != j.sector_id))`
          )
          .get()
      )?.n ?? 0;
      if (cross) throw new Error(`${cross} journal entries name a mission of another sector, so their mission can't be told without a guess`);
    },
    verify(db) {
      hasColumns(db, "journal", ["mission_id"]);
      const lost = row(
        z.object({ n: z.number() }),
        db
          .query(
            `SELECT COUNT(*) AS n FROM journal j WHERE j.mission_id IS NULL AND (
              (json_type(j.content, '$.mission_id') = 'integer'
                AND EXISTS (SELECT 1 FROM missions m WHERE m.id = json_extract(j.content, '$.mission_id') AND m.sector_id = j.sector_id))
              OR (j.type IN (${MISSION_IN_CAUSE})
                AND EXISTS (SELECT 1 FROM missions m WHERE CAST(m.id AS TEXT) = j.cause AND m.sector_id = j.sector_id)))`
          )
          .get()
      )?.n ?? 0;
      if (lost) throw new Error(`${lost} journal entries name a mission and didn't get it`);
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'journal_no_update'").get()) throw new Error("the journal's update trigger is gone");
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'journal_by_mission'").get()) throw new Error("journal_by_mission is missing");
    },
  },
  {
    // Build plan 6.7c. A mission's first state is `exploring`, not `opening`; drop `entry_tried`; store an open action's USD.
    id: "0027-mission-exploring",
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TEMP TABLE missions_was AS SELECT * FROM missions;
      DROP TABLE missions;
      CREATE TABLE missions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        thread_id     INTEGER NOT NULL REFERENCES threads (id),
        deployment_id INTEGER,
        version_id    INTEGER,
        display       TEXT NOT NULL,
        assets        TEXT NOT NULL DEFAULT '[]',
        started_by    TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('exploring', 'live', 'closing', 'closed')),
        command_id    TEXT NOT NULL UNIQUE,
        command_hash  TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT;
      INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, version_id, display, assets, started_by, state, command_id, command_hash, created_at)
      SELECT id, sector_id, orb_id, thread_id, deployment_id, version_id, display, assets, started_by,
        CASE state WHEN 'opening' THEN 'exploring' ELSE state END,
        command_id, command_hash, created_at
      FROM missions_was;
      DROP TABLE missions_was;
      CREATE UNIQUE INDEX one_open_mission_per_position ON missions (orb_id, assets) WHERE state != 'closed';
      CREATE TRIGGER mission_closed_stays BEFORE UPDATE OF state ON missions
      WHEN OLD.state = 'closed' BEGIN SELECT RAISE(ABORT, 'a closed mission stays closed'); END;
      ALTER TABLE actions ADD COLUMN usd REAL NOT NULL DEFAULT 0;
    `,
    verify(db) {
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0027: ${JSON.stringify(fk)}`);
      hasColumns(db, "missions", ["id", "sector_id", "orb_id", "thread_id", "deployment_id", "version_id", "display", "assets", "started_by", "state", "command_id", "command_hash", "created_at"]);
      hasColumns(db, "actions", ["usd"]);
      if (db.query("SELECT name FROM pragma_table_info('missions') WHERE name = 'entry_tried'").get()) throw new Error("entry_tried is still on missions");
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'one_open_mission_per_position'").get()) throw new Error("one_open_mission_per_position is missing");
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'mission_closed_stays'").get()) throw new Error("mission_closed_stays is missing");
    },
  },
  {
    id: "0028-drop-managers",
    sql: `DROP TABLE IF EXISTS managers;`,
    verify(db) {
      if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'managers'").get()) {
        throw new Error("managers table still exists");
      }
    },
  },
  {
    // Build plan 6.8a. The door counts trades, not missions: add `trade_id`, drop `effect` and the one-per-coin index,
    // drop `missions.assets`/`display`, and carry a mission's coins in its trades' JSON.
    id: "0029-door-counts-trades",
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TEMP TABLE missions_was AS SELECT * FROM missions;
      DROP TABLE missions;
      CREATE TABLE missions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        thread_id     INTEGER NOT NULL REFERENCES threads (id),
        deployment_id INTEGER,
        version_id    INTEGER,
        started_by    TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('exploring', 'live', 'closing', 'closed')),
        command_id    TEXT NOT NULL UNIQUE,
        command_hash  TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT;
      INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at)
      SELECT id, sector_id, orb_id, thread_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at
      FROM missions_was;
      DROP TABLE missions_was;
      CREATE TRIGGER mission_closed_stays BEFORE UPDATE OF state ON missions
      WHEN OLD.state = 'closed' BEGIN SELECT RAISE(ABORT, 'a closed mission stays closed'); END;
      CREATE TEMP TABLE actions_was AS SELECT * FROM actions;
      DROP TABLE actions;
      CREATE TABLE actions (
        id            TEXT PRIMARY KEY,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        mission_id    INTEGER REFERENCES missions (id),
        thread_id     INTEGER NOT NULL REFERENCES threads (id),
        kind          TEXT NOT NULL,
        target_id     TEXT REFERENCES actions (id),
        trade         TEXT,
        usd           REAL NOT NULL DEFAULT 0,
        trade_id      TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('requested', 'sent', 'unknown', 'resting', 'done', 'failed')),
        started_by    TEXT NOT NULL,
        mismatches    INTEGER NOT NULL DEFAULT 0,
        reason        TEXT,
        created_at    INTEGER NOT NULL
      ) STRICT;
      INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, mismatches, reason, created_at)
      SELECT id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd,
        CASE
          WHEN effect = 'open' THEN id
          WHEN kind = 'cancel' THEN COALESCE(
            (SELECT o.id FROM actions_was t JOIN actions_was o ON o.mission_id = t.mission_id AND o.effect = 'open' WHERE t.id = a.target_id ORDER BY o.created_at, o.id LIMIT 1),
            target_id,
            id)
          ELSE COALESCE(
            (SELECT o.id FROM actions_was o WHERE o.mission_id = a.mission_id AND o.effect = 'open' ORDER BY o.created_at, o.id LIMIT 1),
            id)
        END,
        state, started_by, mismatches, reason, created_at
      FROM actions_was a;
      DROP TABLE actions_was;
      CREATE INDEX actions_by_mission ON actions (mission_id);
      CREATE INDEX actions_by_state ON actions (state);
      CREATE TRIGGER action_final_stays BEFORE UPDATE OF state ON actions
      WHEN OLD.state IN ('done', 'failed') BEGIN SELECT RAISE(ABORT, 'done and failed are final'); END;
    `,
    verify(db) {
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0029: ${JSON.stringify(fk)}`);
      hasColumns(db, "missions", ["id", "sector_id", "orb_id", "thread_id", "deployment_id", "version_id", "started_by", "state", "command_id", "command_hash", "created_at"]);
      hasColumns(db, "actions", ["id", "sector_id", "orb_id", "mission_id", "thread_id", "kind", "target_id", "trade", "usd", "trade_id", "state", "started_by", "mismatches", "reason", "created_at"]);
      if (db.query("SELECT name FROM pragma_table_info('missions') WHERE name IN ('assets', 'display')").get()) throw new Error("assets or display is still on missions");
      if (db.query("SELECT name FROM pragma_table_info('actions') WHERE name = 'effect'").get()) throw new Error("effect is still on actions");
      if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'one_open_mission_per_position'").get()) throw new Error("one_open_mission_per_position is still here");
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'mission_closed_stays'").get()) throw new Error("mission_closed_stays is missing");
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'action_final_stays'").get()) throw new Error("action_final_stays is missing");
    },
  },
  {
    // Build plan 6.8b (Q3). A new deployment is a strategy file: the file it was checked as,
    // the surface it was checked against and that surface's hash, and its last commit.
    // Null on old rows, before 6.8c conversion.
    id: "0030-deployment-file",
    sql: `
      ALTER TABLE deployments ADD COLUMN file TEXT;
      ALTER TABLE deployments ADD COLUMN save TEXT;
      ALTER TABLE deployments ADD COLUMN surface TEXT;
      ALTER TABLE deployments ADD COLUMN surface_hash TEXT;
    `,
    verify(db) {
      hasColumns(db, "deployments", ["file", "save", "surface", "surface_hash"]);
    },
  },
  {
    // The composer's ask that made an action, and the trade connection it went to (runtime rule 8): a resent ask
    // finds its actions and makes none, and a later state of one is answered on that connection (order rule 10).
    // One ask can make several actions, a sell split first-in, first-out, but never two sells of the same trade. A
    // resting stop's cancel goes first under the sell's ask, on that trade too, so the index leaves cancels out.
    id: "0031-action-ask",
    sql: `
      ALTER TABLE actions ADD COLUMN ask_id TEXT;
      ALTER TABLE actions ADD COLUMN ask_to TEXT;
      CREATE UNIQUE INDEX actions_by_ask ON actions (mission_id, ask_id, trade_id) WHERE ask_id IS NOT NULL AND kind != 'cancel';
    `,
    verify(db) {
      hasColumns(db, "actions", ["ask_id", "ask_to"]);
    },
  },
  {
    // The sell a composer ask still owes after the cancel of a stop in its way (build plan 6.8c, carried from 6.8b):
    // kept on the cancel, so a restart before the stop settles still sells, under the same ask.
    id: "0032-ask-sell",
    sql: `
      ALTER TABLE actions ADD COLUMN ask_sell TEXT;
    `,
    verify(db) {
      hasColumns(db, "actions", ["ask_sell"]);
    },
  },
  {
    // Build plan 6.8c: the live reflex engine, judge() and scout_on are gone.
    id: "0033-drop-briefs-and-scout-on",
    sql: `
      DROP TABLE IF EXISTS briefs;
      ALTER TABLE sectors DROP COLUMN scout_on;
    `,
    verify(db) {
      if (db.query("SELECT 1 FROM sqlite_master WHERE name = 'briefs'").get()) throw new Error("the briefs table is still here");
    },
  },
  {
    // Build plan 7.2b. A template version can be a strategy file (what check saved), so the scout's
    // JSON Patch proposal has a base to apply to and approval a file to save as a new version. A
    // deployment's pending upgrade (the new version's hash, and the approval hash binding it and
    // the deployment's values) lives on the deployment, so taking it swaps version_id and file
    // without moving the deployment's state.
    id: "0034-template-file",
    sql: `
      ALTER TABLE template_versions ADD COLUMN file TEXT;
      ALTER TABLE deployments ADD COLUMN upgrade_version TEXT;
      ALTER TABLE deployments ADD COLUMN upgrade_hash TEXT;
    `,
    verify(db) {
      hasColumns(db, "template_versions", ["file"]);
      hasColumns(db, "deployments", ["upgrade_version", "upgrade_hash"]);
    },
  },
  {
    // Build plan 9.5: one check-in per mission (agents.mdx, "Once the mission is live").
    id: "0035-mission-checkins",
    sql: `
      CREATE TABLE mission_checkins (
        mission_id INTEGER PRIMARY KEY REFERENCES missions (id),
        every_ms INTEGER NOT NULL,
        next_at INTEGER NOT NULL
      );
      CREATE INDEX journal_by_type ON journal (type);
    `,
    verify(db) {
      hasColumns(db, "mission_checkins", ["mission_id", "every_ms", "next_at"]);
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'journal_by_type'").get()) throw new Error("journal_by_type is missing");
    },
  },
  {
    // Build plan 7.1. A deployment may carry its own `explore`, overriding the strategy file's
    // (deployments.mdx, Fields: the strategy file's `explore`, or this deployment's own). JSON,
    // '"once"' or '{"every": "1s"}'; NULL means the file's.
    id: "0036-deployment-explore",
    sql: `
      ALTER TABLE deployments ADD COLUMN explore TEXT;
    `,
    verify(db) {
      hasColumns(db, "deployments", ["explore"]);
    },
  },
  {
    // Build plan 7.2a. The scout works before approval on entries naming the deployment (decision 31), so a
    // journal entry carries its deployment_id while that deployment is fitting, null otherwise. A deployment
    // in fitting has no trade or interval yet, so both columns go nullable (a rebuild, as in 0029).
    id: "0037-fitting",
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TEMP TABLE deployments_was AS SELECT * FROM deployments;
      DROP TABLE deployments;
      CREATE TABLE deployments (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id        INTEGER NOT NULL REFERENCES sectors (id),
        orb_id           INTEGER NOT NULL REFERENCES orbs (id),
        version_id       INTEGER NOT NULL REFERENCES template_versions (id),
        trade            TEXT,
        interval         TEXT,
        state            TEXT NOT NULL CHECK (state IN ('fitting', 'awaiting_approval', 'deployed', 'paused', 'winding_down', 'stopped')),
        sources          TEXT NOT NULL DEFAULT '{}',
        fitted           TEXT,
        file             TEXT,
        save             TEXT,
        surface          TEXT,
        surface_hash     TEXT,
        command_id       TEXT NOT NULL UNIQUE,
        command_hash     TEXT NOT NULL,
        created_at       INTEGER NOT NULL,
        last_bar         INTEGER,
        upgrade_version  TEXT,
        upgrade_hash     TEXT,
        explore          TEXT
      ) STRICT;
      INSERT INTO deployments (id, sector_id, orb_id, version_id, trade, interval, state, sources, fitted, file, save, surface, surface_hash, command_id, command_hash, created_at, last_bar, upgrade_version, upgrade_hash, explore)
      SELECT id, sector_id, orb_id, version_id, trade, interval, state, sources, fitted, file, save, surface, surface_hash, command_id, command_hash, created_at, last_bar, upgrade_version, upgrade_hash, explore FROM deployments_was;
      DROP TABLE deployments_was;
      ALTER TABLE journal ADD COLUMN deployment_id INTEGER;
      CREATE INDEX journal_by_deployment ON journal (sector_id, deployment_id, seq);
    `,
    verify(db) {
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0037: ${JSON.stringify(fk)}`);
      hasColumns(db, "deployments", ["trade", "interval", "explore"]);
      hasColumns(db, "journal", ["deployment_id"]);
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'journal_by_deployment'").get()) throw new Error("journal_by_deployment is missing");
    },
  },
  {
    // Build plan 6.9: a deployment belongs to its sector, each trade connection has a lane naming an orb.
    // This migration only adds lanes: deployments.orb_id, missions.orb_id and missions.thread_id stay until
    // the last milestone drops them after every reader is moved. The backfill names one lane per
    // trade connection, on the deployment's old orb.
    id: "0038-deployment-lanes",
    sql: `
      CREATE TABLE deployment_lanes (
        deployment_id INTEGER NOT NULL REFERENCES deployments (id),
        connection    TEXT NOT NULL,
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        stopped_at    INTEGER,
        PRIMARY KEY (deployment_id, connection)
      ) STRICT;
      CREATE INDEX deployment_lanes_by_orb ON deployment_lanes (orb_id);

      INSERT OR IGNORE INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at)
      SELECT d.id, c.key, d.orb_id, CASE WHEN d.state = 'stopped' THEN d.created_at ELSE NULL END
      FROM deployments d, json_each(d.file, '$.connections') c
      WHERE d.file IS NOT NULL AND json_valid(d.file) AND json_type(d.file, '$.connections') = 'object'
        AND json_extract(c.value, '$.trade') IS NOT NULL;

      INSERT OR IGNORE INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at)
      SELECT d.id, 'trade', d.orb_id, CASE WHEN d.state = 'stopped' THEN d.created_at ELSE NULL END
      FROM deployments d
      WHERE NOT EXISTS (SELECT 1 FROM deployment_lanes l WHERE l.deployment_id = d.id);
    `,
    verify(db) {
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0038: ${JSON.stringify(fk)}`);
      hasColumns(db, "deployment_lanes", ["deployment_id", "connection", "orb_id", "stopped_at"]);
      if (db.query("SELECT 1 FROM deployments d WHERE NOT EXISTS (SELECT 1 FROM deployment_lanes l WHERE l.deployment_id = d.id)").get()) throw new Error("a deployment has no lane after 0038");
    },
  },
  {
    // Build plan 6.9: with every reader off the legacy columns, they go. 0038 already read each
    // deployment's orb into its lane; a mission's orb and thread live on its actions.
    id: "0039-drop-legacy-orb-columns",
    sql: `
      ALTER TABLE deployments DROP COLUMN orb_id;
      ALTER TABLE missions DROP COLUMN orb_id;
      ALTER TABLE missions DROP COLUMN thread_id;
    `,
    verify(db) {
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0039: ${JSON.stringify(fk)}`);
      const cols = (t: string) => (db.query(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name);
      if (cols("deployments").includes("orb_id")) throw new Error("deployments.orb_id remains after 0039");
      if (cols("missions").includes("orb_id")) throw new Error("missions.orb_id remains after 0039");
      if (cols("missions").includes("thread_id")) throw new Error("missions.thread_id remains after 0039");
    },
  },
  {
    id: "0040-tradespace-policy",
    sql: `
      CREATE TABLE tradespace_policy (
        id     INTEGER PRIMARY KEY CHECK (id = 1),
        policy TEXT NOT NULL DEFAULT '{}'
      ) STRICT;
      INSERT INTO tradespace_policy (id, policy) VALUES (1, '{}');
    `,
    verify(db) {
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0040: ${JSON.stringify(fk)}`);
      const cols = (t: string) => (db.query(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name);
      if (!cols("tradespace_policy").includes("policy")) throw new Error("tradespace_policy is missing its policy column after 0040");
      const row = db.query("SELECT id, policy FROM tradespace_policy WHERE id = 1").get() as { id: number; policy: string } | null;
      if (!row || row.policy !== "{}") throw new Error("the tradespace policy row is missing after 0040");
    },
  },
  {
    // The stop a move still owes after the cancel of the resting stop it replaces (build plan 9.4a, door rule 27):
    // kept on the cancel, so a restart before the old stop settles still places the new one.
    id: "0041-action-ask-stop",
    sql: `
      ALTER TABLE actions ADD COLUMN ask_stop TEXT;
    `,
    verify(db) {
      hasColumns(db, "actions", ["ask_stop"]);
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0041: ${JSON.stringify(fk)}`);
    },
  },
  {
    // Build plan 8.2a: every order measured against its expectations (composer/expectations).
    // Actions carry the price that decided them (rule 1), the block's own expectation JSON (rule 2's
    // first source), and when a stop last rested (for stop_resting_seconds, rule 4); expectation_samples
    // records every measurement for the runs window and the daily report (rules 7 and 11).
    id: "0042-order-expectations",
    sql: `
      ALTER TABLE actions ADD COLUMN decided_price TEXT;
      ALTER TABLE actions ADD COLUMN expect TEXT;
      ALTER TABLE actions ADD COLUMN ask_block TEXT;
      ALTER TABLE actions ADD COLUMN resting_at INTEGER;
      CREATE TABLE expectation_samples (
        seq           INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        deployment_id INTEGER,
        orb_id        INTEGER,
        mission_id    INTEGER,
        action_id     TEXT,
        measure       TEXT NOT NULL,
        outcome       TEXT NOT NULL CHECK (outcome IN ('met', 'drifted', 'missed')),
        value         REAL,
        at            INTEGER NOT NULL,
        consumed      INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX expectation_samples_window ON expectation_samples (sector_id, deployment_id, measure, seq);
      CREATE INDEX expectation_samples_day ON expectation_samples (deployment_id, at);
      CREATE INDEX expectation_samples_action_measure ON expectation_samples (action_id, measure);
    `,
    verify(db) {
      hasColumns(db, "actions", ["decided_price", "expect", "ask_block", "resting_at"]);
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'expectation_samples'").get()) throw new Error("expectation_samples is missing after 0042");
    },
  },
  {
    // Build plan 10.1e: a template is its strategy file; drop the old block/entry/defaults/needs columns
    // from template_versions. Rows are never wiped; old versions with file IS NULL remain refused by name.
    id: "0043-old-template-shape",
    sql: `
      ALTER TABLE template_versions DROP COLUMN blocks;
      ALTER TABLE template_versions DROP COLUMN entry;
      ALTER TABLE template_versions DROP COLUMN defaults;
      ALTER TABLE template_versions DROP COLUMN needs;
    `,
    verify(db) {
      const cols = (db.query("PRAGMA table_info(template_versions)").all() as { name: string }[]).map((c) => c.name);
      for (const gone of ["blocks", "entry", "defaults", "needs"]) {
        if (cols.includes(gone)) throw new Error(`template_versions still has ${gone} after 0043`);
      }
      if (!cols.includes("file")) throw new Error("template_versions is missing file after 0043");
      const fk = db.query("PRAGMA foreign_key_check").all();
      if (fk.length) throw new Error(`foreign key check failed after 0043: ${JSON.stringify(fk)}`);
    },
  },
  {
    // Build plan 10.1e (Q5): rewrite any legacy flat deployments.save (`{ version, missions, ... }`) into the
    // version-hash-keyed map so removing the flat-save reader never leaves an existing row unreadable.
    id: "0044-q5-drop-legacy-data",
    sql: `
      UPDATE deployments
      SET save = json_object(
        COALESCE((SELECT hash FROM template_versions WHERE id = deployments.version_id), 'legacy'),
        save
      )
      WHERE save IS NOT NULL
        AND json_valid(save)
        AND json_type(save) = 'object'
        AND (json_extract(save, '$.missions') IS NOT NULL OR json_extract(save, '$.version') IS NOT NULL);
    `,
    verify(db) {
      const flat = db.query(
        "SELECT id FROM deployments WHERE save IS NOT NULL AND json_valid(save) AND json_type(save) = 'object' AND (json_extract(save, '$.missions') IS NOT NULL OR json_extract(save, '$.version') IS NOT NULL)"
      ).all();
      if (flat.length) throw new Error(`legacy flat deployment saves remain after 0044: ${JSON.stringify(flat)}`);
    },
  },
  {
    // host-issues-threads M4: a sector installs the threads it uses (context/workers/tasks/host-issues-threads-m4.md).
    // Backfill: each existing sector gets every thread its orbs attach, and every thread its deployments
    // that aren't stopped `uses` (an `orb` handle names a network thread, a `thread` handle a data thread).
    id: "0045-sector-threads",
    sql: `
      CREATE TABLE sector_threads (
        sector_id    INTEGER NOT NULL REFERENCES sectors (id),
        name         TEXT NOT NULL,
        installed_at INTEGER NOT NULL,
        state        TEXT NOT NULL CHECK (state IN ('installed', 'uninstalled')),
        UNIQUE (sector_id, name)
      ) STRICT;
      INSERT OR IGNORE INTO sector_threads (sector_id, name, installed_at, state)
        SELECT DISTINCT o.sector_id, t.name, CAST(unixepoch('subsec') * 1000 AS INTEGER), 'installed'
        FROM threads t JOIN orbs o ON o.id = t.orb_id WHERE t.state = 'attached';
      INSERT OR IGNORE INTO sector_threads (sector_id, name, installed_at, state)
        SELECT DISTINCT d.sector_id, u.name, CAST(unixepoch('subsec') * 1000 AS INTEGER), 'installed'
        FROM deployments d,
             (SELECT d2.id AS deployment_id, json_extract(j.value, '$.orb') AS name
                FROM deployments d2, json_each(json_extract(d2.file, '$.uses')) j
               WHERE d2.file IS NOT NULL AND json_valid(d2.file) AND json_type(j.value) = 'object'
              UNION
              SELECT d2.id, json_extract(j.value, '$.thread')
                FROM deployments d2, json_each(json_extract(d2.file, '$.uses')) j
               WHERE d2.file IS NOT NULL AND json_valid(d2.file) AND json_type(j.value) = 'object') u
        WHERE u.deployment_id = d.id AND d.state != 'stopped' AND typeof(u.name) = 'text';
    `,
    verify(db) {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'sector_threads'").get()) throw new Error("sector_threads is missing after 0045");
      const orphan = db.query("SELECT o.sector_id, t.name FROM threads t JOIN orbs o ON o.id = t.orb_id WHERE t.state = 'attached' AND NOT EXISTS (SELECT 1 FROM sector_threads s WHERE s.sector_id = o.sector_id AND s.name = t.name AND s.state = 'installed')").all();
      if (orphan.length) throw new Error(`attached threads not installed in their sector after 0045: ${JSON.stringify(orphan)}`);
    },
  },
  {
    // Network and data are the only kinds of thread (owner, 2026-11-30): an orb is made by one network thread, which
    // owns all the orb can do, and threads are combined in a strategy, not on an orb. Each extension's actions move to
    // its orb's network thread; its attachment, its sector installs and its stored releases go; and a price source
    // that was an extension becomes the network thread that took it in (paper-dex into paper-net).
    id: "0046-network-and-data-threads",
    sql: `
      UPDATE actions SET thread_id = (SELECT n.id FROM threads e JOIN threads n ON n.orb_id = e.orb_id AND n.role = 'network' WHERE e.id = actions.thread_id)
        WHERE thread_id IN (SELECT id FROM threads WHERE role = 'extension');
      UPDATE users SET price_source = 'paper-net' WHERE price_source = 'paper-dex';
      UPDATE users SET price_source = NULL
        WHERE price_source IN (SELECT name FROM thread_registry WHERE json_extract(manifest, '$.requires') IS NOT NULL);
      DELETE FROM sector_threads WHERE name IN (SELECT name FROM thread_registry WHERE json_extract(manifest, '$.requires') IS NOT NULL);
      DELETE FROM thread_store WHERE thread IN (SELECT name FROM thread_registry WHERE json_extract(manifest, '$.requires') IS NOT NULL);
      DELETE FROM thread_storage WHERE thread IN (SELECT name FROM thread_registry WHERE json_extract(manifest, '$.requires') IS NOT NULL);
      DELETE FROM secrets WHERE thread IN (SELECT name FROM thread_registry WHERE json_extract(manifest, '$.requires') IS NOT NULL);
      DELETE FROM threads WHERE role = 'extension';
      DELETE FROM thread_registry WHERE json_extract(manifest, '$.requires') IS NOT NULL;
      CREATE TRIGGER threads_are_networks BEFORE INSERT ON threads
      WHEN NEW.role != 'network'
      BEGIN SELECT RAISE(ABORT, 'an orb has one thread, its network thread'); END;
    `,
    verify(db) {
      const left = db.query("SELECT COUNT(*) AS n FROM threads WHERE role != 'network'").get() as { n: number };
      if (left.n) throw new Error(`${left.n} extension attachment(s) remain after 0046`);
      const orphan = db.query("SELECT COUNT(*) AS n FROM actions WHERE thread_id NOT IN (SELECT id FROM threads)").get() as { n: number };
      if (orphan.n) throw new Error(`${orphan.n} action(s) point at a thread that is gone after 0046`);
    },
  },
  {
    // Treasury accounts, wallet accounts, chain list, allowlist, send intents, system_secrets,
    // and actions.limits (12.3c/d/j/a).
    id: "0047-treasury-and-wallets",
    sql: `
      CREATE TABLE system_secrets (
        scope TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL,
        value BLOB NOT NULL,
        set_at INTEGER NOT NULL,
        PRIMARY KEY (scope, owner_id, name)
      ) STRICT;

      CREATE TABLE treasury_accounts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'wallet',
        name TEXT NOT NULL,
        engine TEXT NOT NULL,
        config TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        archived_at INTEGER
      ) STRICT;

      CREATE TABLE wallet_accounts (
        id TEXT PRIMARY KEY,
        treasury_account_id TEXT NOT NULL REFERENCES treasury_accounts(id),
        role TEXT NOT NULL CHECK (role IN ('treasury', 'orb')),
        orb_id INTEGER REFERENCES orbs(id),
        family TEXT NOT NULL,
        engine_ref TEXT NOT NULL,
        address TEXT NOT NULL,
        account_type TEXT NOT NULL,
        gas_reserve TEXT,
        provisioning_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        released_at INTEGER
      ) STRICT;

      CREATE INDEX wallet_accounts_orb_idx ON wallet_accounts(orb_id);
      CREATE INDEX wallet_accounts_treasury_idx ON wallet_accounts(treasury_account_id);

      CREATE TABLE chains (
        caip2 TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        nodes TEXT NOT NULL,
        native TEXT NOT NULL,
        explorer TEXT NOT NULL,
        check_contract TEXT,
        delegate_contract TEXT,
        checked_at INTEGER
      ) STRICT;

      INSERT INTO chains (caip2, name, nodes, native, explorer, check_contract, delegate_contract, checked_at)
      VALUES
        ('eip155:177', 'HashKey Chain', '["https://mainnet.hsk.xyz"]', 'HSK', 'https://hashkey.blockscout.com', NULL, NULL, NULL),
        ('eip155:133', 'HashKey Chain Testnet', '["https://testnet.hsk.xyz"]', 'HSK', 'https://testnet-explorer.hsk.xyz', NULL, NULL, NULL);

      CREATE TABLE wallet_allowlist (
        treasury_account_id TEXT NOT NULL REFERENCES treasury_accounts(id),
        chain TEXT NOT NULL,
        address TEXT NOT NULL,
        label TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (treasury_account_id, chain, address)
      ) STRICT;

      CREATE TABLE wallet_sends (
        id TEXT PRIMARY KEY,
        action_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id),
        chain TEXT NOT NULL,
        intent_hash TEXT NOT NULL UNIQUE,
        budget_asset TEXT,
        budget_amount TEXT,
        handle_kind TEXT,
        handle_id TEXT,
        signed_bytes TEXT,
        tx_hash TEXT,
        state TEXT NOT NULL,
        fee_wei TEXT,
        l1_fee_wei TEXT,
        sponsor TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX wallet_sends_action_idx ON wallet_sends(action_id);
      CREATE INDEX wallet_sends_state_idx ON wallet_sends(state);

      ALTER TABLE actions ADD COLUMN limits TEXT;
    `,
    verify(db) {
      const seeded = db.query("SELECT COUNT(*) AS n FROM chains WHERE caip2 IN ('eip155:177', 'eip155:133')").get() as { n: number };
      if (seeded.n !== 2) throw new Error(`expected 2 seeded HSK chains after 0047, got ${seeded.n}`);
      const cols = db.query("PRAGMA table_info(actions)").all() as { name: string }[];
      if (!cols.some((c) => c.name === "limits")) throw new Error("actions.limits column missing after 0047");
    },
  },
  {
    // 12.3k: Wallets in folders — engine_connections per sector, orb_addresses (one per chain_type),
    // address_networks (gas_reserve per network), sector-scoped wallet_allowlist, wallet_sends.address_id,
    // retired_addresses for old treasury-role accounts; drops treasury_accounts & wallet_accounts.
    id: "0048-wallet-folders",
    requires(db) {
      const paperOrbs = db
        .query<{ id: string; orb_id: number; sector_id: number }, []>(
          `SELECT wa.id, wa.orb_id, o.sector_id
           FROM wallet_accounts wa
           JOIN orbs o ON o.id = wa.orb_id
           JOIN sectors s ON s.id = o.sector_id
           WHERE wa.role = 'orb' AND s.mode != 'live'`,
        )
        .all();
      if (paperOrbs.length > 0) {
        const desc = paperOrbs
          .map((r) => `wallet_account=${r.id} orb=${r.orb_id} sector=${r.sector_id}`)
          .join(", ");
        throw new Error(`0048-wallet-folders refused: paper-sector orb has wallet row(s): ${desc}`);
      }
      const unused = db
        .query<{ id: string; name: string; engine: string }, []>(
          `SELECT ta.id, ta.name, ta.engine
           FROM treasury_accounts ta
           WHERE NOT EXISTS (
             SELECT 1 FROM wallet_accounts wa WHERE wa.treasury_account_id = ta.id AND wa.role = 'orb' AND wa.orb_id IS NOT NULL
           )`,
        )
        .all();
      for (const u of unused) {
        console.warn(
          `[migration 0048-wallet-folders] dropping unused treasury_account "${u.id}" (${u.name}, engine=${u.engine}) with no orbs`,
        );
      }
    },
    sql: `
      CREATE TABLE engine_connections (
        id TEXT PRIMARY KEY,
        sector_id INTEGER NOT NULL REFERENCES sectors(id),
        name TEXT NOT NULL,
        engine TEXT NOT NULL,
        config TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        archived_at INTEGER
      ) STRICT;
      CREATE INDEX engine_connections_sector_idx ON engine_connections(sector_id);

      INSERT INTO engine_connections (id, sector_id, name, engine, config, created_at, archived_at)
      SELECT DISTINCT
        ta.id || ':s' || o.sector_id,
        o.sector_id,
        ta.name,
        ta.engine,
        ta.config,
        ta.created_at,
        ta.archived_at
      FROM treasury_accounts ta
      JOIN wallet_accounts wa ON wa.treasury_account_id = ta.id AND wa.role = 'orb' AND wa.orb_id IS NOT NULL
      JOIN orbs o ON o.id = wa.orb_id;

      INSERT OR IGNORE INTO system_secrets (scope, owner_id, name, value, set_at)
      SELECT ss.scope, ec.id, ss.name, ss.value, ss.set_at
      FROM system_secrets ss
      JOIN engine_connections ec ON ec.id = ss.owner_id || ':s' || ec.sector_id
      WHERE ss.scope = 'sys:treasury';

      CREATE TABLE orb_addresses (
        id TEXT PRIMARY KEY,
        sector_id INTEGER NOT NULL REFERENCES sectors(id),
        orb_id INTEGER REFERENCES orbs(id),
        chain_type TEXT NOT NULL,
        engine_connection_id TEXT NOT NULL REFERENCES engine_connections(id),
        engine_ref TEXT NOT NULL,
        address TEXT NOT NULL,
        account_type TEXT NOT NULL,
        provisioning_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        released_at INTEGER
      ) STRICT;
      CREATE UNIQUE INDEX orb_addresses_live_unique
        ON orb_addresses(orb_id, chain_type)
        WHERE orb_id IS NOT NULL AND released_at IS NULL;
      CREATE INDEX orb_addresses_sector_idx ON orb_addresses(sector_id);

      INSERT INTO orb_addresses (
        id, sector_id, orb_id, chain_type, engine_connection_id,
        engine_ref, address, account_type, provisioning_id, created_at, released_at
      )
      SELECT
        wa.id,
        o.sector_id,
        wa.orb_id,
        wa.family,
        wa.treasury_account_id || ':s' || o.sector_id,
        wa.engine_ref,
        wa.address,
        wa.account_type,
        wa.provisioning_id,
        wa.created_at,
        wa.released_at
      FROM wallet_accounts wa
      JOIN orbs o ON o.id = wa.orb_id
      WHERE wa.role = 'orb';

      CREATE TABLE address_networks (
        address_id TEXT NOT NULL REFERENCES orb_addresses(id),
        network TEXT NOT NULL REFERENCES chains(caip2),
        gas_reserve TEXT,
        added_by TEXT NOT NULL CHECK (added_by IN ('agentix', 'owner', 'thread')),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (address_id, network)
      ) STRICT;

      INSERT OR IGNORE INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
      SELECT
        oa.id,
        COALESCE(
          (
            SELECT json_extract(tr.manifest, '$.capabilities.sign.chains[0]')
            FROM threads t
            JOIN thread_registry tr ON tr.hash = t.release_hash
            WHERE t.orb_id = oa.orb_id AND t.role = 'network' AND t.state = 'attached'
              AND json_extract(tr.manifest, '$.capabilities.sign.chains[0]') IN (SELECT caip2 FROM chains)
            LIMIT 1
          ),
          (SELECT caip2 FROM chains WHERE caip2 LIKE oa.chain_type || ':%' ORDER BY caip2 LIMIT 1)
        ),
        wa.gas_reserve,
        'agentix',
        oa.created_at
      FROM orb_addresses oa
      JOIN wallet_accounts wa ON wa.id = oa.id
      WHERE COALESCE(
        (
          SELECT json_extract(tr.manifest, '$.capabilities.sign.chains[0]')
          FROM threads t
          JOIN thread_registry tr ON tr.hash = t.release_hash
          WHERE t.orb_id = oa.orb_id AND t.role = 'network' AND t.state = 'attached'
            AND json_extract(tr.manifest, '$.capabilities.sign.chains[0]') IN (SELECT caip2 FROM chains)
          LIMIT 1
        ),
        (SELECT caip2 FROM chains WHERE caip2 LIKE oa.chain_type || ':%' ORDER BY caip2 LIMIT 1)
      ) IS NOT NULL;

      CREATE TABLE retired_addresses (
        id TEXT PRIMARY KEY,
        address TEXT NOT NULL,
        chain_type TEXT NOT NULL,
        engine_connection_id TEXT REFERENCES engine_connections(id),
        engine_ref TEXT NOT NULL,
        retired_at INTEGER NOT NULL
      ) STRICT;

      INSERT INTO retired_addresses (id, address, chain_type, engine_connection_id, engine_ref, retired_at)
      SELECT
        wa.id,
        wa.address,
        wa.family,
        (SELECT ec.id FROM engine_connections ec WHERE ec.id LIKE wa.treasury_account_id || ':s%' ORDER BY ec.id LIMIT 1),
        wa.engine_ref,
        wa.created_at
      FROM wallet_accounts wa
      WHERE wa.role = 'treasury';

      ALTER TABLE wallet_allowlist RENAME TO wallet_allowlist_old;
      CREATE TABLE wallet_allowlist (
        sector_id INTEGER NOT NULL REFERENCES sectors(id),
        chain TEXT NOT NULL,
        address TEXT NOT NULL,
        label TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (sector_id, chain, address)
      ) STRICT;

      INSERT OR IGNORE INTO wallet_allowlist (sector_id, chain, address, label, added_at)
      SELECT DISTINCT ec.sector_id, wl.chain, wl.address, wl.label, wl.added_at
      FROM wallet_allowlist_old wl
      JOIN engine_connections ec ON ec.id = wl.treasury_account_id || ':s' || ec.sector_id;

      DROP TABLE wallet_allowlist_old;

      ALTER TABLE wallet_sends RENAME TO wallet_sends_old;
      CREATE TABLE wallet_sends (
        id TEXT PRIMARY KEY,
        action_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        address_id TEXT NOT NULL REFERENCES orb_addresses(id),
        chain TEXT NOT NULL,
        intent_hash TEXT NOT NULL UNIQUE,
        budget_asset TEXT,
        budget_amount TEXT,
        handle_kind TEXT,
        handle_id TEXT,
        signed_bytes TEXT,
        tx_hash TEXT,
        state TEXT NOT NULL,
        fee_wei TEXT,
        l1_fee_wei TEXT,
        sponsor TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      INSERT INTO wallet_sends (
        id, action_id, seq, address_id, chain, intent_hash,
        budget_asset, budget_amount, handle_kind, handle_id,
        signed_bytes, tx_hash, state, fee_wei, l1_fee_wei,
        sponsor, created_at, updated_at
      )
      SELECT
        ws.id, ws.action_id, ws.seq, ws.wallet_account_id, ws.chain, ws.intent_hash,
        ws.budget_asset, ws.budget_amount, ws.handle_kind, ws.handle_id,
        ws.signed_bytes, ws.tx_hash, ws.state, ws.fee_wei, ws.l1_fee_wei,
        ws.sponsor, ws.created_at, ws.updated_at
      FROM wallet_sends_old ws
      WHERE ws.wallet_account_id IN (SELECT id FROM orb_addresses);

      DROP TABLE wallet_sends_old;
      CREATE INDEX wallet_sends_action_idx ON wallet_sends(action_id);
      CREATE INDEX wallet_sends_state_idx ON wallet_sends(state);

      DROP TABLE wallet_accounts;
      DROP TABLE treasury_accounts;
    `,
    verify(db) {
      hasColumns(db, "engine_connections", ["id", "sector_id", "name", "engine", "config", "created_at"]);
      hasColumns(db, "orb_addresses", ["id", "sector_id", "orb_id", "chain_type", "engine_connection_id", "address"]);
      hasColumns(db, "address_networks", ["address_id", "network", "gas_reserve", "added_by", "added_at"]);
      hasColumns(db, "retired_addresses", ["id", "address", "chain_type", "engine_ref", "retired_at"]);
      hasColumns(db, "wallet_allowlist", ["sector_id", "chain", "address", "label", "added_at"]);
      hasColumns(db, "wallet_sends", ["id", "action_id", "address_id", "chain", "intent_hash", "state"]);
      const paperOrbs = db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM orb_addresses oa JOIN sectors s ON s.id = oa.sector_id WHERE s.mode != 'live'`,
        )
        .get()!;
      if (paperOrbs.n > 0) throw new Error(`0048 verify failed: ${paperOrbs.n} orb_addresses in non-live sector`);
    },
  },
  {
    id: "0049-solana-networks",
    // Seeds Solana mainnet-beta and devnet in `chains`, reusing `check_contract` as the
    // on-chain guard program (Lighthouse `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`, decision 69),
    // and adds `native_decimals` so the host reads native coin decimals from the network row.
    sql: `
      ALTER TABLE chains ADD COLUMN native_decimals INTEGER NOT NULL DEFAULT 18;

      INSERT OR IGNORE INTO chains (caip2, name, nodes, native, native_decimals, explorer, check_contract)
      VALUES
        (
          'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
          'Solana Mainnet',
          '["https://api.mainnet-beta.solana.com"]',
          'SOL',
          9,
          'https://solscan.io',
          'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'
        ),
        (
          'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
          'Solana Devnet',
          '["https://api.devnet.solana.com"]',
          'SOL',
          9,
          'https://solscan.io/?cluster=devnet',
          'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'
        );
    `,
    verify(db) {
      const row = db
        .query<{ caip2: string; native_decimals: number; check_contract: string | null }, []>(
          "SELECT caip2, native_decimals, check_contract FROM chains WHERE caip2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'",
        )
        .get();
      if (!row || row.native_decimals !== 9 || row.check_contract !== "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95") {
        throw new Error("0049-solana-networks: Solana mainnet-beta row with Lighthouse guard and 9 decimals missing");
      }
    },
  },
  {
    id: "0050-hsk-orders-and-request-id",
    // Step 12.6a: add nullable unique wallet_sends.request_id for EIP-5792 dedup & restart recovery,
    // and split any legacy shared thread_store('hsk-chain', 'hsk-chain:orders:v1') row into per-orb
    // thread_storage('hsk-chain', orb_id) keyed via actions.id -> actions.orb_id.
    sql: `
      ALTER TABLE wallet_sends ADD COLUMN request_id TEXT;
      CREATE UNIQUE INDEX wallet_sends_request_id_idx ON wallet_sends (request_id) WHERE request_id IS NOT NULL;
    `,
    verify(db) {
      const legacy = db
        .query<{ value: string }, []>(
          "SELECT value FROM thread_store WHERE thread = 'hsk-chain' AND key = 'hsk-chain:orders:v1'",
        )
        .get();

      if (legacy) {
        let parsed: { orders?: Record<string, unknown>; burned?: Record<string, unknown> } = {};
        try {
          const raw = JSON.parse(legacy.value);
          if (raw && typeof raw === "object") parsed = raw;
        } catch (err) {
          console.warn(
            `[migration 0050-hsk-orders-and-request-id] malformed hsk-chain:orders:v1 JSON, dropping: ${String(err)}`,
          );
        }

        const byOrb = new Map<number, { orders: Record<string, unknown>; burned: Record<string, unknown> }>();
        const bucket = (orbId: number) => {
          let b = byOrb.get(orbId);
          if (!b) {
            b = { orders: {}, burned: {} };
            byOrb.set(orbId, b);
          }
          return b;
        };
        const findOrb = db.query<{ orb_id: number }, [string]>("SELECT orb_id FROM actions WHERE id = ?");

        if (parsed.orders && typeof parsed.orders === "object") {
          for (const [actionId, order] of Object.entries(parsed.orders)) {
            const act = findOrb.get(actionId);
            if (!act) {
              console.warn(
                `[migration 0050-hsk-orders-and-request-id] dropping orphan hsk-chain order "${actionId}" (no matching actions row)`,
              );
              continue;
            }
            bucket(act.orb_id).orders[actionId] = order;
          }
        }

        if (parsed.burned && typeof parsed.burned === "object") {
          for (const [actionId, mark] of Object.entries(parsed.burned)) {
            const act = findOrb.get(actionId);
            if (!act) {
              console.warn(
                `[migration 0050-hsk-orders-and-request-id] dropping orphan hsk-chain burned mark "${actionId}" (no matching actions row)`,
              );
              continue;
            }
            bucket(act.orb_id).burned[actionId] = mark;
          }
        }

        const now = Date.now();
        const readStorage = db.query<{ data: string; version: number }, [number]>(
          "SELECT data, version FROM thread_storage WHERE thread = 'hsk-chain' AND orb_id = ?",
        );
        const upsertStorage = db.query(
          `INSERT INTO thread_storage (thread, orb_id, data, updated_at, version)
           VALUES ('hsk-chain', ?, ?, ?, 1)
           ON CONFLICT (thread, orb_id) DO UPDATE SET
             data = excluded.data,
             updated_at = excluded.updated_at,
             version = thread_storage.version + 1`,
        );

        for (const [orbId, { orders, burned }] of byOrb) {
          const existing = readStorage.get(orbId);
          let merged: Record<string, unknown> = {};
          if (existing) {
            try {
              const cur = JSON.parse(existing.data);
              if (cur && typeof cur === "object") merged = cur;
            } catch {
              merged = {};
            }
          }
          const existingOrders =
            merged.orders && typeof merged.orders === "object" ? Object.fromEntries(Object.entries(merged.orders)) : {};
          const existingBurned =
            merged.burned && typeof merged.burned === "object" ? Object.fromEntries(Object.entries(merged.burned)) : {};
          merged.orders = { ...existingOrders, ...orders };
          merged.burned = { ...existingBurned, ...burned };
          upsertStorage.run(orbId, JSON.stringify(merged), now);
        }

        db.run("DELETE FROM thread_store WHERE thread = 'hsk-chain' AND key = 'hsk-chain:orders:v1'");
      }

      hasColumns(db, "wallet_sends", ["request_id"]);
      const idx = db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'wallet_sends_request_id_idx'",
        )
        .get();
      if (!idx) throw new Error("0050-hsk-orders-and-request-id: wallet_sends_request_id_idx is missing");

      const remaining = db
        .query<{ key: string }, []>(
          "SELECT key FROM thread_store WHERE thread = 'hsk-chain' AND key = 'hsk-chain:orders:v1'",
        )
        .get();
      if (remaining) throw new Error("0050-hsk-orders-and-request-id: hsk-chain:orders:v1 still in thread_store");

      const fkErrors = db.query("PRAGMA foreign_key_check").all();
      if (fkErrors.length > 0) {
        throw new Error(`0050-hsk-orders-and-request-id: foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
      }
    },
  },
  {
    id: "0051-instances-and-bindings",
    // Step 12.6b: unify thread execution identity under `instances(id)`, replace `deployment_lanes`
    // with `deployment_bindings`, move `secrets` -> `instance_secrets` (with `legacy_aad` for
    // startup/lazy AES-256-GCM reseal) and `thread_storage` -> `instance_storage`, repoint
    // `actions.thread_id` FK to `instances(id)`, rewrite numeric orb IDs in saved strategy files,
    // and keep `sector_threads` unchanged.
    sql: `
      PRAGMA defer_foreign_keys = ON;

      CREATE TABLE instances (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        sector_id    INTEGER NOT NULL REFERENCES sectors (id),
        thread       TEXT NOT NULL,
        release_hash TEXT NOT NULL REFERENCES thread_registry (hash),
        state        TEXT NOT NULL CHECK (state IN ('attached', 'detached')),
        created_at   INTEGER NOT NULL
      ) STRICT;

      ALTER TABLE orbs ADD COLUMN instance_id INTEGER REFERENCES instances (id);

      CREATE TABLE deployment_bindings (
        deployment_id INTEGER NOT NULL REFERENCES deployments (id),
        handle        TEXT NOT NULL,
        instance_id   INTEGER NOT NULL REFERENCES instances (id),
        stopped_at    INTEGER,
        PRIMARY KEY (deployment_id, handle)
      ) STRICT;

      CREATE TABLE instance_secrets (
        instance_id INTEGER NOT NULL REFERENCES instances (id),
        name        TEXT NOT NULL,
        value       BLOB NOT NULL,
        size        INTEGER NOT NULL,
        legacy_aad  TEXT,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (instance_id, name)
      ) STRICT;

      CREATE TABLE instance_storage (
        instance_id INTEGER NOT NULL REFERENCES instances (id),
        kind        TEXT NOT NULL DEFAULT 'thread' CHECK (kind IN ('thread', 'paper')),
        data        TEXT NOT NULL,
        version     INTEGER NOT NULL DEFAULT 1,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (instance_id, kind)
      ) STRICT;

      -- 1. Migrate every row of threads into instances, preserving exact threads.id as instances.id.
      INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at)
      SELECT t.id, o.sector_id, t.name, t.release_hash, t.state, t.created_at
      FROM threads t
      JOIN orbs o ON o.id = t.orb_id;

      UPDATE orbs
      SET instance_id = (
        SELECT t.id FROM threads t
        WHERE t.orb_id = orbs.id AND t.role = 'network' AND t.state = 'attached'
        ORDER BY t.id DESC LIMIT 1
      );

      -- 2. Create instances for every installed data thread in sector_threads (never for network threads).
      INSERT INTO instances (sector_id, thread, release_hash, state, created_at)
      SELECT
        st.sector_id,
        st.name,
        COALESCE(
          (SELECT tr.hash FROM thread_registry tr WHERE tr.name = st.name AND tr.state = 'installed' ORDER BY tr.id DESC LIMIT 1),
          (SELECT tr.hash FROM thread_registry tr WHERE tr.name = st.name ORDER BY tr.id DESC LIMIT 1)
        ),
        'attached',
        st.installed_at
      FROM sector_threads st
      WHERE st.state = 'installed'
        AND EXISTS (SELECT 1 FROM thread_registry tr WHERE tr.name = st.name)
        AND (
          SELECT json_extract(tr.manifest, '$.network')
          FROM thread_registry tr
          WHERE tr.name = st.name
          ORDER BY CASE WHEN tr.state = 'installed' THEN 0 ELSE 1 END, tr.id DESC
          LIMIT 1
        ) IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM threads t JOIN orbs o ON o.id = t.orb_id
          WHERE o.sector_id = st.sector_id AND t.name = st.name AND t.role = 'network'
        );

      -- 3. Rebuild actions so actions.thread_id references instances(id).
      CREATE TEMP TABLE actions_was_0051 AS SELECT * FROM actions;
      DROP TABLE actions;
      CREATE TABLE actions (
        id            TEXT PRIMARY KEY,
        sector_id     INTEGER NOT NULL REFERENCES sectors (id),
        orb_id        INTEGER NOT NULL REFERENCES orbs (id),
        mission_id    INTEGER REFERENCES missions (id),
        thread_id     INTEGER NOT NULL REFERENCES instances (id),
        kind          TEXT NOT NULL,
        target_id     TEXT REFERENCES actions (id),
        trade         TEXT,
        usd           REAL NOT NULL DEFAULT 0,
        trade_id      TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('requested', 'sent', 'unknown', 'resting', 'done', 'failed')),
        started_by    TEXT NOT NULL,
        mismatches    INTEGER NOT NULL DEFAULT 0,
        reason        TEXT,
        created_at    INTEGER NOT NULL,
        ask_id        TEXT,
        ask_to        TEXT,
        ask_sell      TEXT,
        ask_stop      TEXT,
        decided_price TEXT,
        expect        TEXT,
        ask_block     TEXT,
        resting_at    INTEGER,
        limits        TEXT
      ) STRICT;
      INSERT INTO actions (
        id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id,
        state, started_by, mismatches, reason, created_at,
        ask_id, ask_to, ask_sell, ask_stop, decided_price, expect, ask_block, resting_at, limits
      )
      SELECT
        id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id,
        state, started_by, mismatches, reason, created_at,
        ask_id, ask_to, ask_sell, ask_stop, decided_price, expect, ask_block, resting_at, limits
      FROM actions_was_0051;
      DROP TABLE actions_was_0051;
      CREATE INDEX actions_by_mission ON actions (mission_id);
      CREATE INDEX actions_by_state ON actions (state);
      CREATE UNIQUE INDEX actions_by_ask ON actions (mission_id, ask_id, trade_id) WHERE ask_id IS NOT NULL AND kind != 'cancel';
      CREATE TRIGGER action_final_stays BEFORE UPDATE OF state ON actions
      WHEN OLD.state IN ('done', 'failed') BEGIN SELECT RAISE(ABORT, 'done and failed are final'); END;

      -- 4. Copy secrets -> instance_secrets with legacy_aad for boot/lazy reseal.
      INSERT OR IGNORE INTO instance_secrets (instance_id, name, value, size, legacy_aad, updated_at)
      SELECT
        COALESCE(
          o.instance_id,
          (SELECT t.id FROM threads t WHERE t.orb_id = s.orb_id AND t.name = s.thread ORDER BY t.id DESC LIMIT 1)
        ),
        s.name,
        s.value,
        s.size,
        json_array(s.thread, s.orb_id, s.name),
        s.set_at
      FROM secrets s
      LEFT JOIN orbs o ON o.id = s.orb_id
      WHERE COALESCE(
        o.instance_id,
        (SELECT t.id FROM threads t WHERE t.orb_id = s.orb_id AND t.name = s.thread ORDER BY t.id DESC LIMIT 1)
      ) IS NOT NULL;

      -- 5. Copy thread_storage -> instance_storage (skipping orphan orb_id = 0 rows; preserving paper vs thread namespace).
      INSERT OR IGNORE INTO instance_storage (instance_id, kind, data, version, updated_at)
      SELECT
        COALESCE(
          o.instance_id,
          (SELECT t.id FROM threads t WHERE t.orb_id = ts.orb_id AND t.name = ts.thread ORDER BY t.id DESC LIMIT 1)
        ),
        CASE WHEN ts.thread = 'paper' THEN 'paper' ELSE 'thread' END,
        ts.data,
        ts.version,
        ts.updated_at
      FROM thread_storage ts
      LEFT JOIN orbs o ON o.id = ts.orb_id
      WHERE COALESCE(
        o.instance_id,
        (SELECT t.id FROM threads t WHERE t.orb_id = ts.orb_id AND t.name = ts.thread ORDER BY t.id DESC LIMIT 1)
      ) IS NOT NULL;

      -- 6. Copy deployment_lanes -> deployment_bindings.
      INSERT OR IGNORE INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at)
      SELECT dl.deployment_id, dl.connection, o.instance_id, dl.stopped_at
      FROM deployment_lanes dl
      JOIN orbs o ON o.id = dl.orb_id
      WHERE o.instance_id IS NOT NULL;

      -- 7. Drop legacy tables.
      DROP TABLE threads;
      DROP TABLE deployment_lanes;
      DROP TABLE secrets;
      DROP TABLE thread_storage;
    `,
    verify(db) {
      // Backfill data-thread deployment_bindings from deployments.file
      const deps = db
        .query<{ id: number; sector_id: number; file: string | null }, []>(
          "SELECT id, sector_id, file FROM deployments WHERE file IS NOT NULL",
        )
        .all();
      const findDataInstance = db.query<{ id: number }, [number, string]>(
        "SELECT id FROM instances WHERE sector_id = ? AND thread = ? AND state = 'attached' ORDER BY id DESC LIMIT 1",
      );
      const insertBinding = db.query(
        "INSERT OR IGNORE INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, ?, ?)",
      );
      const findOrbThread = db.query<{ thread: string }, [number]>(
        "SELECT i.thread FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ?",
      );

      const UsesDoc = z.looseObject({
        uses: z.record(z.string(), z.looseObject({ orb: z.unknown().optional(), thread: z.unknown().optional() })).optional(),
      });
      const rewriteFileOrbs = (raw: string): { changed: boolean; file: string } => {
        try {
          const parsed = UsesDoc.safeParse(JSON.parse(raw));
          if (!parsed.success || !parsed.data.uses) return { changed: false, file: raw };
          let changed = false;
          for (const entry of Object.values(parsed.data.uses)) {
            if (typeof entry.orb === "number" && Number.isInteger(entry.orb)) {
              const found = findOrbThread.get(entry.orb);
              if (found) {
                entry.orb = found.thread;
                changed = true;
              }
            }
          }
          return changed ? { changed: true, file: JSON.stringify(parsed.data) } : { changed: false, file: raw };
        } catch {
          return { changed: false, file: raw };
        }
      };

      for (const dep of deps) {
        if (!dep.file) continue;
        try {
          const parsed = UsesDoc.safeParse(JSON.parse(dep.file));
          if (parsed.success && parsed.data.uses) {
            for (const [handle, entry] of Object.entries(parsed.data.uses)) {
              if (typeof entry.thread === "string") {
                const inst = findDataInstance.get(dep.sector_id, entry.thread);
                if (inst) insertBinding.run(dep.id, handle, inst.id);
              }
            }
          }
        } catch {
          // ignore malformed legacy file
        }
        const rewritten = rewriteFileOrbs(dep.file);
        if (rewritten.changed) {
          db.query("UPDATE deployments SET file = ? WHERE id = ?").run(rewritten.file, dep.id);
        }
      }

      // Rewrite any template_versions.file with numeric uses.<k>.orb and recompute hash.
      const versions = db
        .query<{ id: number; file: string | null }, []>(
          "SELECT id, file FROM template_versions WHERE file IS NOT NULL",
        )
        .all();
      const toRewrite: { id: number; file: string; hash: string }[] = [];
      for (const v of versions) {
        if (!v.file) continue;
        const rewritten = rewriteFileOrbs(v.file);
        if (rewritten.changed) {
          toRewrite.push({ id: v.id, file: rewritten.file, hash: canonicalHash(JSON.parse(rewritten.file)) });
        }
      }
      if (toRewrite.length > 0) {
        db.run("DROP TRIGGER IF EXISTS versions_are_fixed");
        const updateVersion = db.query("UPDATE template_versions SET file = ?, hash = ? WHERE id = ?");
        for (const v of toRewrite) updateVersion.run(v.file, v.hash, v.id);
        db.run(
          "CREATE TRIGGER versions_are_fixed BEFORE UPDATE ON template_versions BEGIN SELECT RAISE(ABORT, 'a template version never changes'); END",
        );
      }

      hasColumns(db, "instances", ["id", "sector_id", "thread", "release_hash", "state", "created_at"]);
      hasColumns(db, "orbs", ["instance_id"]);
      hasColumns(db, "deployment_bindings", ["deployment_id", "handle", "instance_id", "stopped_at"]);
      hasColumns(db, "instance_secrets", ["instance_id", "name", "value", "size", "legacy_aad", "updated_at"]);
      hasColumns(db, "instance_storage", ["instance_id", "kind", "data", "version", "updated_at"]);
      hasColumns(db, "actions", ["id", "thread_id", "ask_id", "limits"]);

      for (const dropped of ["threads", "deployment_lanes", "secrets", "thread_storage"]) {
        const exists = db
          .query<{ name: string }, [string]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(dropped);
        if (exists) throw new Error(`0051-instances-and-bindings: table ${dropped} was not dropped`);
      }

      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'action_final_stays'").get()) {
        throw new Error("0051-instances-and-bindings: action_final_stays trigger missing");
      }
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'versions_are_fixed'").get()) {
        throw new Error("0051-instances-and-bindings: versions_are_fixed trigger missing");
      }

      const fkErrors = db.query("PRAGMA foreign_key_check").all();
      if (fkErrors.length > 0) {
        throw new Error(`0051-instances-and-bindings: foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
      }
    },
  },
  {
    id: "0052-versioned-store",
    sql: `
      ALTER TABLE thread_store ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
    `,
    verify(db) {
      hasColumns(db, "thread_store", ["thread", "key", "value", "size", "updated_at", "version"]);
      const fkErrors = db.query("PRAGMA foreign_key_check").all();
      if (fkErrors.length > 0) {
        throw new Error(`0052-versioned-store: foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
      }
    },
  },
  {
    id: "0053-wiring-approvals",
    sql: `
      ALTER TABLE deployments ADD COLUMN approved_wiring TEXT;
      ALTER TABLE deployments ADD COLUMN approved_hash TEXT;
      ALTER TABLE deployments ADD COLUMN upgrade_base_hash TEXT;
      ALTER TABLE missions ADD COLUMN approval_hash TEXT;
    `,
    verify(db) {
      hasColumns(db, "deployments", ["approved_wiring", "approved_hash", "upgrade_base_hash"]);
      hasColumns(db, "missions", ["approval_hash"]);
      const fkErrors = db.query("PRAGMA foreign_key_check").all();
      if (fkErrors.length > 0) {
        throw new Error(`0053-wiring-approvals: foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
      }
    },
  },
  {
    id: "0054-providers-and-drop-allowlist",
    sql: `
      DROP TABLE IF EXISTS wallet_allowlist;

      CREATE TABLE provider_connections (
        id TEXT PRIMARY KEY,
        sector_id INTEGER NOT NULL REFERENCES sectors(id),
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        config TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        archived_at INTEGER
      ) STRICT;
      CREATE INDEX provider_connections_sector_idx ON provider_connections(sector_id);

      INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at, archived_at)
      SELECT id, sector_id, name, engine, config, created_at, archived_at
      FROM engine_connections;

      CREATE TEMP TABLE address_networks_was_0054 AS SELECT * FROM address_networks;
      CREATE TEMP TABLE wallet_sends_was_0054 AS SELECT * FROM wallet_sends;
      CREATE TEMP TABLE orb_addresses_was_0054 AS SELECT * FROM orb_addresses;
      CREATE TEMP TABLE retired_addresses_was_0054 AS SELECT * FROM retired_addresses;

      DROP TABLE address_networks;
      DROP TABLE wallet_sends;
      DROP TABLE orb_addresses;
      DROP TABLE retired_addresses;
      DROP TABLE engine_connections;

      CREATE TABLE orb_addresses (
        id TEXT PRIMARY KEY,
        sector_id INTEGER NOT NULL REFERENCES sectors(id),
        orb_id INTEGER REFERENCES orbs(id),
        chain_type TEXT NOT NULL,
        provider_connection_id TEXT NOT NULL REFERENCES provider_connections(id),
        provider_ref TEXT NOT NULL,
        address TEXT NOT NULL,
        account_type TEXT NOT NULL,
        provisioning_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        released_at INTEGER
      ) STRICT;

      INSERT INTO orb_addresses (
        id, sector_id, orb_id, chain_type, provider_connection_id,
        provider_ref, address, account_type, provisioning_id, created_at, released_at
      )
      SELECT
        id, sector_id, orb_id, chain_type, engine_connection_id,
        engine_ref, address, account_type, provisioning_id, created_at, released_at
      FROM orb_addresses_was_0054;
      DROP TABLE orb_addresses_was_0054;

      CREATE UNIQUE INDEX orb_addresses_live_unique
        ON orb_addresses(orb_id, chain_type)
        WHERE orb_id IS NOT NULL AND released_at IS NULL;
      CREATE INDEX orb_addresses_sector_idx ON orb_addresses(sector_id);

      CREATE TABLE address_networks (
        address_id TEXT NOT NULL REFERENCES orb_addresses(id),
        network TEXT NOT NULL REFERENCES chains(caip2),
        gas_reserve TEXT,
        added_by TEXT NOT NULL CHECK (added_by IN ('agentix', 'owner', 'thread')),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (address_id, network)
      ) STRICT;

      INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
      SELECT address_id, network, gas_reserve, added_by, added_at
      FROM address_networks_was_0054;
      DROP TABLE address_networks_was_0054;

      CREATE TABLE wallet_sends (
        id TEXT PRIMARY KEY,
        action_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        address_id TEXT NOT NULL REFERENCES orb_addresses(id),
        chain TEXT NOT NULL,
        intent_hash TEXT NOT NULL UNIQUE,
        budget_asset TEXT,
        budget_amount TEXT,
        handle_kind TEXT,
        handle_id TEXT,
        signed_bytes TEXT,
        tx_hash TEXT,
        state TEXT NOT NULL,
        fee_wei TEXT,
        l1_fee_wei TEXT,
        sponsor TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        request_id TEXT
      ) STRICT;

      INSERT INTO wallet_sends (
        id, action_id, seq, address_id, chain, intent_hash,
        budget_asset, budget_amount, handle_kind, handle_id,
        signed_bytes, tx_hash, state, fee_wei, l1_fee_wei,
        sponsor, created_at, updated_at, request_id
      )
      SELECT
        id, action_id, seq, address_id, chain, intent_hash,
        budget_asset, budget_amount, handle_kind, handle_id,
        signed_bytes, tx_hash, state, fee_wei, l1_fee_wei,
        sponsor, created_at, updated_at, request_id
      FROM wallet_sends_was_0054;
      DROP TABLE wallet_sends_was_0054;

      CREATE INDEX wallet_sends_action_idx ON wallet_sends(action_id);
      CREATE UNIQUE INDEX wallet_sends_request_id_idx ON wallet_sends (request_id) WHERE request_id IS NOT NULL;

      CREATE TABLE retired_addresses (
        id TEXT PRIMARY KEY,
        address TEXT NOT NULL,
        chain_type TEXT NOT NULL,
        provider_connection_id TEXT REFERENCES provider_connections(id),
        provider_ref TEXT NOT NULL,
        retired_at INTEGER NOT NULL
      ) STRICT;

      INSERT INTO retired_addresses (id, address, chain_type, provider_connection_id, provider_ref, retired_at)
      SELECT id, address, chain_type, engine_connection_id, engine_ref, retired_at
      FROM retired_addresses_was_0054;
      DROP TABLE retired_addresses_was_0054;
    `,
    verify(db) {
      hasColumns(db, "provider_connections", ["id", "sector_id", "name", "provider", "config", "created_at"]);
      hasColumns(db, "orb_addresses", [
        "id",
        "sector_id",
        "orb_id",
        "chain_type",
        "provider_connection_id",
        "provider_ref",
        "address",
      ]);
      hasColumns(db, "retired_addresses", [
        "id",
        "address",
        "chain_type",
        "provider_connection_id",
        "provider_ref",
        "retired_at",
      ]);
      for (const dropped of ["engine_connections", "wallet_allowlist"]) {
        const exists = db
          .query<{ name: string }, [string]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(dropped);
        if (exists) throw new Error(`0054-providers-and-drop-allowlist: table ${dropped} was not dropped`);
      }
      const fkErrors = db.query("PRAGMA foreign_key_check").all();
      if (fkErrors.length > 0) {
        throw new Error(`0054-providers-and-drop-allowlist: foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
      }
    },
  },
  {
    // Soft-delete templates while keeping template_versions & historical deployments/missions intact.
    id: "0055-template-deleted-at",
    sql: `
      ALTER TABLE templates ADD COLUMN deleted_at INTEGER;
    `,
    verify(db) {
      hasColumns(db, "templates", ["deleted_at"]);
    },
  },
  {
    // Step 12.8: Seed Uniswap EVM chains (Base, Arbitrum One, Ethereum, OP Mainnet, Unichain)
    // with Uniswap Calibur v1.1.0 for delegate_contract.
    id: "0056-uniswap-chains",
    sql: `
      INSERT OR IGNORE INTO chains (caip2, name, nodes, native, native_decimals, explorer, delegate_contract)
      VALUES
        (
          'eip155:8453',
          'Base',
          '["https://mainnet.base.org"]',
          'ETH',
          18,
          'https://basescan.org',
          '0x000000005c84F8Fd50b21CAC312528A64437030e'
        ),
        (
          'eip155:42161',
          'Arbitrum One',
          '["https://arb1.arbitrum.io/rpc"]',
          'ETH',
          18,
          'https://arbiscan.io',
          '0x000000005c84F8Fd50b21CAC312528A64437030e'
        ),
        (
          'eip155:1',
          'Ethereum',
          '["https://eth.llamarpc.com"]',
          'ETH',
          18,
          'https://etherscan.io',
          '0x000000005c84F8Fd50b21CAC312528A64437030e'
        ),
        (
          'eip155:10',
          'OP Mainnet',
          '["https://mainnet.optimism.io"]',
          'ETH',
          18,
          'https://optimistic.etherscan.io',
          '0x000000005c84F8Fd50b21CAC312528A64437030e'
        ),
        (
          'eip155:130',
          'Unichain',
          '["https://mainnet.unichain.org"]',
          'ETH',
          18,
          'https://uniscan.xyz',
          '0x000000005c84F8Fd50b21CAC312528A64437030e'
        );
    `,
    verify(db) {
      for (const caip2 of ["eip155:8453", "eip155:42161"]) {
        const row = db
          .query<{ caip2: string; delegate_contract: string | null }, [string]>(
            "SELECT caip2, delegate_contract FROM chains WHERE caip2 = ?",
          )
          .get(caip2);
        if (!row) throw new Error(`0056-uniswap-chains: missing chain ${caip2}`);
      }
    },
  },
];
