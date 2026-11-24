// Build plan 9.2e M1: the templates list and the check route, on a real host.
// GET /templates returns deployments' strategy files, grouped by file hash, the current sector's
// files first; POST /templates/check runs the composer's check(file, surface) and answers its refusals.
import { afterAll, afterEach, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { canonicalHash } from "@agentix/kernel";
import { assertHealthy, startTestHost, stopDedicated, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { saveTemplate } from "../fixtures/template";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };
const cmd = () => uniqueCmd("tpl");

let shared: TestHost;
const dedicated: TestHost[] = [];
beforeAll(async () => {
  shared = await startTestHost({ bundles: ["shipped", "fault-threads"] });
}, 30_000);
afterEach(async () => {
  await stopDedicated(dedicated);
  assertHealthy(shared);
}, 30_000);
afterAll(async () => {
  await shared?.stop();
}, 30_000);

async function world(isolate = false) {
  let h = shared;
  if (isolate) {
    h = await startTestHost({ bundles: ["shipped", "fault-threads"] });
    dedicated.push(h);
  }
  const until = async (check: () => Promise<boolean>, what: string, ms = 15_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await Bun.sleep(20);
    }
    throw new Error(`never: ${what}`);
  };
  const makeSector = async (name: string) => {
    const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name, mode: "paper" })).body;
    const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
    return { sector, orb };
  };
  // A template is its file (10.1e): each deployment's template is the file it deploys.
  const template = async (file: object) => (await saveTemplate(h, file)).body;
  const deployWithFile = async (t: any, file: object, orbId: number) => {
    const d = await h.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      orb_id: orbId,
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } },
      interval: "1s",
      file: JSON.stringify(file),
    });
    expect(d.status).toBeLessThan(300);
    expect(d.body.id).toBeNumber();
    return d.body.id as number;
  };
  return { h, makeSector, template, deployWithFile };
}

const fileFor = (name: string) => ({
  agentix: 1,
  name,
  directions: "Test deployment.",
  explore: { every: "1s" },
  connections: {
    venue: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] },
  },
  tree: {
    id: "t_root",
    type: "line",
    title: "top",
    children: [
      { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "5" } }, ask: { deadline: "1h", catch: "up" } },
      { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } }, ask: { deadline: "1h", catch: "up" } },
    ],
  },
});

describe("GET /templates", () => {
  test("lists a deployment's file, grouped by its hash", async () => {
    const { h, makeSector, template, deployWithFile } = await world(true);
    expect((await h.call("GET", "/templates")).body).toEqual([]);

    const { sector, orb } = await makeSector("Desk");
    const file = fileFor("first-file");
    await deployWithFile(await template(file), file, orb.id);

    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("first-file");
    expect(list[0].hash).toBe(canonicalHash(JSON.parse(JSON.stringify(file))));
    expect(list[0].file).toEqual(file);
    expect(list[0].sectors).toEqual([sector.id]);
    expect(list[0].instruments).toEqual([
      { via: "venue", tick_size: "0.000001", lot_step: "0.000000000000000001", min_qty: "0.000000000000000001" },
    ]);
  }, 60_000);

  test("list entries carry the template_id the chat/copy routes address", async () => {
    const { h, makeSector, template, deployWithFile } = await world(true);
    const { orb } = await makeSector("Desk");
    const file = fileFor("identified-file");
    const t = await template(file);
    await deployWithFile(t, file, orb.id);
    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].template_id).toBe(t.id);
  }, 60_000);

  test("the current sector's files come first", async () => {
    const { h, makeSector, template, deployWithFile } = await world(true);
    const s1 = await makeSector("One");
    const f1 = fileFor("alpha");
    await deployWithFile(await template(f1), f1, s1.orb.id);
    const s2 = await makeSector("Two");
    const f2 = fileFor("beta");
    await deployWithFile(await template(f2), f2, s2.orb.id);

    const names = async (sectorId?: number) => (((await h.call("GET", `/templates${sectorId === undefined ? "" : `?sector_id=${sectorId}`}`)).body) as any[]).map((e) => e.name);
    expect(await names(s1.sector.id)).toEqual(["alpha", "beta"]);
    expect(await names(s2.sector.id)).toEqual(["beta", "alpha"]);
    expect(await names()).toEqual(["alpha", "beta"]);
  }, 60_000);

  test("the same file deployed in two sectors is one entry listing both", async () => {
    const { h, makeSector, template, deployWithFile } = await world(true);
    const s1 = await makeSector("One");
    const f = fileFor("same");
    await deployWithFile(await template(f), f, s1.orb.id);
    const s2 = await makeSector("Two");
    await deployWithFile(await template(f), f, s2.orb.id);
    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].sectors).toEqual([s1.sector.id, s2.sector.id]);
  }, 60_000);
  test("two templates sharing (orb, assets, mode) each keep their own via (the cache must not carry via)", async () => {
    const { h, makeSector, template, deployWithFile } = await world(true);
    const { orb } = await makeSector("Desk");
    await deployWithFile(await template(fileFor("first-file")), fileFor("first-file"), orb.id);
    const other = fileFor("second-file") as any;
    other.connections = { venue2: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] } };
    for (const child of other.tree.children) child.via = "venue2";
    await deployWithFile(await template(other), other, orb.id);

    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(2);
    const byName = new Map(list.map((e) => [e.name, e]));
    expect(byName.get("first-file").instruments).toEqual([
      { via: "venue", tick_size: "0.000001", lot_step: "0.000000000000000001", min_qty: "0.000000000000000001" },
    ]);
    expect(byName.get("second-file").instruments).toEqual([
      { via: "venue2", tick_size: "0.000001", lot_step: "0.000000000000000001", min_qty: "0.000000000000000001" },
    ]);
  }, 60_000);
});

describe("POST /templates/check", () => {
  test("answers the check's answer for a file that passes", async () => {
    const { h } = await world();
    const ok = await h.call("POST", "/templates/check", { file: JSON.stringify(fileFor("ok-file")) });
    expect(ok.status).toBe(200);
    expect(ok.body.passed).toBe(true);
  }, 60_000);

  test("answers the refusals, with block numbers, for a file that does not pass", async () => {
    const { h } = await world();
    const file = fileFor("dup");
    (file.tree.children[1] as any).title = "buy";
    const r = await h.call("POST", "/templates/check", { file: JSON.stringify(file) });
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.refusals).toEqual([
      expect.objectContaining({ block: "1.2", code: "tree.duplicate_title" }),
    ]);
  }, 60_000);

  test("a malformed file is a refusal, not a 500", async () => {
    const { h } = await world();
    const r = await h.call("POST", "/templates/check", { file: "{not json" });
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.refusals.length).toBeGreaterThan(0);
  }, 60_000);
});
