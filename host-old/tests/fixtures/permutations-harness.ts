// Shared harness for the split permutations E2E suites (orb/sector/network/release, mission, kills/host).
import { afterAll } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installEverythingOver } from "./install";

const FIXTURE = join(import.meta.dir, "host.ts");
export const THREADS = join(import.meta.dir, "../../../threads");
export const PAGE = readFileSync(join(import.meta.dir, "../spec-as-built/permutations.mdx"), "utf8");
export const LIVE_PAGE = readFileSync(join(import.meta.dir, "../../../docs/reference/laws/permutations.mdx"), "utf8");

const hosts: ReturnType<typeof Bun.spawn>[] = [];
export async function drainHosts() {
  const going = hosts.splice(0);
  for (const h of going) h.kill("SIGTERM");
  await Promise.allSettled(going.map((h) => h.exited));
}
afterAll(drainHosts, 60_000);

export function table(name: string, src = PAGE) {
  const start = src.indexOf(`{/* table: ${name} */}`);
  if (start < 0) throw new Error(`no table ${name}`);
  const lines = src.slice(start).split("\n").slice(1).filter((l, i, all) => l.startsWith("|") && all.slice(0, i).every((x) => x.startsWith("|")));
  const cells = (l: string) => l.split("|").slice(1, -1).map((c) => c.trim().replaceAll("`", ""));
  const columns = cells(lines[0]!).slice(1);
  return lines.slice(2).map((l) => {
    const [label, ...rest] = cells(l);
    return { label: label!, cells: Object.fromEntries(columns.map((c, i) => [c, rest[i]!])) };
  });
}

// A host boots in a few seconds, but under load it can take longer than Bun's 5 s default: set up waits for it, so it gets 30 s.
export const SET_UP = 30_000;
export type Host = Awaited<ReturnType<typeof boot>>;
let n = 0;
export const fresh = () => `cmd-${Date.now()}-${n++}`;

export async function until(check: () => Promise<boolean>, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export async function boot(env: Record<string, string> = {}, dir = mkdtempSync(join(tmpdir(), "agentix-p-"))) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  hosts.push(proc);
  let stderr = "";
  (async () => {
    for await (const c of proc.stderr as ReadableStream<Uint8Array>) stderr = (stderr + new TextDecoder().decode(c)).slice(-800);
  })();
  let port = 0;
  let onListen!: () => void;
  let onOpen!: () => void;
  const listening = new Promise<void>((r) => (onListen = r));
  const opened = new Promise<void>((r) => (onOpen = r));
  (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          if (e.event === "listening") (port = e.port), onListen();
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await Promise.race([
    listening,
    proc.exited.then((code) => {
      throw new Error(`the host exited (${code}) before listening: ${stderr.trim()}`);
    }),
    Bun.sleep(15_000).then(() => {
      throw new Error(`the host didn't listen within 15 s: ${stderr.trim()}`);
    }),
  ]);
  const token = () => readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: auth ? { authorization: `Bearer ${token()}` } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call, opened, dir };
}

export const stop = async (h: Host) => {
  h.proc.kill("SIGTERM");
  await h.proc.exited;
};
export const sectorOn = async (h: Host, mode = "paper") => {
  const s = (await h.call("POST", "/sectors", { command_id: fresh(), name: "S", mode })).body;
  await installEverythingOver(h.call, s.id);
  return s;
};
export const orbBody = (sector_id: number, command_id = fresh(), extensions = ["paper-dex"]) => ({ command_id, sector_id, name: "Main", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }], extensions });

// startTrade's no-mission answer, checked: the approved deployment opened no exploration and nothing was blocked.
export async function noExploration(h: { call: (m: string, p: string, b?: unknown) => Promise<{ status: number; body: any }> }, sectorId: number, r: { status: number; body: any }) {
  const dep = Number(/no mission from deployment (\d+)/.exec(String(r.body?.error ?? ""))?.[1]);
  if (r.status !== 500 || !dep) return false;
  const journal = (await h.call("GET", `/sectors/${sectorId}/journal`)).body as any[];
  if ((await h.call("GET", `/deployments/${dep}`)).body?.state !== "deployed") return false;
  return !journal.some((e: any) => (e.type === "mission.started" && e.content?.deployment_id === dep) || e.type === "blocked" || (e.type === "refused" && e.content?.mission_id == null));
}
