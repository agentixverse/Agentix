// Real processes, real migrations, real signals. Nothing here mocks the thing it's testing.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const MAIN = join(import.meta.dir, "../../src/main.ts");
const running = new Set<ReturnType<typeof Bun.spawn>>();

afterEach(() => {
  for (const p of running) p.kill("SIGKILL");
  running.clear();
});

const tempDir = () => mkdtempSync(join(tmpdir(), "agentix-host-"));

function start(dir: string, env: Record<string, string> = {}, entry = FIXTURE) {
  const proc = Bun.spawn(["bun", "run", entry], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  running.add(proc);
  const events: Record<string, unknown>[] = [];
  const waiters: { want: (e: Record<string, unknown>) => boolean; done: () => void }[] = [];
  (async () => {
    let tail = "";
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(chunk);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const line of lines) {
        try {
          const e = JSON.parse(line);
          events.push(e);
          for (const w of waiters) if (w.want(e)) w.done();
        } catch {}
      }
    }
  })();
  const until = (want: (e: Record<string, unknown>) => boolean) =>
    new Promise<void>((done, fail) => {
      if (events.some(want)) return done();
      const timer = setTimeout(() => fail(new Error(`timed out; saw ${JSON.stringify(events)}`)), 8000);
      waiters.push({ want, done: () => (clearTimeout(timer), done()) });
    });
  return {
    proc,
    events,
    until,
    opened: () => until((e) => e.event === "host" && e.state === "open"),
    port: async () => {
      await until((e) => e.event === "listening");
      return events.find((e) => e.event === "listening")!.port as number;
    },
    killHard: async () => {
      proc.kill("SIGKILL");
      await proc.exited;
    },
    stderr: () => new Response(proc.stderr as ReadableStream).text(),
  };
}

function boots(dir: string) {
  const db = new Database(join(dir, "agentix.db"), { readonly: true });
  const rows = db.query("SELECT id, state, ended, opened_at FROM boots ORDER BY id").all() as {
    id: number;
    state: string;
    ended: string | null;
    opened_at: number | null;
  }[];
  db.close();
  return rows;
}
const ran = (dir: string) => {
  const p = join(dir, "ran.log");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n") : [];
};

describe("boot and shutdown", () => {
  test("starts, reports ready, and Ctrl-C exits 0 with a clean record", async () => {
    const dir = tempDir();
    const h = start(dir, {}, MAIN);
    await h.opened();
    const port = await h.port();
    const ready = await fetch(`http://127.0.0.1:${port}/ready`);
    expect(ready.status).toBe(200);
    expect(((await ready.json()) as { parts: { door: { status: string } } }).parts.door.status).toBe("ready");
    expect((await fetch(`http://127.0.0.1:${port}/ready`, { method: "POST" })).status).toBe(401);
    h.proc.kill("SIGINT");
    expect(await h.proc.exited).toBe(0);
    expect(boots(dir)).toMatchObject([{ state: "down", ended: "clean" }]);
    expect(existsSync(join(dir, "host.lock"))).toBe(false);
  });

  test("Ctrl-C delivered twice at once, as `bun run` does, is still a clean stop", async () => {
    const dir = tempDir();
    const h = start(dir, {}, MAIN);
    await h.opened();
    h.proc.kill("SIGINT");
    h.proc.kill("SIGINT");
    expect(await h.proc.exited).toBe(0);
    expect(boots(dir)).toMatchObject([{ state: "down", ended: "clean" }]);
    expect(existsSync(join(dir, "host.lock"))).toBe(false);
  });

  test("the next boot knows the last one ended cleanly", async () => {
    const dir = tempDir();
    const a = start(dir);
    await a.opened();
    a.proc.kill("SIGTERM");
    await a.proc.exited;
    const b = start(dir);
    await b.opened();
    expect(b.events.find((e) => e.event === "host" && e.state === "recovering")!.previous).toBe("clean");
  });

  test("the door stays shut through recovery", async () => {
    const dir = tempDir();
    const h = start(dir, { RECOVER_MS: "800" });
    const port = await h.port();
    const during = await fetch(`http://127.0.0.1:${port}/ready`);
    expect(during.status).toBe(503);
    expect(await during.json()).toMatchObject({ ready: false, state: "recovering", parts: { database: { status: "ready" } } });
    await h.opened();
    expect((await fetch(`http://127.0.0.1:${port}/ready`)).status).toBe(200);
  });

  test("Ctrl-C during recovery stops cleanly and the door never opens", async () => {
    const dir = tempDir();
    const h = start(dir, { RECOVER_MS: "500" });
    await h.port();
    h.proc.kill("SIGINT");
    expect(await h.proc.exited).toBe(0);
    expect(boots(dir)).toMatchObject([{ state: "down", ended: "clean", opened_at: null }]);
    expect(existsSync(join(dir, "host.lock"))).toBe(false);
  });
});

describe("kills", () => {
  test("kill -9 while open: the next boot records a crash, takes the lock and opens", async () => {
    const dir = tempDir();
    const a = start(dir);
    await a.opened();
    await a.killHard();
    expect(existsSync(join(dir, "host.lock"))).toBe(true);
    expect(boots(dir)).toMatchObject([{ state: "open", ended: null }]);

    const b = start(dir);
    await b.opened();
    expect(b.events.find((e) => e.event === "host" && e.state === "recovering")!.previous).toBe("crash");
    expect(boots(dir)).toMatchObject([{ state: "down", ended: "crash" }, { state: "open" }]);
  });

  test("kill -9 mid-recovery: same, and the door opens only on the second boot", async () => {
    const dir = tempDir();
    const a = start(dir, { RECOVER_MS: "5000" });
    await a.port();
    await a.killHard();
    expect(boots(dir)).toMatchObject([{ state: "recovering", opened_at: null }]);
    const b = start(dir);
    await b.opened();
    expect(boots(dir)).toMatchObject([{ state: "down", ended: "crash", opened_at: null }, { state: "open" }]);
  });

  test("kill -9 ten boots in a row loses nothing and leaves one open boot", async () => {
    const dir = tempDir();
    for (let i = 0; i < 10; i++) {
      const h = start(dir, i % 2 ? { RECOVER_MS: "2000" } : {});
      await (i % 2 ? h.port() : h.opened());
      await h.killHard();
    }
    const last = start(dir);
    await last.opened();
    const rows = boots(dir);
    expect(rows.length).toBe(11);
    expect(rows.slice(0, 10).every((r) => r.state === "down" && r.ended === "crash")).toBe(true);
    expect(rows[10]!.state).toBe("open");
  }, 60_000);
});

describe("the job queue", () => {
  test("no job runs before the door opens", async () => {
    const dir = tempDir();
    const h = start(dir, { ENQUEUE: "early", RECOVER_MS: "1000" });
    await h.until((e) => e.event === "enqueued");
    await Bun.sleep(500);
    expect(ran(dir)).toEqual([]);
    await h.until((e) => e.event === "job-started");
    expect(ran(dir)[0]).toBe("start early state=open");
  });

  test("a job on disk survives kill -9 and runs after restart", async () => {
    const dir = tempDir();
    const a = start(dir, { ENQUEUE: "kept", RECOVER_MS: "5000" });
    await a.until((e) => e.event === "enqueued");
    await a.killHard();
    expect(ran(dir)).toEqual([]);
    const b = start(dir);
    await b.until((e) => e.event === "job-started");
    await Bun.sleep(300);
    expect(ran(dir)).toEqual(["start kept state=open", "end kept"]);
  });

  test("a job running at kill -9 runs again: delivery is at least once", async () => {
    const dir = tempDir();
    const a = start(dir, { ENQUEUE: "twice", JOB_MS: "5000" });
    await a.until((e) => e.event === "job-started");
    await a.killHard();
    expect(ran(dir)).toEqual(["start twice state=open"]);
    const b = start(dir);
    await b.until((e) => e.event === "job-started");
    await Bun.sleep(300);
    expect(ran(dir)).toEqual(["start twice state=open", "start twice state=open", "end twice"]);
  }, 20_000);

  test("Ctrl-C lets a running job finish, and it doesn't run again", async () => {
    const dir = tempDir();
    const a = start(dir, { ENQUEUE: "once", JOB_MS: "600" });
    await a.until((e) => e.event === "job-started");
    a.proc.kill("SIGINT");
    expect(await a.proc.exited).toBe(0);
    expect(ran(dir)).toEqual(["start once state=open", "end once"]);
    const b = start(dir);
    await b.opened();
    await Bun.sleep(1500);
    expect(ran(dir)).toEqual(["start once state=open", "end once"]);
  }, 20_000);
});

describe("the API's routes", () => {
  test("while the door is shut, reads work and changes wait", async () => {
    const dir = tempDir();
    const h = start(dir, { RECOVER_MS: "3000" });
    const port = await h.port();
    const token = () => readFileSync(join(dir, "api.token"), "utf8");
    const ask = (method: string, path: string) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token()}` }, ...(method === "POST" ? { body: "{}" } : {}) });
    const changed = await ask("POST", "/sectors");
    expect(changed.status).toBe(503);
    expect(((await changed.json()) as { error: string }).error).toContain("the host is");
    expect((await ask("GET", "/sectors")).status).toBe(200);
    h.proc.kill("SIGINT");
    await h.proc.exited;
  }, 15_000);

  test("a path that doesn't exist, the wrong method, or a bad id: 401 without the token, then 404", async () => {
    const dir = tempDir();
    const h = start(dir);
    await h.opened();
    const port = await h.port();
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const ask = (method: string, path: string, given?: string) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: given ? { authorization: `Bearer ${given}` } : {} }).then((r) => r.status);
    expect(await ask("GET", "/nope")).toBe(401);
    expect(await ask("GET", "/sectors")).toBe(401);
    expect(await ask("GET", "/health")).toBe(200);
    expect(await ask("GET", "/ready")).toBe(200);
    expect(await ask("GET", "/nope", token)).toBe(404);
    expect(await ask("DELETE", "/sectors", token)).toBe(404);
    expect(await ask("GET", "/templates", token)).toBe(200); // the Studio's template list, a route since 9.2e (concepts/strategies.mdx)
    expect(await ask("GET", "/templates/x/nope", token)).toBe(404);
    expect(await ask("GET", "/sectors/0", token)).toBe(404);
    expect(await ask("GET", "/sectors/x", token)).toBe(404);
    expect(await ask("GET", "/sectors", token)).toBe(200);
    h.proc.kill("SIGINT");
    await h.proc.exited;
  });
});

describe("refusals", () => {
  test("a second host on the same folder is refused and the first keeps running", async () => {
    const dir = tempDir();
    const a = start(dir);
    await a.opened();
    const port = await a.port();
    const b = start(dir);
    expect(await b.proc.exited).toBe(1);
    expect(await b.stderr()).toContain("another host");
    expect((await fetch(`http://127.0.0.1:${port}/ready`)).status).toBe(200);
    expect(existsSync(join(dir, "host.lock"))).toBe(true);
    expect(boots(dir).length).toBe(1);
  });

  test("a busy port fails the boot, records why, and releases the lock", async () => {
    const dir = tempDir();
    const busy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const h = start(dir, { AGENTIX_PORT: String(busy.port) });
    expect(await h.proc.exited).toBe(1);
    busy.stop(true);
    expect(boots(dir)).toMatchObject([{ state: "down", ended: "failed", opened_at: null }]);
    expect(existsSync(join(dir, "host.lock"))).toBe(false);
  });

  test("a database from newer code stops the boot before anything opens", async () => {
    const dir = tempDir();
    const a = start(dir);
    await a.opened();
    a.proc.kill("SIGTERM");
    await a.proc.exited;
    const db = new Database(join(dir, "agentix.db"));
    db.run("INSERT INTO schema_migrations (id, hash, applied_at) VALUES ('9999-future', 'x', 1)");
    db.close();
    const b = start(dir);
    expect(await b.proc.exited).toBe(1);
    expect(await b.stderr()).toContain("doesn't know");
    expect(boots(dir).length).toBe(1);
  });

  test("bad config stops before creating anything", async () => {
    const dir = join(tempDir(), "never");
    const h = start(dir, { AGENTIX_PORT: "not-a-port" }, MAIN);
    expect(await h.proc.exited).not.toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  test("a stale lock from a dead process doesn't block the boot", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "host.lock"), "999999");
    const h = start(dir);
    await h.opened();
  });
});

test("importing the host starts nothing", async () => {
  const dir = tempDir();
  const proc = Bun.spawn(
    ["bun", "-e", `await import(${JSON.stringify(join(import.meta.dir, "../../src/composition/host.ts"))})`],
    { env: { ...process.env, AGENTIX_DATA_DIR: dir }, stdout: "pipe", stderr: "pipe" }
  );
  running.add(proc);
  expect(await proc.exited).toBe(0); // no timers, sockets or queues keeping it alive
  expect(await new Response(proc.stdout as ReadableStream).text()).toBe("");
  expect(existsSync(join(dir, "agentix.db"))).toBe(false);
});
