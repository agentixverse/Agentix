// Build plan 7.1 part 2: start one trade without POST /missions (which is gone).
//
// The way a one-trade deployment works: name a template, then a one-trade deployment with
// explore: "once" on the orb, then approve it with the values the file opened. The
// host's schedule starts it once; that mission's order does exactly the ticket's buy,
// and the deployment winds down when the mission stops. The helper returns the old
// route's answer — { status, body: the mission view } — once that mission exists.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { saveTemplate } from "./template";

type Money = { amount: string; asset: string; decimals: number };
export type Host = { call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }> };

// How long a deployment may take to open its mission: under bun's 30 s test timeout, which kills the host.
const START_MS = 15_000;
/** How long a started mission's entry may go unanswered before the mission is handed back exploring. */
const ANSWER_MS = 12_000;
let n = 0;
const cmd = () => `p2-${Date.now().toString(36)}-${(n++).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const REPO = join(import.meta.dir, "../../..");
const oneTrade = (): any => JSON.parse(readFileSync(join(REPO, "templates/one-trade.json"), "utf8"));
// One /threads cache per host process, and one saved template version per (host, file) so replaying
// startTrade with the same command_id sends the same version_id (permutations-mission runtime rule 8).
const threadsCache = new WeakMap<Host, Promise<any[]>>();
const savedTemplateCache = new WeakMap<Host, Map<string, { status: number; body: any }>>();
async function releasesFor(host: Host): Promise<any[]> {
  let cached = threadsCache.get(host);
  if (!cached) {
    cached = host.call("GET", "/threads").then((r) => (Array.isArray(r.body) ? r.body : [])).catch(() => []);
    threadsCache.set(host, cached);
  }
  return cached;
}
// The orb's attached thread's release, by its hash when the orb names one; a thread installed after
// the first lookup is missed by the cache, so a miss refetches once.
const attached = (orb: any): any[] => (orb?.threads ?? []).filter((t: any) => t.state !== "detached");
async function releaseOf(host: Host, orb: any, name: string): Promise<any> {
  const hash = attached(orb).find((t: any) => t.name === name)?.release_hash;
  const find = (rs: any[]) => rs.find((r: any) => (hash ? r.hash === hash : r.name === name));
  const hit = find(await releasesFor(host));
  if (hit) return hit;
  threadsCache.delete(host);
  return find(await releasesFor(host));
}
async function tradeThreadOf(host: Host, orb: any): Promise<string> {
  const names: string[] = attached(orb).map((t: any) => t.name);
  for (const name of names) if ((await releaseOf(host, orb, name))?.capabilities?.trade) return name;
  throw new Error(`orb ${orb?.id} has no attached thread that declares trade (threads: ${names.join(", ") || "none"})`);
}
export async function startTrade(host: Host, orb: any, order: { spot: { assets: readonly string[]; side: string; qty?: Money; quote_qty?: Money; type?: string; price?: string; trigger_price?: string; time_in_force?: string; post_only?: boolean; stop_loss?: { trigger_price: string; price?: string }; take_profit?: { trigger_price: string; price?: string } } }, commandId?: string, tradeThread?: string, opts: { sent?: boolean } = {}): Promise<{ status: number; body: any }> {
  const file = oneTrade();
  // The venue's pair comes from the order, and the venue is the orb's attached thread —
  // the one-trade file's paper-dex isn't. An explicit tradeThread wins; otherwise it is the attached
  // thread whose manifest declares `trade` (a network thread need not: fault-net with fault-dex).
  (file.connections.venue.assets as string[]) = [...order.spot.assets];
  const thread = tradeThread ?? (await tradeThreadOf(host, orb));
  file.connections.venue.trade = thread;
  // A buy names its size in the base coin (qty) or a spend in the quote coin (quote_qty, 9.4c), never both.
  const sized = order.spot.quote_qty ?? order.spot.qty;
  if (!sized) throw new Error("the order names neither qty nor quote_qty");
  const units = Number(BigInt(sized.amount)) / 10 ** sized.decimals;
  if (!units || !(units > 0)) throw new Error(`order ${order.spot.quote_qty ? "quote_qty" : "qty"} ${sized.amount} is not a positive number of units`);
  // The open values are not a named quantity: name the literals in the order fields instead. (Naming them
  // qty/trigger would not deploy: those names are reserved at the route, and an open value must be given.)
  delete file.connections.qty;
  delete file.connections.trigger;
  // The tree's two orders: buy gets the order's side, type and price; the stop stays at a fixed trigger.
  // A deployed opening must hold a stop (the route refuses one without). A spend buys an amount of the base no
  // one knows until it fills, so its stop is a token size; at a 0.5 trigger it never fires either way.
  const [buy, stop] = file.tree.children;
  if (buy && stop) {
    const size = order.spot.quote_qty ? { quote_qty: { cel: String(units) } } : { qty: { cel: String(units) } };
    // Every field the order names goes on the buy as written (composer/blocks/order.2): how it is placed is the asker's.
    const { trigger_price, time_in_force, post_only, stop_loss, take_profit } = order.spot;
    buy.fields = {
      side: order.spot.side,
      type: order.spot.type ?? "market",
      ...size,
      ...(order.spot.price !== undefined ? { price: { cel: order.spot.price } } : {}),
      ...(trigger_price !== undefined ? { trigger_price: { cel: trigger_price } } : {}),
      ...(time_in_force !== undefined ? { time_in_force } : {}),
      ...(post_only !== undefined ? { post_only } : {}),
      ...(stop_loss !== undefined ? { stop_loss } : {}),
      ...(take_profit !== undefined ? { take_profit } : {}),
    };
    if (stop.fields?.qty?.cel === "qty") stop.fields.qty.cel = order.spot.quote_qty ? "0.0001" : String(units);
    if (stop.fields?.trigger_price?.cel === "trigger") stop.fields.trigger_price.cel = "0.5"; // on a 0.5 tick and a 0.01 one, under every fixture price
  }
  // The deployment interval must be one the venue serves: prefer 1s, fall back to the first it offers.
  let interval = "1s";
  const release = await releaseOf(host, orb, thread);
  const intervals = release?.capabilities?.market_data?.intervals as string[] | undefined;
  if (intervals?.includes("1s")) interval = "1s";
  else if (intervals?.length) interval = intervals[0]!;
  // The file is its own template version (10.1e: a template is its file); cache successful saves per (host, file)
  // so a replayed command_id sends the same version_id, while a refused save answers as it is without caching.
  const fileText = JSON.stringify(file);
  let mine = savedTemplateCache.get(host);
  if (!mine) savedTemplateCache.set(host, (mine = new Map()));
  let saved = mine.get(fileText);
  if (!saved) {
    saved = await saveTemplate(host, fileText, { name: "one-trade" });
    if (saved.status < 300 && typeof saved.body?.version_id === "number") mine.set(fileText, saved);
  }
  if (saved.status >= 300 || typeof saved.body?.version_id !== "number") return { status: saved.status, body: saved.body };
  const d = await host.call("POST", "/deployments", {
    command_id: commandId ?? cmd(),
    version_id: saved.body.version_id,
    orb_id: orb.id,
    trade: order,
    interval,
    file: JSON.stringify(file),
    explore: "once",
  });
  const dep = d.body;
  if (d.status >= 300 || !dep?.id) return { status: d.status, body: dep };
  // A replayed command_id returns the deployment already made (200), already approved: don't approve again.
  if (d.status === 200 || dep.state === "deployed") {
    const until2 = Date.now() + START_MS;
    while (Date.now() < until2) {
      const journal = (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
      const started = journal?.find((e) => e?.type === "mission.started" && e?.content?.deployment_id === dep.id);
      if (started?.mission_id) return { status: 200, body: (await host.call("GET", `/missions/${started.mission_id}`)).body };
      await Bun.sleep(25);
    }
    return { status: 500, body: { error: `no mission from deployment ${dep.id} within ${START_MS / 1000}s (dep state: ${dep.state})`, deployment: dep.id, deployment_state: dep.state } };
  }
  const approved = await host.call("POST", `/deployments/${dep.id}/approve`, { values_hash: dep.values_hash });
  if (approved.status >= 300) return { status: approved.status, body: approved.body };

  // The schedule starts the one exploration within a tick; its mission carries the deployment_id.
  // The old route answered with the mission live, so wait (briefly) for that, and return the refusal
  // view if the door refused instead. A capped exploration never starts and leaves no record
  // (schedule.ts), so the start wait stays inside a test's 30 s: a timeout kills the host. It is
  // still generous, since the schedule awaits the composer's start before it opens an exploration.
  const startBy = Date.now() + START_MS;
  const until = Date.now() + 30_000;
  let missionId: number | null = null;
  while (Date.now() < startBy) {
    const journal = (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
    const started = journal?.find((e) => e?.type === "mission.started" && e?.content?.deployment_id === dep.id);
    if (started) { missionId = (started as any).mission_id as number; break; }
    await Bun.sleep(25);
  }
  if (missionId === null) {
    const state = (await host.call("GET", `/deployments/${dep.id}`)).body?.state;
    return { status: 500, body: { error: `no mission from deployment ${dep.id} within ${START_MS / 1000}s (dep state: ${state})`, deployment: dep.id, deployment_state: state } };
  }
  const ended = new Set(["live", "closed", "failed"]);
  const answerBy = Date.now() + ANSWER_MS;
  let view: any = null;
  while (Date.now() < until) {
    view = (await host.call("GET", `/missions/${missionId}`)).body;
    if (view && ended.has(view.state)) return { status: 201, body: view };
    // A door-refused or block.failed entry closes or rejects the mission once it asks: hand that back immediately.
    const journal = (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
    const refused = journal?.some((e) => (e?.type === "refused" || e?.type === "block.failed") && e?.mission_id === missionId);
    if (refused) {
      // The refusal is journaled before the mission settles: give it a moment to reach its end state.
      const settleBy = Math.min(until, Date.now() + 3_000);
      while (Date.now() < settleBy && !ended.has(view?.state)) { await Bun.sleep(25); view = (await host.call("GET", `/missions/${missionId}`)).body; }
      return { status: 201, body: view };
    }
    // A mission held in exploring is correct to hand back once its entry has an answer from the door: an
    // action past `sent` (unknown when the venue lost the reply, resting, done, failed). Never on a poll
    // count: under load the entry may not have been asked yet (composer/missions.1: exploring until the first fill).
    if (view?.state === "exploring" && (view.actions as any[] | undefined)?.some((a) => a.state !== "requested" && a.state !== "sent")) return { status: 201, body: view };
    // By the answer deadline, well inside a test's 30 s (testing rule 2): an entry still `sent` (its reply lost, its
    // call not yet timed out) is handed back only to a caller that asked for it; no entry at all is a failure, never a
    // normal start (threads/errors.mdx rule 3: a timed-out action becomes unknown, so the caller waits for that itself).
    if (view?.state === "exploring" && Date.now() > answerBy) {
      const entry = (view.actions as any[] | undefined)?.find((a) => a.kind === "trade");
      if (entry && opts.sent) return { status: 201, body: view };
      return { status: 500, body: { error: entry ? `mission ${missionId}'s entry is still ${entry.state} after ${ANSWER_MS / 1000}s` : `mission ${missionId} asked for no entry within ${ANSWER_MS / 1000}s` } };
    }
    await Bun.sleep(25);
  }
  return { status: 201, body: view };
}

/**
 * What a standing kill does to a trade asked for while it stands (laws/kill-switch.mdx: nothing new opens;
 * composer/missions.5: the host starts no exploration). `startTrade`'s answer must be that its deployment was made
 * and approved, and then, across further schedule ticks, the deployment starts no mission, so no entry can be sent. Anything else (a refused deploy, a failed approval, an unrelated 500) fails, naming what happened.
 */
export async function expectNoExploration(host: Host, orb: { id: number; sector_id: number }, r: { status: number; body: any }, ticksMs = 2_500): Promise<void> {
  if (r.status !== 500 || typeof r.body?.deployment !== "number") throw new Error(`expected a deployment that starts nothing, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  if (r.body.deployment_state !== "deployed") throw new Error(`deployment ${r.body.deployment} is ${r.body.deployment_state}, not deployed: it never got to be held back`);
  const journal = async () => (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
  const startedBy = async () => (await journal()).filter((e) => e.type === "mission.started" && e.content?.deployment_id === r.body.deployment).length;
  const until = Date.now() + ticksMs;
  while (Date.now() < until) {
    if (await startedBy()) throw new Error(`deployment ${r.body.deployment} started a mission while the kill stands`);
    await Bun.sleep(100);
  }
  if ((await startedBy()) !== 0) throw new Error(`deployment ${r.body.deployment} started a mission while the kill stands`);
}
