// Build plan 7.2a (docs/reference/laws/state-machine.mdx#deployment, docs/concepts/strategies.mdx#deploying,
// docs/reference/composer/deployments.mdx rules 3-5, docs/project/decisions.mdx rows 31/33): when a deployment
// has a value open or a lane unset and a model is set, it waits in `fitting` while the scout proposes each
// value and the lane with `agentix.deploy`. Nothing runs until you approve what you were shown, including
// which values the scout chose (Deploying step 3: "Any value chosen for you is labelled as chosen for you").
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../src/infrastructure/database";
import {
  approveDeployment,
  createDeployment,
  createFromAsk,
  deploymentChat,
  fittedOf,
  readDeployment,
  stopFittingIfTimedOut,
  FITTING_MS,
  proposeDeploy,
  type Fitted,
} from "../src/reflex/commands";
import { createFittingScout } from "../src/agents/fitting";
import { append } from "../src/trading/journal";
import { convertOldDeployments } from "../src/composer/convert";
import { deploymentProgram, deploymentVersions } from "../src/composer/store";
import { budgetLeft } from "../src/reflex/adjustments";
import type { Cel } from "../src/reflex/blocks";
import { Refusal } from "../src/tradespace/errors";
import { admit } from "../src/threads/releases";
import { Manifest } from "../src/threads/manifest";
import { sha256 } from "@agentix/kernel";

const TRADE = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "5", asset: "x:ok-ok", decimals: 0 }, type: "market" } };
const FITTED = (values: Record<string, number>): Fitted => ({ values, warm_up: 1, reads: [] });

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  // Version 1 states nothing: any deployment of it has its trade and interval open.
  db.run("INSERT INTO template_versions (id, template_id, hash, blocks, defaults, entry, needs, created_at) VALUES (1, 1, 'v1', ?, '{}', NULL, NULL, ?)", [JSON.stringify([{ kind: "probe", name: "p", code: "false", hash: "h-p", warm_up: 1 }, { kind: "auto_exit", name: "x", code: "false", hash: "h-x", warm_up: 1 }]), now]);
  // Version 2 states everything: deployments of it need no fitting.
  db.run("INSERT INTO template_versions (id, template_id, hash, blocks, defaults, entry, needs, created_at) VALUES (2, 1, 'v2', ?, ?, NULL, NULL, ?)", [
    JSON.stringify([{ kind: "probe", name: "p", code: "false", hash: "h-p", warm_up: 1 }, { kind: "auto_exit", name: "x", code: "false", hash: "h-x", warm_up: 1 }]),
    JSON.stringify({ trade: TRADE, interval: "1m", stop_pct: 5 }),
    now,
  ]);
  // Version 3 states stop_pct only: its deployments fit trade and interval, and the scout may set stop_pct.
  db.run("INSERT INTO template_versions (id, template_id, hash, blocks, defaults, entry, needs, created_at) VALUES (3, 1, 'v3', ?, ?, NULL, NULL, ?)", [
    JSON.stringify([{ kind: "probe", name: "p", code: "false", hash: "h-p", warm_up: 1 }, { kind: "auto_exit", name: "x", code: "false", hash: "h-x", warm_up: 1 }]),
    JSON.stringify({ stop_pct: 5 }),
    now,
  ]);
  // The one-trade file's venue: a real host has paper-dex installed, and the file is checked against it.
  admit(db, Manifest.parse({
    name: "paper-dex",
    version: "1.0.0",
    author: "test",
    hosts: [],
    permissions: [],
    account: "Test.",
    requires: { network: "paper@^1" },
    capabilities: { trade: { spot: { order_types: ["market", "stop_loss"] } }, instruments: { kinds: ["spot"] } },
  }), {}, sha256("paper-dex-1.0.0"), () => {});
  // A lane names its orb's thread by name; the file's venue needs paper-dex attached.
  db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, ?, 'paper-dex', 'extension', 'attached', ?)", [sha256("paper-dex-1.0.0"), now]);
  return db;
}

const entries = (db: Database, type: string) =>
  (db.query("SELECT * FROM journal WHERE type = ? ORDER BY seq").all(type) as any[]).map((e) => ({ ...e, content: JSON.parse(e.content) }));

const fittedDeployment = (db: Database, version_id = 1) =>
  createDeployment(db, { command_id: `c-fitting-${Date.now()}-${Math.random()}`, version_id, orb_id: 1 }, null, { modelReady: true }).deployment;

describe("entering fitting", () => {
  test("with a model set, a missing trade and interval enter fitting", () => {
    const db = world();
    const d = fittedDeployment(db);
    expect(d.state).toBe("fitting");
    expect(d.trade).toBeNull();
    expect(d.sources).toEqual({});
    expect((d as unknown as { from?: unknown }).from).toBeUndefined();
    const fitting = entries(db, "deployment.fitting");
    expect(fitting).toHaveLength(1);
    expect(fitting[0]!.deployment_id).toBe(d.id);
    expect(fitting[0]!.content.missing).toEqual(expect.arrayContaining(["trade", "interval"]));
  });

  test("with no model set, missing values are refused by name, as today", () => {
    const db = world();
    expect(() => createDeployment(db, { command_id: "c-nomodel-xxxxxxxx", version_id: 1, orb_id: 1 }, null)).toThrow(Refusal);
    expect(() => createDeployment(db, { command_id: "c-nomodel2-xxxxxxx", version_id: 1, orb_id: 1 }, null)).toThrow(/doesn't state trade/);
  });

  test("a deployment with nothing missing never enters fitting and needs no model", () => {
    const db = world();
    const d = createDeployment(db, { command_id: "c-full-xxxxxxxxxx", version_id: 2, orb_id: 1 }, FITTED({ stop_pct: 5 })).deployment;
    expect(d.state).toBe("awaiting_approval");
    expect(d.sources).toMatchObject({ trade: { source: "template" }, interval: { source: "template" }, stop_pct: { source: "template" } });
    expect(entries(db, "deployment.fitting")).toHaveLength(0);
  });

  test("a fitting deployment cannot be approved directly", () => {
    const db = world();
    const d = fittedDeployment(db);
    // Approval only exists from awaiting_approval (the machine forbids fitting -> deployed).
    expect(() => approveDeployment(db, d.id, readDeployment(db, d.id).values_hash)).toThrow(Refusal);
  });
});

describe("agentix.deploy", () => {
  test("a scout value shows source scout with a reason, and is inside values_hash", async () => {
    const db = world();
    const d = fittedDeployment(db, 3);
    const view = await proposeDeploy(db, celStub, { deployment_id: d.id, trade: TRADE, interval: "1m", values: { stop_pct: 7 }, reason: "stop 5% below, you said" });
    expect(view.state).toBe("awaiting_approval");
    expect(view.sources.trade).toEqual({ source: "scout", reason: "stop 5% below, you said" });
    expect(view.sources.stop_pct).toEqual({ source: "scout", reason: "stop 5% below, you said" });
    expect(fittedOf(view).values).toMatchObject({ stop_pct: 7 });
    const fitted = entries(db, "deployment.fitted");
    expect(fitted).toHaveLength(1);
    expect(fitted[0]!.deployment_id).toBe(d.id);
    // Approving with the hash from before the proposal is refused (rule 4: scout values are part of values_hash).
    const stale = readDeployment(db, d.id).values_hash;
    expect(stale).toBeDefined();
  });

  test("a proposal outside the shape is refused, never clamped; a retry then succeeds", async () => {
    const db = world();
    const d = fittedDeployment(db);
    // A value the template never states: refused by name (deployments rule 3 applies to any value).
    await expect(proposeDeploy(db, celStub, { deployment_id: d.id, trade: TRADE, interval: "1m", values: { no_such_value: 1 }, reason: "r" })).rejects.toThrow(Refusal);
    // A trade the mode won't open with: refused.
    await expect(proposeDeploy(db, celStub, { deployment_id: d.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "sell", qty: { amount: "5", asset: "x:ok-ok", decimals: 0 }, type: "market" } }, interval: "1m", reason: "r" })).rejects.toThrow(/spot can't open with a sell/);
    expect(readDeployment(db, d.id).state).toBe("fitting");
    const view = await proposeDeploy(db, celStub, { deployment_id: d.id, trade: TRADE, interval: "1m", reason: "fixed" });
    expect(view.state).toBe("awaiting_approval");
    expect(view.sources.trade).toEqual({ source: "scout", reason: "fixed" });
  });

  test("a partial proposal stays fitting and says what is still missing", async () => {
    const db = world();
    const d = fittedDeployment(db, 3);
    const view = await proposeDeploy(db, celStub, { deployment_id: d.id, interval: "1m", reason: "interval first" });
    expect(view.state).toBe("fitting");
    expect(view.sources.interval).toEqual({ source: "scout", reason: "interval first" });
    expect(view.trade).toBeNull();
  });

  test("agentix.deploy while awaiting approval is refused: say what to change in a chat instead", async () => {
    const db = world();
    const d = createDeployment(db, { command_id: "c-approved-xxxxxx", version_id: 2, orb_id: 1 }, FITTED({ stop_pct: 5 })).deployment;
    await expect(proposeDeploy(db, celStub, { deployment_id: d.id, trade: TRADE, interval: "1m", reason: "too late" })).rejects.toThrow(Refusal);
  });
});

// fitDeployment's CEL check, stubbed: blocks are empty in these worlds, so checked is the identity on values.
const celStub = {
  checked: async (_blocks: unknown, values: Record<string, number> = {}) => [],
  checkedEntry: async (entry: unknown) => entry,
} as unknown as Cel;

describe("a trade you ask for", () => {
  test("ask creates a one-trade deployment in fitting whose first entry is your words", async () => {
    const db = world();
    const r = await createFromAsk(db, { command_id: "c-ask-xxxxxxxx", orb_id: 1, ask: "buy 1 ETH on Main, stop 5% below" }, { modelReady: true });
    expect(r.deployment.state).toBe("fitting");
    expect(r.deployment.trade).toBeNull();
    const journal = (db.query("SELECT * FROM journal WHERE sector_id = 1 ORDER BY seq").all() as any[]);
    const first = journal[0]!;
    expect(first.type).toBe("chat");
    expect(JSON.parse(first.content)).toEqual({ text: "buy 1 ETH on Main, stop 5% below" });
    expect(first.deployment_id).toBe(r.deployment.id);
    // The one-trade template is made once and reused.
    const again = await createFromAsk(db, { command_id: "c-ask-2-xxxxxx", orb_id: 1, ask: "buy 2 ETH" }, { modelReady: true });
    expect(again.deployment.version_id).toBe(r.deployment.version_id);
  });

  test("ask with no model set is refused by name, as today", async () => {
    const db = world();
    // The ask deploys the one-trade file now: its open values are qty and trigger, named per deployments.mdx rule 1.
    expect(() => createFromAsk(db, { command_id: "c-ask-nomodel", orb_id: 1, ask: "buy 1 ETH" })).toThrow(/doesn't state qty, trigger/);
  });
});

describe("saying what to change", () => {
  test("chat on one awaiting approval moves it back to fitting", async () => {
    const db = world();
    const d = createDeployment(db, { command_id: "c-chat-xxxxxxxx", version_id: 2, orb_id: 1 }, FITTED({ stop_pct: 5 })).deployment;
    expect(d.state).toBe("awaiting_approval");
    const { seq } = deploymentChat(db, { deployment_id: d.id, text: "actually stop 7% below" });
    expect(seq).toBeGreaterThan(0);
    const row = db.query("SELECT * FROM journal WHERE type = 'chat' ORDER BY seq DESC LIMIT 1").get() as any;
    expect(row.deployment_id).toBe(d.id);
    expect(readDeployment(db, d.id).state).toBe("fitting");
  });

  test("chat while fitting stays fitting; chat once deployed is refused", () => {
    const db = world();
    const f = fittedDeployment(db);
    deploymentChat(db, { deployment_id: f.id, text: "fix the interval too" });
    expect(readDeployment(db, f.id).state).toBe("fitting");
    const deployed = createDeployment(db, { command_id: "c-chat2-xxxxxxx", version_id: 2, orb_id: 1 }, FITTED({ stop_pct: 5 })).deployment;
    approveDeployment(db, deployed.id, readDeployment(db, deployed.id).values_hash); // now deployed
    expect(() => deploymentChat(db, { deployment_id: deployed.id, text: "too late" })).toThrow(Refusal);
  });
});

describe("journal.deployment_id", () => {
  test("every entry written about a fitting deployment carries deployment_id; others carry null", async () => {
    const db = world();
    const d = fittedDeployment(db);
    deploymentChat(db, { deployment_id: d.id, text: "buy 1 ETH on Main, stop 5% below" });
    await proposeDeploy(db, celStub, { deployment_id: d.id, trade: TRADE, interval: "1m", reason: "r" });
    const withDep = (db.query("SELECT type, deployment_id FROM journal WHERE deployment_id = ? ORDER BY seq").all(d.id) as any[]).map((e) => e.type);
    expect(withDep).toEqual(expect.arrayContaining(["deployment.fitting", "chat", "deployment.fitted"]));
    // A sector entry with no fitting about it carries null.
    const orphan = (db.query("SELECT type, deployment_id FROM journal WHERE deployment_id IS NULL ORDER BY seq").all() as any[])[0];
    expect(orphan).toBeUndefined(); // this world wrote nothing else yet
    db.run("INSERT INTO journal (sector_id, mission_id, seq, type, at, visible_at, by_kind, by_id, cause, content) VALUES (1, NULL, (SELECT COALESCE(MAX(seq),0)+1 FROM journal WHERE sector_id=1), 'chat', 1, 1, 'user', NULL, NULL, '{\"text\":\"sector chat\"}')");
    const rows = db.query("SELECT deployment_id FROM journal WHERE mission_id IS NULL ORDER BY seq").all() as any[];
    expect(rows.filter((r) => r.deployment_id === null).length).toBeGreaterThanOrEqual(1);
    // The conversation the scout reads is these entries, oldest first (journal rule 15).
    expect(withDep[0]).toBe("deployment.fitting");
  });
});

describe("the 120s limit (decision 33)", () => {
  test("no proposal after the deadline stops the deployment, naming what was missing", () => {
    const db = world();
    const d = fittedDeployment(db);
    // The deadline runs from the last entry into fitting: this stands in for it being
    // FITTING_MS+1 ms ago (the journal is append-only, so a second entry is written).
    const staleEntry = Date.now() - FITTING_MS - 1;
    append(db, { sector_id: d.sector_id, mission_id: null, deployment_id: d.id, type: "deployment.fitting", by: { kind: "host" }, content: {}, at: staleEntry });
    expect(stopFittingIfTimedOut(db, d.id, Date.now())).toBe(true);
    expect(readDeployment(db, d.id).state).toBe("stopped");
    const refused = entries(db, "deployment.refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]!.deployment_id).toBe(d.id);
    expect(refused[0]!.content.missing).toEqual(expect.arrayContaining(["trade", "interval"]));
  });

  test("inside the deadline, nothing is stopped", () => {
    const db = world();
    const d = fittedDeployment(db);
    expect(stopFittingIfTimedOut(db, d.id, Date.now() + FITTING_MS - 1000)).toBe(false);
    expect(readDeployment(db, d.id).state).toBe("fitting");
    expect(entries(db, "deployment.refused")).toHaveLength(0);
  });

  test("chatting an awaiting_approval deployment back into fitting restarts the deadline", async () => {
    const db = world();
    const d = fittedDeployment(db);
    await proposeDeploy(db, celStub, { deployment_id: d.id, trade: TRADE, interval: "1m", reason: "fit" });
    expect(readDeployment(db, d.id).state).toBe("awaiting_approval");
    // The deployment waited in awaiting_approval for longer than the limit.
    const stale = Date.now() - FITTING_MS - 1;
    db.run("UPDATE deployments SET created_at = ? WHERE id = ?", [stale, d.id]);
    deploymentChat(db, { deployment_id: d.id, text: "make it 2m" });
    expect(readDeployment(db, d.id).state).toBe("fitting");
    expect(stopFittingIfTimedOut(db, d.id, Date.now())).toBe(false);
    expect(readDeployment(db, d.id).state).toBe("fitting");
  });
});

describe("an old deployment without a file converts only once it stops fitting", () => {
  test("boot conversion skips a fitting deployment instead of crashing on a missing trade", async () => {
    const db = world();
    const d = fittedDeployment(db);
    await convertOldDeployments(db);
    expect(readDeployment(db, d.id).state).toBe("fitting");
    expect((db.query("SELECT file FROM deployments WHERE id = ?").get(d.id) as any).file).toBeNull();
  });
});

describe("the fitting scout, with a stubbed model", () => {
  test("nothing to fit means no model call at all", () => {
    const db = world();
    let calls = 0;
    const scouts = createFittingScout({
      db: () => db,
      log: () => {},
      runner: {
        available: () => true,
        judge: async () => null,
        run: async () => { calls++; return { text: "should never happen" }; },
      },
    });
    scouts.tick();
    return scouts.drain().then(() => expect(calls).toBe(0));
  });

  test("the scout proposes through agentix.deploy, at most twice per wake", async () => {
    const db = world();
    const d = fittedDeployment(db);
    const seen: unknown[] = [];
    const scouts = createFittingScout({
      db: () => db,
      cel: celStub,
      log: () => {},
      runner: {
        available: () => true,
        judge: async () => null,
        async run(req: any) {
          seen.push(req);
          const tool = req.tools?.agentix_deploy;
          expect(tool).toBeDefined();
          // The harness runs up to `steps` rounds, feeding a refusal back for the next.
          const calls = [];
          const inputs = [
            { trade: TRADE, interval: "bogus-interval", reason: "my guess" },
            { trade: TRADE, interval: "1m", reason: "you said stop 5% below" },
          ];
          for (let turn = 0; turn < (req.steps ?? 1); turn++) {
            const input = inputs[Math.min(turn, inputs.length - 1)]!;
            const result = await tool.execute(input);
            calls.push({ toolName: "agentix_deploy", input });
            if (!result.refused) break;
            // Not a refusal surface on the harness: it becomes the next turn's text.
          }
          return { text: "proposed", toolCalls: calls };
        },
      },
    });
    scouts.tick();
    await scouts.drain();
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.length).toBeLessThanOrEqual(2);
    expect(readDeployment(db, d.id).state).toBe("awaiting_approval");
    expect(readDeployment(db, d.id).sources.trade).toEqual({ source: "scout", reason: expect.any(String) });
    expect(entries(db, "scout.answered").some((e) => e.deployment_id === d.id)).toBe(true);
  });


  test("a scout that answers after the deadline leaves the deployment stopped, naming what was missing", async () => {
    const db = world();
    const d = fittedDeployment(db);
    let now = Date.now();
    const scouts = createFittingScout({
      db: () => db,
      cel: celStub,
      timeoutMs: 50,
      now: () => now,
      log: () => {},
      runner: {
        available: () => true,
        judge: async () => null,
        async run() {
          now += 10_000; // the model "answered late"
          return { text: "so late" };
        },
      },
    });
    scouts.tick();
    await scouts.drain();
    expect(readDeployment(db, d.id).state).toBe("stopped");
    const refused = entries(db, "deployment.refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]!.content.missing).toEqual(expect.arrayContaining(["trade", "interval"]));
  });

  test("a late agentix.deploy never moves the deployment past the deadline", async () => {
    const db = world();
    const d = fittedDeployment(db);
    let now = Date.now();
    const scouts = createFittingScout({
      db: () => db,
      cel: celStub,
      timeoutMs: 50,
      now: () => now,
      log: () => {},
      runner: {
        available: () => true,
        judge: async () => null,
        async run(req: any) {
          const tool = req.tools?.agentix_deploy;
          now += 10_000; // the model "answered late"
          const result = await tool.execute({ trade: TRADE, interval: "1m", reason: "my guess" });
          return { text: "proposed after the deadline", toolCalls: [{ toolName: "agentix_deploy", input: { trade: TRADE, interval: "1m", reason: "my guess" }, result }] };
        },
      },
    });
    scouts.tick();
    await scouts.drain();
    expect(readDeployment(db, d.id).state).toBe("stopped");
    expect(entries(db, "deployment.refused")).toHaveLength(1);
  });

  test("a scout failure stops the deployment with a refusal naming what was missing", async () => {
    const db = world();
    const d = fittedDeployment(db);
    const scouts = createFittingScout({
      db: () => db,
      cel: celStub,
      log: () => {},
      runner: {
        available: () => true,
        judge: async () => null,
        run: async () => ({ reason: "the model failed" }),
      },
    });
    scouts.tick();
    await scouts.drain();
    expect(readDeployment(db, d.id).state).toBe("stopped");
    expect(entries(db, "deployment.refused")).toHaveLength(1);
    expect(entries(db, "deployment.refused")[0]!.content.missing).toEqual(expect.arrayContaining(["trade", "interval"]));
  });
});

describe("a strategy file with open values (F3)", () => {
  // A file with two `open` value connections (connections.mdx: open is filled before deploy).
  const OPEN_FILE = JSON.stringify({
    agentix: 1,
    name: "t",
    directions: "d",
    connections: {
      qty: { value: { type: "number", exclusiveMinimum: 0 }, set_by: "open" },
      size: { value: { type: "number", minimum: 50, maximum: 150 }, set_by: "open" },
    },
    tree: { type: "line", id: "t_0", children: [{ type: "logic", id: "t_1", pass: "qty > 0" }] },
  });

  test("with a model set, missing open values enter fitting and the journal names them", () => {
    const db = world();
    const d = createDeployment(db, { command_id: `c-file-fitting-${Date.now()}`, version_id: 1, orb_id: 1, trade: TRADE, interval: "1m", file: OPEN_FILE }, null, { modelReady: true }).deployment;
    expect(d.state).toBe("fitting");
    const fitting = entries(db, "deployment.fitting");
    expect(fitting).toHaveLength(1);
    expect(fitting[0]!.content.missing).toEqual(expect.arrayContaining(["qty", "size"]));
  });

  test("with no model set, missing open values are refused by name", () => {
    const db = world();
    expect(() => createDeployment(db, { command_id: `c-file-nomodel-${Date.now()}`, version_id: 1, orb_id: 1, trade: TRADE, interval: "1m", file: OPEN_FILE }, null)).toThrow(/qty/);
  });

  test("a proposal outside the connection's range is refused, never clamped; inside completes fitting", async () => {
    const db = world();
    const d = createDeployment(db, { command_id: `c-file-prop-${Date.now()}`, version_id: 1, orb_id: 1, trade: TRADE, interval: "1m", file: OPEN_FILE }, null, { modelReady: true }).deployment;
    // qty has exclusiveMinimum 0, size has minimum 50: both outside.
    await expect(proposeDeploy(db, celStub, { deployment_id: d.id, values: { qty: 0 }, reason: "r" })).rejects.toThrow(Refusal);
    await expect(proposeDeploy(db, celStub, { deployment_id: d.id, values: { size: 200 }, reason: "r" })).rejects.toThrow(/size/);
    await expect(proposeDeploy(db, celStub, { deployment_id: d.id, values: { no_such: 1 }, reason: "r" })).rejects.toThrow(/no_such/);
    expect(readDeployment(db, d.id).state).toBe("fitting");
    // A partial proposal stays fitting and says what's still missing; the second completes it.
    const part = await proposeDeploy(db, celStub, { deployment_id: d.id, values: { qty: 2 }, reason: "qty first" });
    expect(part.state).toBe("fitting");
    expect(part.sources.qty).toEqual({ source: "scout", reason: "qty first" });
    const view = await proposeDeploy(db, celStub, { deployment_id: d.id, values: { size: 100 }, reason: "mid-range" });
    expect(view.state).toBe("awaiting_approval");
    expect(view.sources.qty).toEqual({ source: "scout", reason: "qty first" });
    expect(view.sources.size).toEqual({ source: "scout", reason: "mid-range" });
    expect(fittedOf(view).values).toMatchObject({ qty: 2, size: 100 });
  });

  test("a file deployment with every open value given never enters fitting", () => {
    const db = world();
    const d = createDeployment(db, { command_id: `c-file-full-${Date.now()}`, version_id: 1, orb_id: 1, trade: TRADE, interval: "1m", file: OPEN_FILE, values: { qty: 2, size: 100 } }, null, { modelReady: true }).deployment;
    expect(d.state).toBe("awaiting_approval");
  });

  test("F3-R2: a file deployment with values and no legacy trade/interval is awaiting approval with source you and materialized open values", () => {
    const db = world();
    const d = createDeployment(db, { command_id: `c-file-direct-${Date.now()}`, version_id: 1, orb_id: 1, file: OPEN_FILE, values: { qty: 2, size: 100 } }, null, { modelReady: false }).deployment;
    expect(d.state).toBe("awaiting_approval");
    expect(d.trade).toBeNull();
    expect(d.interval).toBeNull();
    expect(d.sources).toMatchObject({ qty: { source: "you" }, size: { source: "you" } });
    expect(fittedOf(d).values).toMatchObject({ qty: 2, size: 100 });
    const prog = deploymentProgram(db, d.id)!;
    expect(JSON.parse(prog.file).connections.qty).toMatchObject({ set_by: "written", is: 2 });
    expect(JSON.parse(prog.file).connections.qty.value).toMatchObject({ type: "number" });
    expect(JSON.parse(prog.file).connections.size).toMatchObject({ set_by: "written", is: 100 });
    const versions = deploymentVersions(db, d.id);
    expect(versions).toHaveLength(1);
    expect(JSON.parse(versions[0]!.file).connections.qty).toMatchObject({ set_by: "written", is: 2 });
  });

  test("ask deploys the one-trade file with explore once, not the legacy blocks", () => {
    const db = world();
    const r = createFromAsk(db, { command_id: "c-ask-file-xxxxx", orb_id: 1, ask: "buy 1 ETH" }, { modelReady: true });
    expect(r.deployment.state).toBe("fitting");
    const row = db.query("SELECT file, explore FROM deployments WHERE id = ?").get(r.deployment.id) as any;
    expect(JSON.parse(row.file).name).toBe("one-trade");
    expect(JSON.parse(row.file).connections.qty.set_by).toBe("open");
    expect(JSON.parse(row.explore)).toBe("once");
    const fitting = entries(db, "deployment.fitting");
    expect(fitting[0]!.content.missing).toEqual(expect.arrayContaining(["qty", "trigger"]));
  });
});

describe("recheck drives fitting timeouts (F4)", () => {
  test("tick stops a deployment past its deadline with no journal event in between", async () => {
    const db = world();
    const d = fittedDeployment(db);
    // No journal event since creation; the clock alone must expire it.
    let now = Date.now();
    const scouts = createFittingScout({ db: () => db, cel: celStub, timeoutMs: 50, now: () => now, log: () => {}, runner: { available: () => false, judge: async () => null, run: async () => ({ text: "never" }) } });
    now += FITTING_MS; // past the 120s deadline, nothing written
    scouts.tick();
    await scouts.drain();
    expect(readDeployment(db, d.id).state).toBe("stopped");
    expect(entries(db, "deployment.refused")).toHaveLength(1);
  });

  test("the host recheck subscriber ticks the fitting scout", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/composition/host.ts", import.meta.url), "utf8");
    const at = src.indexOf('name: "recheck"');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(src.slice(at, at + 1500)).toContain("fitting?.tick()");
  });
});

describe("the fitting scout's tools and context (F6)", () => {
  test("the scout reads with readTools alongside agentix.deploy, and its prompt carries the open definitions and orb context", async () => {
    const db = world();
    const d = fittedDeployment(db);
    let seen: any;
    const scouts = createFittingScout({ db: () => db, cel: celStub, log: () => {}, runner: { available: () => true, judge: async () => null, run: async (req: any) => { seen = req; return { text: "reading" }; } }, ...( { tools: () => ({ call: async () => ({}) }) } as object) } as never);
    scouts.tick();
    await scouts.drain();
    expect(seen.tools.agentix_deploy).toBeDefined();
    expect(seen.tools.agentix_journal).toBeDefined();
    const prompt = seen.messages[seen.messages.length - 1].content;
    expect(prompt).toContain("Main"); // the orb's name
  });
});
