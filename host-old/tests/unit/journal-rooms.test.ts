// Build plan 6.7a: every journal entry names its mission, and the journal's two rooms. Against
// docs/reference/threads/rooms/journal.mdx. Each rule on the page that this step builds is proved on real rows
// through the journal's own functions, with the rooms router the host runs.
import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { createRooms, RoomRefused, type Rooms } from "../../src/infrastructure/rooms";
import { append, appendAsThread, followJournal, joinJournal, journalRooms, journalWatcher, rateEntry, readMissionJournal, relayJournal } from "../../src/trading/journal";

const T0 = 1_793_106_000_000;

/** The entries a room's newest message holds, newest first. */
const bodiesOf = (rooms: Rooms, room: string): Record<string, unknown>[] =>
  (rooms.newest(room) as unknown as { body?: Record<string, unknown>[] } | null)?.body ?? [];

/** Two sectors. Sector 1 runs missions 7 and 8 on orb 1; sector 2 runs mission 9 on orb 2. */
function world() {
  const db = new Database(":memory:", { strict: true });
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);
  for (const s of [1, 2]) db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (?, 1, ?, 'Desk', 'paper', 'active', ?)", [s, `c-s${s}`, T0]);
  for (const [orb, sector] of [[1, 1], [2, 2]] as const) {
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (?, ?, ?, 'paper-net', 'Main', 'connected', ?)", [orb, sector, `c-o${orb}`, T0]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', '{}', 'installed', ?)", [`h${orb}`, `n${orb}`, T0]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (?, (SELECT sector_id FROM orbs WHERE id = ?), 'n', ?, 'attached', ?)", [orb, orb, `h${orb}`, T0]); db.run("UPDATE orbs SET instance_id = ? WHERE id = ?", [orb, orb]);
  }
  for (const [id, sector, orb] of [[7, 1, 1], [8, 1, 1], [9, 2, 2]] as const) {
    db.run(
      "INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, NULL, 'user', 'live', ?, 'x', ?)",
      [id, sector, `c-m${id}`, T0]
    );
  }
  const rooms = createRooms({ declared: () => journalRooms(), log: () => {} });
  return { db, rooms };
}

const count = (db: Database) => (db.query("SELECT COUNT(*) AS n FROM journal").get() as { n: number }).n;
const CHAT = { text: "Why did you pick 80?" };

describe("every entry names its mission", () => {
  test("append refuses a by.kind that is not one of the eight kinds", () => {
    const { db } = world();
    expect(() => append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "reflex" } as never, content: CHAT })).toThrow();
    expect(count(db)).toBe(0);
  });

  test("the mission is a column, and an entry carries it, not its content", () => {
    const { db } = world();
    const seq = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: CHAT });
    const row = db.query("SELECT mission_id, content FROM journal WHERE seq = ?").get(seq) as { mission_id: number; content: string };
    expect(row.mission_id).toBe(7);
    expect(JSON.parse(row.content)).toEqual(CHAT);
  });
});

describe("the journal's two rooms", () => {
  // proves: threads/rooms/journal.2, threads/rooms/journal.3
  test("an entry naming mission 7 is published in journal.1.7 and not in journal.1", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const heard: string[] = [];
    joinJournal(rooms, { sector: 1 }, "journal.1.7", { name: "mission 7" }, (m) => void heard.push(m.room));
    joinJournal(rooms, { sector: 1 }, "journal.1", { name: "sector 1" }, (m) => void heard.push(m.room));
    const seq = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: CHAT });
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1.7")[0]).toMatchObject({ seq, mission_id: 7, type: "chat" });
    expect(rooms.newest("journal.1")).toBeNull();
    expect(heard).toEqual(["journal.1.7"]);
  });

  // proves: threads/rooms/journal.3
  test("an entry with no mission goes to journal.1, and no mission room hears it", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const seq = append(db, { sector_id: 1, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "sector", id: 1 }, policy: {} } });
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1")[0]).toMatchObject({ seq, mission_id: null, type: "policy.changed" });
    expect(rooms.newest("journal.1.7")).toBeNull();
  });

  // proves: threads/rooms/journal.5
  test("an entry failing its type's schema is never published, and never written", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const before = count(db);
    expect(() => append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: 5 } })).toThrow();
    await rooms.drain();
    expect(count(db)).toBe(before);
    expect(rooms.newest("journal.1.7")).toBeNull();
  });

  // proves: threads/rooms/journal.8
  test("a listener of another sector can't join a journal room", () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    expect(() => joinJournal(rooms, { sector: 2 }, "journal.1.7", { name: "other sector" }, () => {})).toThrow(RoomRefused);
    expect(() => joinJournal(rooms, { sector: 2 }, "journal.1", { name: "other sector" }, () => {})).toThrow(RoomRefused);
    expect(() => joinJournal(rooms, { sector: 1 }, "journal.1.7", { name: "same sector" }, () => {})).not.toThrow();
  });

  // proves: threads/rooms/journal.2
  test("a mission's journal is its entries with its mission_id, in seq order, at most 500 a page", () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const a = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: "a" } });
    append(db, { sector_id: 1, mission_id: 8, type: "chat", by: { kind: "user" }, content: { text: "b" } });
    const c = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: "c" } });
    append(db, { sector_id: 1, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "sector", id: 1 }, policy: {} } });
    expect(readMissionJournal(db, 7, 0, 500).map((e) => e.seq)).toEqual([a, c]);
    expect(readMissionJournal(db, 7, a, 500).map((e) => e.seq)).toEqual([c]);
    expect(readMissionJournal(db, 7, 0, 1).map((e) => e.seq)).toEqual([a]);
  });
});

describe("a room's message", () => {
  // proves: threads/rooms/journal.3
  test("holds as many entries as its longest listener asks for, newest first, and at least one", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    rooms.subscribe("journal.1.7", { last: 2, who: "host", name: "two" }, () => {});
    const a = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: "a" } });
    const b = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: "b" } });
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1.7").map((e) => e.seq)).toEqual([b, a]);
    expect(rooms.wanted("host")).toContainEqual({ room: "journal.1.7", last: 2 });
    const c = append(db, { sector_id: 1, mission_id: 8, type: "chat", by: { kind: "user" }, content: { text: "c" } });
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1.8").map((e) => e.seq)).toEqual([c]);
  });
});

describe("a thread's own types", () => {
  const cryptonews = {
    name: "cryptonews",
    contributes: {
      journal_types: {
        headline: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false },
      },
    },
  };
  const other = { name: "x", contributes: {} };

  // proves: threads/rooms/journal.5
  test("thread x writing cryptonews.headline is refused and never published", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const before = count(db);
    expect(() => appendAsThread(db, other, { sector_id: 1, mission_id: 7, type: "cryptonews.headline", cause: null, content: { title: "x" }, at: T0 })).toThrow();
    await rooms.drain();
    expect(count(db)).toBe(before);
    expect(rooms.newest("journal.1.7")).toBeNull();
  });

  // proves: threads/rooms/journal.5
  test("cryptonews writing a type its manifest doesn't declare is refused and never published", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const before = count(db);
    expect(() => appendAsThread(db, cryptonews, { sector_id: 1, mission_id: 7, type: "cryptonews.summary", cause: null, content: { title: "x" }, at: T0 })).toThrow();
    expect(() => appendAsThread(db, cryptonews, { sector_id: 1, mission_id: 7, type: "cryptonews.headline", cause: null, content: { title: 5 }, at: T0 })).toThrow();
    await rooms.drain();
    expect(count(db)).toBe(before);
    expect(rooms.newest("journal.1.7")).toBeNull();
  });

  // proves: threads/rooms/journal.3
  test("a declared type with content that fits is published in the mission's room", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const seq = appendAsThread(db, cryptonews, { sector_id: 1, mission_id: 7, type: "cryptonews.headline", cause: null, content: { title: "Rates hold" }, at: T0 });
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1.7")[0]).toMatchObject({ seq, type: "cryptonews.headline", by: { kind: "thread", id: "cryptonews" } });
  });
});

describe("rating an entry", () => {
  // proves: threads/rooms/journal.9
  test("POST /journal/:id/feedback writes user.feedback in that entry's mission", () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const seq = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: CHAT });
    const id = (db.query("SELECT id FROM journal WHERE seq = ?").get(seq) as { id: number }).id;
    rateEntry(db, id, { rating: "down", comment: "too big" });
    const feedback = readMissionJournal(db, 7, 0, 500).find((e) => e.type === "user.feedback");
    expect(feedback).toMatchObject({ mission_id: 7, by: { kind: "user" }, content: { about: seq, rating: "down", comment: "too big" } });
  });

  test("feedback needs a rating or a comment", () => {
    const { db } = world();
    const seq = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: CHAT });
    const id = (db.query("SELECT id FROM journal WHERE seq = ?").get(seq) as { id: number }).id;
    expect(() => rateEntry(db, id, {})).toThrow();
  });
});

describe("following the journal", () => {
  // proves: threads/rooms/journal.10
  test("a follower gives every entry it has not seen, by seq, once each", () => {
    const { db } = world();
    const follow = followJournal(db);
    const seqs = Array.from({ length: 20 }, (_, i) => append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: `m${i}` } }));
    expect(seqs.map(() => follow.next(1)?.seq)).toEqual(seqs);
    expect(follow.next(1)).toBeNull();
  });

  // proves: threads/rooms/journal.10
  test("a watcher that starts now hears only what is written after it started", () => {
    const { db } = world();
    append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: CHAT });
    const heard: number[] = [];
    const wake = journalWatcher(db, null, (e) => heard.push(e.seq));
    wake(1);
    expect(heard).toEqual([]);
    const seq = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: CHAT });
    wake(1);
    expect(heard).toEqual([seq]);
  });

  // proves: threads/rooms/journal.10
  test("20 entries appended in one millisecond each reach a watcher exactly once, even when the room hands over only the newest", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    const heard: number[] = [];
    const wake = journalWatcher(db, null, (e) => heard.push(e.seq));
    rooms.watch("journal.{sector}.{mission}", { name: "watcher" }, (m) => wake(Number(m.room.split(".")[1])));
    const clock = spyOn(Date, "now").mockReturnValue(T0);
    let seqs: number[];
    try {
      seqs = Array.from({ length: 20 }, (_, i) => append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: `b${i}` } }));
      await rooms.drain();
    } finally { clock.mockRestore(); }
    expect(bodiesOf(rooms, "journal.1.7").map((e) => e.seq)).toEqual([seqs.at(-1)]);
    expect(heard).toEqual(seqs);
    wake(1);
    expect(heard).toEqual(seqs);
  });

  // proves: threads/rooms/journal.10
  test("a failed callback retries the entry before advancing", () => {
    const { db } = world();
    const heard: number[] = [];
    let fail = true;
    const wake = journalWatcher(db, null, (e) => {
      if (fail) { fail = false; throw new Error("retry"); }
      heard.push(e.seq);
    });
    const seqs = Array.from({ length: 2 }, (_, i) => append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: `retry${i}` } }));
    expect(() => wake(1)).toThrow("retry");
    wake(1);
    expect(heard).toEqual(seqs);
  });

  // proves: threads/rooms/journal.10
  test("20 entries, each with its own wake, each reach a watcher once", () => {
    const { db } = world();
    const heard: number[] = [];
    const wake = journalWatcher(db, null, (e) => heard.push(e.seq));
    const seqs = Array.from({ length: 20 }, (_, i) => {
      const seq = append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: `w${i}` } });
      wake(1);
      return seq;
    });
    expect(heard).toEqual(seqs);
  });

  // proves: threads/rooms/journal.10
  test("each watcher has its own cursor: two of them each hear every entry they want, once", () => {
    const { db } = world();
    const all: number[] = [];
    const chats: number[] = [];
    const wakeAll = journalWatcher(db, null, (e) => all.push(e.seq));
    const wakeChats = journalWatcher(db, (t) => t === "chat", (e) => chats.push(e.seq));
    const seqs = Array.from({ length: 5 }, (_, i) => append(db, { sector_id: 1, mission_id: 7, type: "chat", by: { kind: "user" }, content: { text: `c${i}` } }));
    const policy = append(db, { sector_id: 1, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "sector", id: 1 }, policy: {} } });
    wakeAll(1);
    wakeChats(1);
    wakeAll(1);
    wakeChats(1);
    expect(chats).toEqual(seqs);
    expect(all).toEqual([...seqs, policy]);
  });
});

describe("the relay when an entry doesn't fit its room's schema", () => {
  test("a malformed batch can neither take the process down nor starve the other rooms", async () => {
    const { db, rooms } = world();
    relayJournal(db, rooms);
    joinJournal(rooms, { sector: 1 }, "journal.1.8", { name: "mission 8" }, () => {});
    // A writer that bypassed the write-side schema check (a raw SQL insert,
    // like the old fixtures used to do): `mission_id` inside the content is
    // not a field the room's schema knows (additionalProperties: false).
    const { seq } = db.query("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM journal WHERE sector_id = 1").get() as { seq: number };
    db.query("INSERT INTO journal (sector_id, mission_id, seq, type, at, visible_at, by_kind, by_id, cause, content) VALUES (1, 7, ?, 'chat', ?, ?, 'user', NULL, NULL, ?)").run(seq, T0, T0, JSON.stringify({ mission_id: 7, text: "malformed" }));
    const good = append(db, { sector_id: 1, mission_id: 8, type: "chat", by: { kind: "user" }, content: { text: "good append" } });
    // Today this kills the test run itself: the relay publish throws RoomRefused
    // inside a bare queueMicrotask with nothing above it to catch it.
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1.8")[0]).toMatchObject({ seq: good });
    const later = append(db, { sector_id: 1, mission_id: 8, type: "chat", by: { kind: "user" }, content: { text: "later append" } });
    await rooms.drain();
    expect(bodiesOf(rooms, "journal.1.8")[0]).toMatchObject({ seq: later });
  });
});
