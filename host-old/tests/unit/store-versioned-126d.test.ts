import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { storeRoute } from "../../src/sandbox/sandboxes";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";

type StoreClient = {
  read(key: string): Promise<{ value: string | null; version: string }>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string, version?: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
};

function makeStoreClient(db: Database, thread: string, opts?: { quota?: number; readOnly?: boolean }): StoreClient {
  const url = (key: string) => `http://host/store?key=${encodeURIComponent(key)}`;
  return {
    async read(key) {
      const r = await storeRoute(db, thread, new Request(url(key)), opts);
      if (r.status === 404) return { value: null, version: r.headers.get("etag") ?? "0" };
      if (!r.ok) throw new Error(`store read failed: ${r.status}`);
      return { value: await r.text(), version: r.headers.get("etag") ?? "1" };
    },
    async get(key) {
      const r = await storeRoute(db, thread, new Request(url(key)), opts);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`store read failed: ${r.status}`);
      return r.text();
    },
    async put(key, value, version) {
      const headers = version !== undefined ? { "if-match": String(version) } : undefined;
      const r = await storeRoute(db, thread, new Request(url(key), { method: "PUT", headers, body: value }), opts);
      if (r.status === 412) return false;
      if (!r.ok) throw new Error((await r.text()) || `store write failed: ${r.status}`);
      return true;
    },
    async delete(key) {
      const r = await storeRoute(db, thread, new Request(url(key), { method: "DELETE" }), opts);
      if (!r.ok) throw new Error((await r.text()) || `store delete failed: ${r.status}`);
    },
    async list(prefix = "") {
      const r = await storeRoute(db, thread, new Request(`http://host/store/keys?prefix=${encodeURIComponent(prefix)}`), opts);
      if (!r.ok) throw new Error(`store list failed: ${r.status}`);
      return (await r.json()) as string[];
    },
  };
}

function freshDb(): Database {
  const db = new Database(":memory:");
  migrate(db);
  return db;
}

describe("12.6d versioned thread_store", () => {
  test("read returns { value: null, version: '0' } on miss, put with '0' succeeds (version '1'), stale put with '0' returns 412 (false)", async () => {
    const db = freshDb();
    try {
      const store = makeStoreClient(db, "binance-testnet");

      const miss = await store.read("bars/test");
      expect(miss).toEqual({ value: null, version: "0" });

      const firstPut = await store.put("bars/test", JSON.stringify([1]), "0");
      expect(firstPut).toBe(true);

      const afterFirst = await store.read("bars/test");
      expect(afterFirst).toEqual({ value: JSON.stringify([1]), version: "1" });

      // Stale version "0" must fail with 412 -> false
      const stalePut = await store.put("bars/test", JSON.stringify([2]), "0");
      expect(stalePut).toBe(false);

      // Value and version unchanged
      expect(await store.read("bars/test")).toEqual({ value: JSON.stringify([1]), version: "1" });

      // Matching version "1" succeeds and bumps to "2"
      const secondPut = await store.put("bars/test", JSON.stringify([1, 2]), "1");
      expect(secondPut).toBe(true);
      expect(await store.read("bars/test")).toEqual({ value: JSON.stringify([1, 2]), version: "2" });
    } finally {
      db.close();
    }
  });

  test("two concurrent keep() writers into the same 500-bar chunk preserve every bar without overwriting each other", async () => {
    const db = freshDb();
    try {
      const kit = await import(THREAD_KIT_URL);
      const { keep, barItem, msOf } = kit as {
        keep: (store: StoreClient, opts: { source: string; assets: string[]; interval: string }, items: unknown[]) => Promise<void>;
        barItem: (t: number, ms: number, body: Record<string, unknown>) => { time: number; visible_at: number; body: Record<string, unknown> };
        msOf: (interval: string) => number;
      };

      const ms = msOf("1h");
      const base = Math.floor(Date.UTC(2026, 0, 1) / (500 * ms)) * (500 * ms);

      // Wrap store so both concurrent writers observe the same initial version before either writes,
      // forcing a real 412 CAS retry in mergeChunk.
      const baseStore = makeStoreClient(db, "binance-testnet");
      let readsAtBarrier = 0;
      let releaseBarrier!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const racingStore: StoreClient = {
        ...baseStore,
        async read(key) {
          const res = await baseStore.read(key);
          if (readsAtBarrier < 2) {
            readsAtBarrier++;
            if (readsAtBarrier === 2) releaseBarrier();
            await barrier;
          }
          return res;
        },
      };

      const barA = barItem(base + ms * 1, ms, { open: "100", high: "105", low: "99", close: "104", volume: "10" });
      const barB = barItem(base + ms * 2, ms, { open: "104", high: "108", low: "103", close: "107", volume: "12" });

      await Promise.all([
        keep(racingStore, { source: "binance-testnet", assets: ["BTC", "USDT"], interval: "1h" }, [barA]),
        keep(racingStore, { source: "binance-testnet", assets: ["BTC", "USDT"], interval: "1h" }, [barB]),
      ]);

      const keys = await baseStore.list("bars/");
      expect(keys.length).toBe(1);
      const { value, version } = await baseStore.read(keys[0]!);
      expect(version).toBe("2");
      const stored = JSON.parse(value!) as { time: number }[];
      expect(stored.map((b) => b.time)).toEqual([barA.time, barB.time]);
    } finally {
      db.close();
    }
  });

  test("testnet and mainnet bars of the same pair never share a key in thread_store", async () => {
    const db = freshDb();
    try {
      const kit = await import(THREAD_KIT_URL);
      const { keep, barItem, msOf } = kit as {
        keep: (store: StoreClient, opts: { source: string; assets: string[]; interval: string }, items: unknown[]) => Promise<void>;
        barItem: (t: number, ms: number, body: Record<string, unknown>) => { time: number; visible_at: number; body: Record<string, unknown> };
        msOf: (interval: string) => number;
      };

      const store = makeStoreClient(db, "binance");
      const ms = msOf("1h");
      const t = Date.UTC(2026, 0, 1);
      const testnetBar = barItem(t, ms, { open: "1", high: "2", low: "1", close: "2", volume: "5" });
      const mainnetBar = barItem(t, ms, { open: "90000", high: "91000", low: "89000", close: "90500", volume: "100" });

      await keep(store, { source: "binance-testnet", assets: ["BTC", "USDT"], interval: "1h" }, [testnetBar]);
      await keep(store, { source: "binance-mainnet", assets: ["BTC", "USDT"], interval: "1h" }, [mainnetBar]);

      const keys = await store.list("bars/");
      expect(keys.length).toBe(2);
      expect(keys.some((k) => k.includes("binance-testnet"))).toBe(true);
      expect(keys.some((k) => k.includes("binance-mainnet"))).toBe(true);
      expect(new Set(keys).size).toBe(2);
    } finally {
      db.close();
    }
  });

  test("readOnly: true refuses PUT and DELETE with 403 while allowing GET and list", async () => {
    const db = freshDb();
    try {
      const rw = makeStoreClient(db, "paper-net");
      expect(await rw.put("bars/k1", "hello", "0")).toBe(true);

      const getRes = await storeRoute(db, "paper-net", new Request("http://host/store?key=bars%2Fk1"), { readOnly: true });
      expect(getRes.status).toBe(200);
      expect(await getRes.text()).toBe("hello");
      expect(getRes.headers.get("etag")).toBe("1");

      const listRes = await storeRoute(db, "paper-net", new Request("http://host/store/keys?prefix=bars/"), { readOnly: true });
      expect(listRes.status).toBe(200);
      expect(await listRes.json()).toEqual(["bars/k1"]);

      const putRes = await storeRoute(db, "paper-net", new Request("http://host/store?key=bars%2Fk2", { method: "PUT", body: "nope" }), { readOnly: true });
      expect(putRes.status).toBe(403);
      expect(await putRes.text()).toBe("store is read-only in a test");

      const delRes = await storeRoute(db, "paper-net", new Request("http://host/store?key=bars%2Fk1", { method: "DELETE" }), { readOnly: true });
      expect(delRes.status).toBe(403);
      expect(await delRes.text()).toBe("store is read-only in a test");

      // Original key still intact
      expect(await rw.get("bars/k1")).toBe("hello");
    } finally {
      db.close();
    }
  });
});
