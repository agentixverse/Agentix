// Build plan 1.4: any Money to USD as of a time, from your price source, refusing when it can't.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Money } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { revokeRelease } from "../../src/trading/revoking";
import { createValuation, NoValue, setPriceSource, valueInUsd } from "../../src/trading/valuation";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const NOW = 1_800_000_000_000;
const ETH = (amount: bigint | string) => Money.of(amount, "erc20:eth", 18);
const USDC = (amount: bigint | string) => Money.of(amount, "erc20:usdc", 6);
const opts = { at: NOW, maxAgeMs: 60_000, source: "s" };
// One number from a source is a quote whose two sides agree.
const at = (price: string, as_of = NOW) => ({ bid: price, ask: price, as_of });

describe("the sum", () => {
  test("whole units times the price, exactly, in USD", () => {
    const v = valueInUsd(ETH(5n * 10n ** 18n), at("3117.25", NOW - 1000), opts);
    expect(v.usd.toWire()).toEqual({ amount: String(15586_25n * 10n ** 6n), asset: "fiat:usd", decimals: 8 });
    expect([v.as_of, v.source]).toEqual([NOW - 1000, "s"]);
  });

  test("a USDC that slips changes the USD value: it is never assumed to be a dollar", () => {
    const thousand = USDC(1000_000000n);
    expect(valueInUsd(thousand, at("1"), opts).usd.amount).toBe(1000_00000000n);
    expect(valueInUsd(thousand, at("0.90"), opts).usd.amount).toBe(900_00000000n);
  });

  test("a fraction of the smallest unit rounds up, so a value never understates a limit", () => {
    expect(valueInUsd(ETH(1n), at("1"), opts).usd.amount).toBe(1n);
    expect(valueInUsd(ETH(-1n), at("1"), opts).usd.amount).toBe(-1n);
  });

  test("no price, an old price, one from the future, or a price that isn't one is refused", () => {
    const no = (price: Parameters<typeof valueInUsd>[1]) => () => valueInUsd(ETH(1n), price, opts);
    expect(no(null)).toThrow(NoValue);
    expect(no(at("3000", NOW - 60_001))).toThrow("old");
    expect(no(at("3000", NOW + 10_000))).toThrow(NoValue);
    expect(no(at("0"))).toThrow(NoValue);
    expect(no(at("-3"))).toThrow(NoValue);
    expect(no(at("1e3"))).toThrow(NoValue);
  });

  test("two sides value at the middle; one side, or a crossed book, is no value", () => {
    expect(valueInUsd(ETH(10n ** 18n), { bid: "3000", ask: "3002.5", as_of: NOW }, opts).usd.amount).toBe(3001_25000000n);
    const no = (bid: string | null, ask: string | null) => () => valueInUsd(ETH(1n), { bid, ask, as_of: NOW }, opts);
    expect(no(null, "3000")).toThrow("one side");
    expect(no("3000", null)).toThrow("one side");
    expect(no("3001", "3000")).toThrow("crossed");
  });

  test("a closed market values at its last price however old, and says so; an open one doesn't", () => {
    const old = { ...at("283.45", NOW - 86_400_000 * 2), closed: true };
    const v = valueInUsd(Money.of(10n ** 18n, "equity:goog", 18), old, opts);
    expect(v.usd.amount).toBe(283_45000000n);
    expect(v.closed).toBe(true);
    expect(valueInUsd(ETH(1n), at("1"), opts).closed).toBe(false);
    expect(() => valueInUsd(ETH(1n), { ...old, closed: false }, opts)).toThrow("old");
    expect(() => valueInUsd(ETH(1n), { ...at("1", NOW + 10_000), closed: true }, opts)).toThrow("after the time");
  });

  test("as of a time: the age is measured from the time asked about", () => {
    expect(valueInUsd(USDC(1_000000n), at("1", NOW - 500_000), { ...opts, at: NOW - 499_000 }).as_of).toBe(NOW - 500_000);
  });
});

describe("your price source", () => {
  const MANIFEST = (name: string, implementing: string[], simulated: boolean) =>
    JSON.stringify({ name, version: "1.0.0", author: "t", hosts: [], permissions: [], capabilities: { ...(simulated ? { simulated } : {}), ...(implementing.includes("quote") ? { market_data: { quotes: true } } : {}) } });
  function world() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const add = (name: string, implementing: string[], simulated = false) =>
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', ?, 'installed', 1)", [`h-${name}`, name, MANIFEST(name, implementing, simulated)]);
    add("oracle", ["quote"]);
    add("paper-dex", ["quote"], true);
    add("paper-network", ["trade"], true);
    add("venue", ["trade"]);
    const asked: { thread: string; uri: string }[] = [];
    const replies: Record<string, unknown> = {};
    const v = createValuation({
      db: () => db,
      sandboxes: {
        async ask(scope, tool, input) {
          asked.push({ thread: scope.thread, uri: `${tool} ${JSON.stringify(input)}` });
          const r = replies[scope.thread];
          if (r instanceof Error) throw r;
          return r;
        },
      },
      maxAgeMs: 60_000,
    });
    return { db, v, asked, replies, add };
  }

  test("none chosen in a live sector: refused, never guessed", async () => {
    const { v, asked } = world();
    await expect(v.value(ETH(1n), { mode: "live" })).rejects.toThrow("no price source");
    expect(asked).toEqual([]);
  });

  test("it reads the source you chose, never the thread that trades", async () => {
    const { db, v, asked, replies } = world();
    setPriceSource(db, "oracle");
    replies.oracle = at("3000", Date.now());
    const r = await v.value(ETH(2n * 10n ** 18n), { mode: "live" });
    expect(r.usd.amount).toBe(6000_00000000n);
    expect(r.source).toBe("oracle");
    expect(asked.map((a) => a.thread)).toEqual(["oracle"]);
    expect(asked[0]!.uri).toBe('quote {"assets":["erc20:eth","fiat:usd"]}');
  });

  test("a thread that doesn't serve prices can't be your source", () => {
    const { db } = world();
    expect(() => setPriceSource(db, "venue")).toThrow("doesn't serve quotes");
    expect(() => setPriceSource(db, "nobody")).toThrow("no installed thread");
  });

  test("a source that is down, or answers in the wrong shape, is refused", async () => {
    const { db, v, replies } = world();
    setPriceSource(db, "oracle");
    replies.oracle = new Error("down");
    await expect(v.value(ETH(1n), { mode: "live" })).rejects.toThrow(NoValue);
    replies.oracle = { price: 3 };
    await expect(v.value(ETH(1n), { mode: "live" })).rejects.toThrow(NoValue);
  });

  test("made-up money is priced by its own orb's thread, with another simulated one installed", async () => {
    const { db, v, asked, replies, add } = world();
    add("other-dex", ["quote"], true);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, (SELECT hash FROM thread_registry WHERE name = 'other-dex'), 'other-dex', 'network', 'attached', 1)");
    replies["other-dex"] = at("2", Date.now());
    expect((await v.value(USDC(1n), { mode: "paper", orbId: 1 })).source).toBe("other-dex");
    expect(asked.map((a) => a.thread)).toEqual(["other-dex"]);
    // With no orb to go by, two are still a guess.
    await expect(v.value(USDC(1n), { mode: "paper" })).rejects.toThrow("more than one");
  });

  test("two on one orb are a guess too, even with another to fall back on", async () => {
    const { db, v, add } = world();
    add("one-dex", ["quote"], true);
    add("two-dex", ["quote"], true);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    for (const [name, role] of [["one-dex", "network"], ["two-dex", "extension"]]) db.run("INSERT INTO threads (orb_id, release_hash, name, role, state, created_at) VALUES (1, (SELECT hash FROM thread_registry WHERE name = ?), ?, ?, 'attached', 1)", [name!, name!, role!]);
    await expect(v.value(USDC(1n), { mode: "paper", orbId: 1 })).rejects.toThrow("more than one paper venue serves quotes here");
  });

  test("a paper sector uses the paper venue's prices, whatever you chose for live", async () => {
    const { db, v, asked, replies } = world();
    setPriceSource(db, "oracle");
    replies["paper-dex"] = at("1", Date.now());
    expect((await v.value(USDC(1n), { mode: "paper" })).source).toBe("paper-dex");
    expect(asked.map((a) => a.thread)).toEqual(["paper-dex"]);
  });

  test("two paper venues serving prices: refused, not guessed between", async () => {
    const { v, add } = world();
    add("paper-other", ["quote"], true);
    await expect(v.value(USDC(1n), { mode: "paper" })).rejects.toThrow("more than one paper venue");
  });

  test("a source you revoke stops being your source, and USD reads refuse until you choose another", async () => {
    const { db, v } = world();
    setPriceSource(db, "oracle");
    revokeRelease(db, "h-oracle", {});
    await expect(v.value(USDC(1n), { mode: "live" })).rejects.toThrow("no price source is chosen");
  });

  test("a time is passed to the source", async () => {
    const { db, v, asked, replies } = world();
    setPriceSource(db, "oracle");
    replies.oracle = at("2");
    await v.value(USDC(1n), { mode: "live", at: NOW + 1000 });
    expect(asked[0]!.uri).toBe(`quote {"assets":["erc20:usdc","fiat:usd"],"at":${NOW + 1000}}`);
  });
});

describe("through the API, with the real paper venue", () => {
  const procs: ReturnType<typeof Bun.spawn>[] = [];
  afterEach(async () => {
    for (const p of procs.splice(0)) {
      p.kill("SIGTERM");
      await p.exited;
    }
  });

  test("a paper sector values paper ETH at paper-dex's price; a live one has no source until you choose", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-v-"));
    const threads = mkdtempSync(join(tmpdir(), "agentix-vt-"));
    cpSync(join(import.meta.dir, "../../../threads"), threads, { recursive: true });
    const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "../fixtures/host.ts")], {
      env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real" },
      stdout: "pipe",
      stderr: "ignore",
    });
    procs.push(proc);
    let port = 0;
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      for (const l of tail.split("\n")) if (l.includes('"listening"')) port = JSON.parse(l).port;
      if (port && tail.includes('"state":"open"')) break;
    }
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const money = { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 };
    const paper = (await call("POST", "/sectors", { command_id: "s-p-0001", name: "P", mode: "paper" })).body;
    await installEverythingOver(call, paper.id);
    const r = await call("POST", `/sectors/${paper.id}/value`, { money });
    expect(r.status).toBe(200);
    expect(r.body.source).toBe("paper-dex");
    expect(r.body.usd.asset).toBe("fiat:usd");
    const dollars = Number(BigInt(r.body.usd.amount) / 100000000n);
    expect(dollars).toBeGreaterThan(4000);
    expect(dollars).toBeLessThan(4400);
    const usdc = await call("POST", `/sectors/${paper.id}/value`, { money: { amount: "1000000", asset: "paper:usdc", decimals: 6 } });
    expect(usdc.body.usd.amount).toBe("100000000");

    const live = (await call("POST", "/sectors", { command_id: "s-l-0001", name: "L", mode: "live" })).body;
    await installEverythingOver(call, live.id);
    const none = await call("POST", `/sectors/${live.id}/value`, { money });
    expect(none.status).toBe(409);
    expect(none.body.error).toContain("no price source");
    expect((await call("PUT", "/price_source", { thread: "paper-net" })).status).toBe(409);
    expect((await call("PUT", "/price_source", { thread: "paper-dex" })).status).toBe(200);
    expect((await call("POST", `/sectors/${live.id}/value`, { money })).body.source).toBe("paper-dex");
  }, 30_000);
});
