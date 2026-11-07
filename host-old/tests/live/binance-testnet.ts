// A real run on Binance's Spot testnet, by hand: not part of `bun test`, which stays offline.
//   bun host-old/tests/live/binance-testnet.ts <file with { api_key, api_secret }>
// The real host, the real thread, fake money: store a key, open, close, and what a venue does that
// we didn't ask for. It prints what it measures, and no secret.
import { createHmac } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const keys = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const dir = mkdtempSync(join(tmpdir(), "agx-live-"));
const threads = mkdtempSync(join(tmpdir(), "agx-live-th-"));
for (const t of ["binance-testnet", "paper-dex", "paper-net"]) cpSync(join(import.meta.dir, "../../../threads", t), join(threads, t), { recursive: true });
const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "15000", REFLEX_MS: "1000" }, stdout: "pipe", stderr: "ignore" });
let port = 0;
const events: Record<string, unknown>[] = [];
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
        events.push(e);
        if (e.event === "listening") port = e.port;
        if (e.event === "host" && e.state === "open") opened();
      } catch {}
    }
  }
})();
await open;
const token = readFileSync(join(dir, "api.token"), "utf8");
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const until = async (what: string, check: () => Promise<boolean>, ms = 40_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await Bun.sleep(250);
  }
  console.log(`  TIMED OUT: ${what}`);
  return false;
};
const say = (...a: unknown[]) => console.log(...a);
let n = 0;
const cmd = () => `live-${Date.now()}-${n++}`;
const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 }; // 0.05 ETH
try {
  const sector = (await call("POST", "/sectors", { command_id: cmd(), name: "Live", mode: "paper" })).body;
  const orb = (await call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Binance", network: "binance-testnet" })).body;
  say("orb", orb.id, orb.state ?? orb.error);
  for (const [name, value] of Object.entries(keys)) say("store", name, (await call("PUT", `/orbs/${orb.id}/secrets/${name}`, { thread: "binance-testnet", value })).status);
  await call("POST", `/orbs/${orb.id}/connect`, {});
  await until("connected", async () => (await call("GET", `/orbs/${orb.id}`)).body.state === "connected");
  const journal = async () => (await call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  await until("a first statement", async () => (await journal()).some((e) => e.type === "reconcile.baseline"));
  const base = (await journal()).find((e) => e.type === "reconcile.baseline");
  say("opening balances:", base?.content.balances.length, "coins");

  const t0 = Date.now();
  const m = await call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY });
  say("open:", m.status, m.body?.state, m.body?.error ?? "", `${Date.now() - t0} ms`);
  const fills = async () => (await journal()).filter((e) => e.type === "fill");
  await until("the fill", async () => (await fills()).length >= 1);
  const f = (await fills())[0];
  say("fill:", JSON.stringify({ qty: f?.content.qty.amount, price: f?.content.price, fee: f?.content.fee ?? null, moved: f?.content.moved, simulated: f?.content.simulated }));
  await Bun.sleep(7000);
  let kills = (await call("GET", `/sectors/${sector.id}/kills`)).body;
  say("after the fill, kills:", JSON.stringify(kills));
  const c0 = Date.now();
  const closed = await call("POST", `/missions/${m.body.id}/close`, {});
  say("close:", closed.status, `${Date.now() - c0} ms`);
  await until("flat", async () => (await call("GET", `/missions/${m.body.id}`)).body.state === "closed");
  const mission = (await call("GET", `/missions/${m.body.id}`)).body;
  say("mission:", mission.state, "fills", (await fills()).length);
  await Bun.sleep(7000);
  kills = (await call("GET", `/sectors/${sector.id}/kills`)).body;
  say("after closing, kills:", JSON.stringify(kills));

  // A limit in USD, priced by this orb's own thread, with another simulated thread installed beside it.
  const limit = async (amount: string) => say("limit", amount, (await call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { amount, asset: "fiat:usd" } })).status);
  await limit("1000000000");
  const tooBig = await call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY });
  say("over a $10 limit:", tooBig.status, tooBig.body?.error?.slice(0, 90));
  await limit("100000000000");

  // A kill that must close a real position.
  const held = await call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY });
  say("open again:", held.status, held.body?.state);
  await until("its fill", async () => (await fills()).length >= 3);
  const k0 = Date.now();
  const killed = await call("POST", `/sectors/${sector.id}/kill`, { scope: { kind: "orb", id: orb.id }, level: "flatten", why: "live test" });
  say("flatten:", killed.status);
  await until("closed by the kill", async () => (await call("GET", `/missions/${held.body.id}`)).body.state === "closed");
  say("closed by the kill:", (await call("GET", `/missions/${held.body.id}`)).body.state, `${Date.now() - k0} ms`, "fills", (await fills()).length);
  const pressed = (await call("GET", `/sectors/${sector.id}/kills`)).body.find((k: any) => k.reason === "pressed");
  say("lifted:", (await call("POST", `/sectors/${sector.id}/lift`, { id: pressed?.id })).status);
  await Bun.sleep(7000);
  say("after the kill, kills:", JSON.stringify((await call("GET", `/sectors/${sector.id}/kills`)).body.map((k: any) => k.reason)));

  // What a venue does that we didn't ask for: an order placed with this key, outside Agentix.
  const q = `symbol=ETHUSDT&side=BUY&type=MARKET&quantity=0.01&timestamp=${Date.now()}&recvWindow=5000`;
  const out = await fetch(`https://testnet.binance.vision/api/v3/order?${q}&signature=${createHmac("sha256", keys.api_secret).update(q).digest("hex")}`, { method: "POST", headers: { "X-MBX-APIKEY": keys.api_key } });
  say("an order outside Agentix:", out.status);
  const seen = await until("the difference found", async () => (await journal()).some((e) => e.type === "reconcile.unexplained"), 30_000);
  if (seen) say("found:", JSON.stringify((await journal()).filter((e) => e.type === "reconcile.unexplained").map((e) => ({ asset: e.content.asset, expected: e.content.expected, reported: e.content.reported }))));
  kills = (await call("GET", `/sectors/${sector.id}/kills`)).body;
  say("kills:", JSON.stringify(kills.map((k: any) => k.reason)));
  say("issues:", JSON.stringify((await call("GET", `/sectors/${sector.id}/issues?state=open`)).body.map((i: any) => i.kind)));
  // Put it back, so the account doesn't drift between runs.
  const q2 = `symbol=ETHUSDT&side=SELL&type=MARKET&quantity=0.01&timestamp=${Date.now()}&recvWindow=5000`;
  await fetch(`https://testnet.binance.vision/api/v3/order?${q2}&signature=${createHmac("sha256", keys.api_secret).update(q2).digest("hex")}`, { method: "POST", headers: { "X-MBX-APIKEY": keys.api_key } });
  const info = JSON.stringify(await (await fetch("https://testnet.binance.vision/api/v3/exchangeInfo")).json()).length;
  say("the venue's whole exchangeInfo:", Math.round(info / 1024), "KB");
  const weight = (await fetch("https://testnet.binance.vision/api/v3/time")).headers.get("x-mbx-used-weight-1m");
  say("request weight used this minute:", weight, "of 6000");
  const bus = (await call("GET", "/bus")).body.subjects;
  say("bus:", JSON.stringify(Object.fromEntries(Object.entries(bus).filter(([k]) => /statement|orders|mcp/.test(k)).map(([k, v]: any) => [k.slice(0, 30), v.count]))));
  const problems = events.filter((e) => /fail|error|stderr/i.test(String(e.event)));
  say("host problems:", problems.length, JSON.stringify(problems.slice(0, 3)).replaceAll(keys.api_key, "[key]").replaceAll(keys.api_secret, "[secret]").slice(0, 500));
} finally {
  proc.kill("SIGTERM");
  await proc.exited;
}
