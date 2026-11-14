// Spike 6.6d-1: what keeps a sandbox (workerd) from exiting on SIGTERM, and whether closing the host's link first
// lets it go at once. The production config generator (host-old/src/sandbox/config.ts) writes the config, as the
// host does. The thread is worker.js, a stand-in with the same kit object and link. Each round starts a fresh
// workerd, makes the state named by the link, sends SIGTERM and times the exit; past 2 s the host would SIGKILL.
// However a round ends, its workerd and its link are cleaned up, and the host listener and folder go at the end.
//
//   bun run spike1.ts > spike1.jsonl
import { workerdConfig } from "../../../host-old/src/sandbox/config.ts";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// workerd: the binary the host runs (host-old/src/sandbox/sandboxes.ts, workerdBinary).
const WORKERD = join(import.meta.dir, "../../../host-old/node_modules/workerd/bin/workerd");
// The sockets sit in the OS temp folder (about 60 characters), short enough for macOS's 104-character limit.
const dir = mkdtempSync(join(tmpdir(), "s6d-"));
const SOCKET = join(dir, "w.sock");
const HOST_SOCKET = join(dir, "h.sock");
mkdirSync(join(dir, "logic"));
copyFileSync(join(import.meta.dir, "worker.js"), join(dir, "logic/worker.js"));
writeFileSync(join(dir, "scope.json"), "{}");
const config = workerdConfig({ modules: ["worker.js"], socket: SOCKET, hostSocket: HOST_SOCKET, bindings: [] })
  .replace('bindings = [\n    (name = "KIT"', 'bindings = [\n    (name = "HOST", service = "host"),\n    (name = "KIT"');
writeFileSync(join(dir, "config.capnp"), config);

const wait = (ms: number) => Bun.sleep(ms);
const LINK_TIMEOUT_MS = 5_000;
const HOST_STOP_WAIT_MS = 2_000; // sandboxes.ts STOP_WAIT_MS: the wait before the host sends SIGKILL

type Proc = ReturnType<typeof Bun.spawn>;
const running = (proc: Proc) => proc.exitCode === null && proc.signalCode === null;

async function start() {
  rmSync(SOCKET, { force: true }); // workerd leaves its socket file behind; the host removes it on stop
  const proc = Bun.spawn([WORKERD, "serve", join(dir, "config.capnp")], { stdout: "ignore", stderr: "pipe", env: {}, cwd: dir });
  for (let i = 0; i < 400; i++) {
    try {
      const res = await fetch("http://thread/kit/hello", { unix: SOCKET, headers: { connection: "close" } });
      if (res.ok) return proc;
    } catch {}
    await wait(25);
  }
  proc.kill("SIGKILL");
  await proc.exited;
  throw new Error("workerd never answered");
}

type Link = "none" | "open" | "closed" | "closed-now" | "pooled" | "host-pooled";

async function openLink() {
  const ws = new WebSocket(`ws+unix://${SOCKET}:/kit`);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("link failed"));
  });
  return ws;
}

// Makes the state the link names. Returns the link to close at the end of the round, if one is still open.
async function holdLink(link: Link): Promise<WebSocket | null> {
  if (link === "open") return openLink();
  if (link === "closed") {
    const ws = await openLink();
    const closed = new Promise<void>((resolve) => (ws.onclose = () => resolve()));
    ws.close();
    await closed; // the close handshake is complete before SIGTERM
    await wait(100);
    return null;
  }
  if (link === "closed-now") {
    // What the host does: close() sends the close and returns, and SIGTERM follows at once.
    const ws = await openLink();
    ws.close();
    return null;
  }
  if (link === "pooled") await fetch("http://thread/kit/hello", { unix: SOCKET }); // a keep-alive HTTP connection, idle
  if (link === "host-pooled") {
    const r = await fetch("http://thread/to-host", { unix: SOCKET }); // workerd keeps an idle connection to the host
    if (!r.ok) throw new Error(`to-host ${r.status}`);
  }
  return null;
}

async function round(link: Link) {
  const proc = await start();
  let ws: WebSocket | null = null;
  try {
    ws = await holdLink(link);
    if (link !== "closed-now") await wait(200);
    const t0 = performance.now();
    proc.kill("SIGTERM");
    const outcome = await Promise.race([proc.exited.then(() => "exited" as const), wait(LINK_TIMEOUT_MS).then(() => "still running" as const)]);
    const ms = Math.round(performance.now() - t0);
    return { link, outcome, ms, beforeHostKill: ms < HOST_STOP_WAIT_MS, exitCode: proc.exitCode, signal: proc.signalCode };
  } finally {
    // However the round ends, its workerd and its link don't outlive it.
    if (running(proc)) proc.kill("SIGKILL");
    await proc.exited;
    ws?.close();
  }
}

const ROUNDS = Number(process.env.ROUNDS ?? 5);
const LINKS: Link[] = ["none", "open", "closed", "closed-now", "pooled", "host-pooled"];
// The host's own listener on its socket, which cleanup() stops. Kept up for every round.
const host = Bun.serve({ unix: HOST_SOCKET, fetch: () => new Response("host ok") });
try {
  for (const link of LINKS) {
    for (let i = 0; i < ROUNDS; i++) console.log(JSON.stringify(await round(link)));
  }
} finally {
  host.stop(true);
  rmSync(dir, { recursive: true, force: true });
}
