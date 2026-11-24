// 9.6b live run: the officer reviews a real difference on Binance Spot testnet, and you approve or reject.
// Not part of `bun test`, which stays offline.
//   bun host-old/tests/live/officer-96b.ts [keys.json] [--decision=approve|reject]
// keys.json is { api_key, api_secret }, or BINANCE_TESTNET_API_KEY / BINANCE_TESTNET_API_SECRET.
// Requires AGENTIX_MODEL (plus its provider key) in the env.
import { createHmac } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const usage = `usage: bun host-old/tests/live/officer-96b.ts [keys.json] [--decision=approve|reject]
  keys.json: a file with { api_key, api_secret }, or set BINANCE_TESTNET_API_KEY / BINANCE_TESTNET_API_SECRET.
  required env: AGENTIX_MODEL (and its provider key, e.g. OPENAI_API_KEY / ANTHROPIC_API_KEY).
  --decision=approve (default) posts the officer's proposed adjustment; --decision=reject rejects it.
  With no proposed adjustment (e.g. no statement lines to cite), it calls accept_balances instead.`;
const say = (...a: unknown[]) => console.log(...a);

const args = process.argv.slice(2);
const keysPath = args.find((a) => !a.startsWith("--"));
const decision = args.find((a) => a.startsWith("--decision="))?.split("=")[1] ?? "approve";
if (decision !== "approve" && decision !== "reject") {
  say(usage);
  process.exit(1);
}
let keys: { api_key: string; api_secret: string } | null = null;
if (keysPath) {
  try {
    keys = JSON.parse(readFileSync(keysPath, "utf8"));
  } catch {
    say(usage);
    process.exit(1);
  }
} else if (process.env.BINANCE_TESTNET_API_KEY && process.env.BINANCE_TESTNET_API_SECRET) {
  keys = { api_key: process.env.BINANCE_TESTNET_API_KEY, api_secret: process.env.BINANCE_TESTNET_API_SECRET };
}
if (!keys?.api_key || !keys?.api_secret || !process.env.AGENTIX_MODEL) {
  say(usage);
  console.error(keys?.api_key ? "" : "\nmissing Binance testnet keys (arg file or BINANCE_TESTNET_API_KEY/SECRET)");
  if (keys?.api_key && !process.env.AGENTIX_MODEL) console.error("missing AGENTIX_MODEL");
  process.exit(1);
}

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const dir = mkdtempSync(join(tmpdir(), "agx-officer96b-"));
const threads = mkdtempSync(join(tmpdir(), "agx-officer96b-th-"));
for (const t of ["binance-testnet", "paper-dex", "paper-net"]) cpSync(join(import.meta.dir, "../../../threads", t), join(threads, t), { recursive: true });
const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "30000", REFLEX_MS: "1000" }, stdout: "pipe", stderr: "inherit" });
let port = 0;
let opened!: () => void;
const open = new Promise<void>((r) => (opened = r));
void (async () => {
  let tail = "";
  for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
    tail += new TextDecoder().decode(c);
    const lines = tail.split("\n");
    tail = lines.pop()!;
    for (const l of lines) {
      try {
        const e = JSON.parse(l);
        if (e.event === "listening") port = e.port;
        if (e.event === "host" && e.state === "open") opened();
        if (e.level === "error" || e.level === "warn" || String(e.event ?? "").includes("compliance") || String(e.event ?? "").includes("issue")) say("  [host]", l);
      } catch {}
    }
  }
})();

const signedOrder = async (side: "BUY" | "SELL") => {
  const q = `symbol=ETHUSDT&side=${side}&type=MARKET&quantity=0.01&timestamp=${Date.now()}&recvWindow=5000`;
  const res = await fetch(`https://testnet.binance.vision/api/v3/order?${q}&signature=${createHmac("sha256", keys.api_secret).update(q).digest("hex")}`, { method: "POST", headers: { "X-MBX-APIKEY": keys.api_key } });
  return res.status;
};

try {
  await open;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const until = async (what: string, check: () => Promise<boolean>, ms = 60_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await Bun.sleep(500);
    }
    say(`  TIMED OUT: ${what}`);
    return false;
  };
  let n = 0;
  const cmd = () => `officer96b-${Date.now()}-${n++}`;

  const sector = (await call("POST", "/sectors", { command_id: cmd(), name: "9.6b", mode: "paper" })).body;
  const orb = (await call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Binance", network: "binance-testnet" })).body;
  say("orb", orb.id, orb.state ?? orb.error);
  for (const [name, value] of Object.entries(keys)) say("store", name, (await call("PUT", `/orbs/${orb.id}/secrets/${name}`, { thread: "binance-testnet", value })).status);
  const conn = await call("POST", `/orbs/${orb.id}/connect`, {});
  say("connect:", conn.status, JSON.stringify(conn.body));
  await until("connected", async () => (await call("GET", `/orbs/${orb.id}`)).body.state === "connected", 90_000);
  const journal = async () => (await call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  await until("a first statement", async () => (await journal()).some((e) => e.type === "reconcile.baseline"));
  const base = (await journal()).find((e) => e.type === "reconcile.baseline");
  const baselineBalances: { asset: string; amount: string }[] = base?.content.balances ?? [];
  say("baseline balances:", JSON.stringify(baselineBalances));

  // The hand work-up, written before the officer sees anything: a 0.01 ETH market buy outside
  // Agentix moves 0.01 ETH in, which the books never saw, so suspense should hold the fee-inclusive
  // difference and the officer should cite the statement line(s) for that account change.
  say("hand work-up: a 0.01 ETH buy outside Agentix should leave ~0.01 ETH (minus fee) in suspense;");
  say("  the officer should cite the statement line for that account change and propose clearing it.");
  say("an order outside Agentix:", await signedOrder("BUY"));
  await until("the difference found", async () => (await journal()).some((e) => e.type === "reconcile.unexplained"), 30_000);
  say("found (reconcile.unexplained):", JSON.stringify((await journal()).filter((e) => e.type === "reconcile.unexplained").map((e) => ({ asset: e.content.asset, expected: e.content.expected, reported: e.content.reported }))));
  const openIssues = async () => (await call("GET", `/sectors/${sector.id}/issues?state=open`)).body as any[];
  await until("an unexplained_money issue", async () => (await openIssues()).some((i) => i.kind === "unexplained_money"), 30_000);
  const issue = (await openIssues()).find((i) => i.kind === "unexplained_money");
  say("issue", issue.id, issue.kind, "|", issue.summary?.slice(0, 120));

  // Wait for the officer's finding (issue.said) or failure in the sector journal, then for its proposal, if any.
  const issueView = async () => (await call("GET", `/issues/${issue.id}`)).body;
  await until("the officer to answer (issue.said)", async () => (await journal()).some((e: any) => e.cause === `issue:${issue.id}` && (e.type === "issue.said" || e.type === "issue.failed")), 90_000);
  const issueJournal = (await journal()).filter((e: any) => e.cause === `issue:${issue.id}`);
  const saidMsg = issueJournal.filter((e: any) => e.type === "issue.said").at(-1);
  say("officer finding (issue.said):", saidMsg?.content?.text ?? JSON.stringify(issueJournal).slice(0, 1200));
  await until("an adjustment proposal", async () => (((await issueView()).adjustments ?? []).length >= 1), 60_000);
  const adjustment = ((await issueView()).adjustments ?? []).at(-1);
  say("hand work-up beside officer proposal:");
  say("  hand: 0.01 ETH buy outside Agentix; expect suspense ~0.01 ETH minus fee, cited to the statement line.");
  say("  officer:", JSON.stringify(adjustment ?? null).slice(0, 600));

  if (adjustment?.id) {
    if (decision === "approve") say(`approve adjustment ${adjustment.id}:`, JSON.stringify(await call("POST", `/adjustments/${adjustment.id}/approve`, {})));
    else say(`reject adjustment ${adjustment.id}:`, JSON.stringify(await call("POST", `/adjustments/${adjustment.id}/reject`, { note: "9.6b live run" })));
  } else if (decision === "approve") {
    // No proposal: binance-testnet's statementFrom emits no `lines`, so the officer has nothing to cite
    // (tools/statement.mdx rule 2). Accepting the venue's balances is the user's own settle, and only
    // on approve; it is not `adjustment.posted`, so build-plan 9.6b's Done-when needs `lines` or a waiver.
    say("no proposal to decide; accept_balances (approve):", JSON.stringify(await call("POST", `/orbs/${orb.id}/accept_balances`, {})));
  } else {
    say("no proposal to decide; --decision=reject leaves the difference in suspense and the issue open");
  }
  await Bun.sleep(3000);
  say("issues after decision:", JSON.stringify((await call("GET", `/sectors/${sector.id}/issues?state=open`)).body.map((i: any) => i.kind)));
  say("kills after decision:", JSON.stringify((await call("GET", `/sectors/${sector.id}/kills`)).body.map((k: any) => k.reason)));
} finally {
  // Clean up the offset order so the account doesn't drift between runs.
  try {
    say("cleanup offset order:", await signedOrder("SELL"));
  } catch {}
  proc.kill("SIGTERM");
  await proc.exited;
  say("host shut down");
}
