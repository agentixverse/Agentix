// Build plan 7.1 part 2: start one trade without POST /missions (which is gone).
//
// The way a one-trade deployment works: name a template, then a one-trade deployment with
// explore: "once" on the orb, then approve it with the values the file opened. The
// host's schedule starts it once; that mission's order does exactly the ticket's buy,
// and the deployment winds down when the mission stops. The helper returns the old
// route's answer — { status, body: the mission view } — once that mission exists.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Host = { call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }> };

let n = 0;
const cmd = () => `p2-${Date.now().toString(36)}-${(n++).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const REPO = join(import.meta.dir, "../../..");
const oneTrade = (): any => JSON.parse(readFileSync(join(REPO, "templates/one-trade.json"), "utf8"));
// One template version and one /threads cache per host process.
const templateVersions = new WeakMap<Host, Promise<number | null>>();
const threadsCache = new WeakMap<Host, Promise<any[]>>();
async function releasesFor(host: Host): Promise<any[]> {
  let cached = threadsCache.get(host);
  if (!cached) {
    cached = host.call("GET", "/threads").then((r) => (Array.isArray(r.body) ? r.body : [])).catch(() => []);
    threadsCache.set(host, cached);
  }
  return cached;
}
async function templateFor(host: Host): Promise<number | null> {
  let mine = templateVersions.get(host);
  if (!mine) {
    mine = (async () => {
      const t = await host.call("POST", "/templates", { command_id: cmd(), name: "one-trade", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }] });
      return typeof t.body?.version_id === "number" ? t.body.version_id : null;
    })().catch(() => null);
    mine.then((v) => { if (v === null) templateVersions.delete(host); });
    templateVersions.set(host, mine);
  }
  return mine;
}
export async function startTrade(host: Host, orb: any, order: { spot: { assets: readonly string[]; side: string; qty: { amount: string; asset: string; decimals: number }; type?: string; price?: string } }, commandId?: string, tradeThread?: string): Promise<{ status: number; body: any }> {
  const versionId = await templateFor(host);
  if (versionId === null) {
    const t = await host.call("POST", "/templates", { command_id: cmd(), name: "one-trade", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }] });
    return { status: t.status, body: t.body };
  }

  const file = oneTrade();
  // The venue's pair comes from the order, and the venue is the orb's attached thread —
  // the one-trade file's paper-dex isn't. A live orb's own network thread can also be named explicitly.
  if (tradeThread !== undefined) file.connections.venue.trade = tradeThread;
  (file.connections.venue.assets as string[]) = [...order.spot.assets];
  // `orb.network` is the network name; the lane names the attached thread.
  const thread = (orb?.threads ?? []).find((t: any) => t.role === "network")?.name ?? orb?.network;
  if (thread) (file.connections.venue.trade as string) = thread as string;
  const qtyAmount = BigInt(order.spot.qty.amount);
  const qty = Number(qtyAmount) / 10 ** order.spot.qty.decimals;
  if (!qty || !(qty > 0)) throw new Error(`order qty ${order.spot.qty.amount} is not a positive number of units`);
  // The open values are not a named quantity: name the literals in the order fields instead. (Naming them
  // qty/trigger would not deploy: those names are reserved at the route, and an open value must be given.)
  delete file.connections.qty;
  delete file.connections.trigger;
  // The tree's two orders: buy gets the order's side, type and price; the stop stays at a fixed trigger.
  const [buy, stop] = file.tree.children;
  if (buy && stop) {
    buy.fields = { side: order.spot.side, type: order.spot.type ?? "market", qty: { cel: String(qty) }, ...(order.spot.price !== undefined ? { price: { cel: order.spot.price } } : {}) };
    if (stop.fields?.qty?.cel === "qty") stop.fields.qty.cel = String(qty);
    if (stop.fields?.trigger_price?.cel === "trigger") stop.fields.trigger_price.cel = "0.01";
  }
  // The deployment interval must be one the venue serves: prefer 1s, fall back to the first it offers.
  let interval = "1s";
  const releases = await releasesFor(host);
  const release = releases.find((r: any) => r.name === thread);
  const intervals = release?.capabilities?.market_data?.intervals as string[] | undefined;
  if (intervals?.includes("1s")) interval = "1s";
  else if (intervals?.length) interval = intervals[0]!;
  const d = await host.call("POST", "/deployments", {
    command_id: commandId ?? cmd(),
    version_id: versionId,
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
    const until2 = Date.now() + 30_000;
    while (Date.now() < until2) {
      const journal = (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
      const started = journal?.find((e) => e?.type === "mission.started" && e?.content?.deployment_id === dep.id);
      if (started?.mission_id) return { status: 200, body: (await host.call("GET", `/missions/${started.mission_id}`)).body };
      await Bun.sleep(25);
    }
    return { status: 200, body: dep };
  }
  const approved = await host.call("POST", `/deployments/${dep.id}/approve`, { values_hash: dep.values_hash });
  if (approved.status >= 300) return { status: approved.status, body: approved.body };

  // The schedule starts the one exploration within a tick; its mission carries the deployment_id.
  // The old route answered with the mission live, so wait (briefly) for that, and return the refusal
  // view if the door refused instead.
  const until = Date.now() + 30_000;
  let missionId: number | null = null;
  while (Date.now() < until) {
    const journal = (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
    const started = journal?.find((e) => e?.type === "mission.started" && e?.content?.deployment_id === dep.id);
    if (started) { missionId = (started as any).mission_id as number; break; }
    await Bun.sleep(25);
  }
  if (missionId === null) return { status: 500, body: { error: `no mission from deployment ${dep.id} within 30s (dep state: ${(await host.call("GET", `/deployments/${dep.id}`)).body?.state})` } };
  const ended = new Set(["live", "closed", "failed"]);
  let view: any = null;
  let stableFor = 0;
  while (Date.now() < until) {
    view = (await host.call("GET", `/missions/${missionId}`)).body;
    if (view && ended.has(view.state)) return { status: 201, body: view };
    // A door-refused or block.failed entry closes or rejects the mission once it asks: hand that back immediately.
    const journal = (await host.call("GET", `/sectors/${orb.sector_id}/journal`)).body as any[];
    const refused = journal?.some((e) => (e?.type === "refused" || e?.type === "block.failed") && e?.mission_id === missionId);
    if (refused) return { status: 201, body: view };
    // A mission held in exploring (e.g. a venue that loses the reply) is the venue's state and correct to
    // hand back: don't sit out the whole budget on it.
    if (view?.state === "exploring") { if (++stableFor >= 20) return { status: 201, body: view }; } else stableFor = 0;
    await Bun.sleep(25);
  }
  return { status: 201, body: view };
}
