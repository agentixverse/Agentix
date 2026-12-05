// Astra Step 12.6 acceptance test:
// Zero-orb sector with a clock.*-polling data feed (`poll-feed`) + aliased notification thread (`tg` -> `telegram`).
// Proves all four audit fixes end-to-end against real workerd sandboxes + real Composer WASM manager:
// 1. Effect handle identity (`tg.send` resolves handle `"tg"`, not rewritten thread `"telegram"`, via `targetOf`).
// 2. Data-only deployment works in a sector with ZERO orbs (`lanes: {}`, `orb_id: 0`, zero-orb exploration starts).
// 3. `deploymentView.bindings` and `values_hash` include all concrete `deployment_bindings` (both `feed` and `tg`).
// 4. `clock.*`-polling `poll-feed` cold-starts on deploy, delivers polled alerts, and idles out cleanly after undeploy.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { createSector } from "../../src/tradespace/sectors";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { Manifest } from "../../src/threads/manifest";
import { admit, storeFiles } from "../../src/threads/releases";
import { createTemplateFile, createDeployment, approveDeployment, readDeployment, undeployDeployment } from "../../src/reflex/commands";
import { sandboxesWithKit } from "../../src/sandbox/kit-host";
import { createTools } from "../../src/infrastructure/tools";
import { declaredTool, deliverTool } from "../../src/infrastructure/declared";
import { createGates } from "../../src/infrastructure/gate";
import { createComposerManager } from "../../src/composer/manager";
import type { Trading } from "../../src/trading/trading";

function writeAndAdmitThread(
  db: ReturnType<typeof openDatabase>,
  dataDir: string,
  manifestInput: Record<string, unknown>,
  workerCode: string,
) {
  const manifest = Manifest.parse({
    version: "1.0.0",
    author: "test",
    hosts: [],
    permissions: ["storage::isolated"],
    capabilities: {},
    ...manifestInput,
  });
  const files = {
    "agx.json": Buffer.from(JSON.stringify(manifest)),
    "logic/worker.js": Buffer.from(workerCode),
  };
  const hash = storeFiles(dataDir, manifest, files);
  admit(db, manifest, files, hash, () => {});
  return { manifest, hash };
}

describe("12.6 zero-orb data-only deployment end-to-end acceptance (poll-feed + aliased tg)", () => {
  test("deploys with 0 orbs, checks bindings hash, routes clock-polled event -> tg.send effect, and idles out poll-feed after undeploy", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const root = mkdtempSync(join(tmpdir(), "agx-126-zero-orb-"));
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });

    const pollFeedCode = `
import { thread, publish } from "agentix:thread";
export { KitObject } from "agentix:thread";
let seq = 0;
let wanted = [];
export default thread({
  onRooms(list) {
    wanted = list;
  },
  on(room) {
    if (room === "clock.1s" && wanted.some((r) => r.name === "data.poll-feed.alerts")) {
      seq += 1;
      publish("data.poll-feed.alerts", [{ msg: "alert-" + seq }], { time: Date.now() });
    }
  },
});
`;
    const telegramCode = `
import { thread } from "agentix:thread";
export { KitObject } from "agentix:thread";
export default thread({
  tools: {
    async send(input, env) {
      const { data, version } = await env.storage.read();
      const prev = Array.isArray(data?.sent) ? data.sent : [];
      const next = [...prev, input.text];
      await env.storage.write({ sent: next }, version);
      return { ok: true, count: next.length };
    },
  },
});
`;

    writeAndAdmitThread(
      db,
      dataDir,
      {
        name: "poll-feed",
        rooms: {
          "data.poll-feed.alerts": {
            body: {
              type: "object",
              properties: { msg: { type: "string" } },
              required: ["msg"],
            },
          },
        },
        listens: [{ room: "clock.1s", last: 1 }],
      },
      pollFeedCode,
    );

    writeAndAdmitThread(
      db,
      dataDir,
      {
        name: "telegram",
        tools: {
          send: {
            input: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
            output: {
              type: "object",
              properties: { ok: { type: "boolean" }, count: { type: "number" } },
              required: ["ok", "count"],
            },
            pure: false,
          },
        },
      },
      telegramCode,
    );

    // Sector with ZERO orbs
    const { sector } = createSector(db, { command_id: "s-zero", name: "alerts-only", mode: "live" });
    const feedInstId = installSectorThread(db, sector.id, "poll-feed").instance_id!;
    const tgInstId = installSectorThread(db, sector.id, "telegram").instance_id!;
    expect(db.query<{ c: number }, [number]>("SELECT COUNT(*) AS c FROM orbs WHERE sector_id = ?").get(sector.id)?.c).toBe(0);

    // Strategy binds aliased handles `feed` -> `poll-feed` and `tg` -> `telegram`
    const strategyFile = JSON.stringify({
      agentix: 2,
      name: "zero-orb-alerts",
      explore: "once",
      uses: {
        feed: { thread: "poll-feed" },
        tg: { thread: "telegram" },
      },
      rooms: {
        alerts: { from: "feed", room: "data.poll-feed.alerts", last: 1, wake: "each" },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "wait_alert", kind: "wait", if: "size(alerts.body) > 0" },
          {
            id: "send_tg",
            kind: "call",
            tool: "tg.send",
            deadline: "10s",
            input: { text: { cel: "alerts.body[0].msg" } },
            as: "sent",
          },
        ],
      },
    });

    const tmpl = createTemplateFile(db, { command_id: "tpl-zero-orb", name: "zero-orb-alerts", file: strategyFile });
    const created = createDeployment(
      db,
      { command_id: "dep-zero-orb", version_id: tmpl.template.version_id, sector_id: sector.id, file: strategyFile, explore: "once" },
      null,
    );
    const dep = created.deployment;
    expect(dep.orb_id).toBe(0);
    expect(dep.lanes).toEqual({});
    expect(dep.bindings).toEqual({
      feed: { instance_id: feedInstId, thread: "poll-feed", orb_id: null, source: "sector" },
      tg: { instance_id: tgInstId, thread: "telegram", orb_id: null, source: "sector" },
    });

    // Mutating tg binding changes values_hash and rejects stale approval with 409
    const shownHash = dep.values_hash;
    db.run("DELETE FROM deployment_bindings WHERE deployment_id = ? AND handle = 'tg'", [dep.id]);
    expect(readDeployment(db, dep.id).values_hash).not.toBe(shownHash);
    expect(() => approveDeployment(db, dep.id, shownHash)).toThrow(/isn't what you were shown/i);
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'tg', ?)", [dep.id, tgInstId]);

    const approved = approveDeployment(db, dep.id, shownHash);
    expect(approved.state).toBe("deployed");

    let resolveFeedReady!: () => void;
    const feedReady = new Promise<void>((r) => (resolveFeedReady = r));
    let resolveFeedStopped!: () => void;
    const feedStopped = new Promise<void>((r) => (resolveFeedStopped = r));
    let resolveTgCalled!: (output: unknown) => void;
    const tgCalled = new Promise<unknown>((r) => (resolveTgCalled = r));

    const { sandboxes, rooms } = sandboxesWithKit({
      db: () => db,
      dataDir,
      idleMs: 120,
      log: (event, detail) => {
        if (event === "sandbox" && detail?.thread === "poll-feed" && detail?.state === "ready") resolveFeedReady();
        if (event === "sandbox" && detail?.thread === "poll-feed" && detail?.state === "stopped") resolveFeedStopped();
      },
    });

    const rawTools = createTools({
      tool: (name, target) => declaredTool(db, name, target),
      deliver: (t, target, input, deadline) => deliverTool(db, sandboxes, t, target, input, deadline),
      gates: createGates({ onPaper: () => false, log: () => {} }),
      log: () => {},
    });
    const tools: Pick<typeof rawTools, "call"> = {
      async call(name, input, caller, opts) {
        const out = await rawTools.call(name, input, caller, opts);
        if (name === "telegram.send") resolveTgCalled(out);
        return out;
      },
    };

    const stubTrading = {
      onAsk: () => () => {},
      onGone: () => () => {},
    } as unknown as Trading;

    const manager = createComposerManager({
      db: () => db,
      trading: () => stubTrading,
      rooms: () => rooms,
      tools: () => tools,
      dataDir,
      log: () => {},
    });

    try {
      // Tick starts Composer program (which subscribes to poll-feed) and begins the zero-orb exploration mission
      await manager.tick();
      expect(manager.get(dep.id)).toBeDefined();

      // Wait for poll-feed to cold-start and listen on clock.1s
      await feedReady;
      expect(rooms.wanted(feedInstId)).toEqual([{ room: "data.poll-feed.alerts", last: 1 }]);
      expect(rooms.listeners().some((l) => l.room === "clock.1s" && l.name === `kit:poll-feed:${feedInstId}`)).toBe(true);

      // Emit clock.1s -> poll-feed publishes alert -> Composer wakes -> calls aliased tg.send -> telegram worker executes!
      rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1s", [{ interval: "1s", time: Date.now() }], { time: Date.now() });
      const tgResult = await tgCalled;
      expect(tgResult).toEqual({ ok: true, count: 1 });

      // Drain Composer cycle so tool.answered is journaled and telegram storage is persisted
      await manager.get(dep.id)?.drain();

      // Verify telegram's isolated instance_storage recorded the alert delivered via aliased handle `tg`
      const sto = db
        .query<{ data: string }, [number]>("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'")
        .get(tgInstId);
      expect(sto).not.toBeNull();
      expect(JSON.parse(sto!.data)).toEqual({ sent: ["alert-1"] });

      // Verify journal recorded tool.answered with connection "tg" -> tool "telegram.send"
      const journalRows = db
        .query<{ content: string }, [number]>("SELECT content FROM journal WHERE deployment_id = ? AND type = 'tool.answered'")
        .all(dep.id);
      expect(journalRows.length).toBeGreaterThanOrEqual(1);
      const answered = JSON.parse(journalRows[0]!.content);
      expect(answered).toMatchObject({
        connection: "tg",
        tool: "telegram.send",
        input: { text: "alert-1" },
        answer: { version: 2, status: "done", value: { ok: true, count: 1 } },
      });

      // Undeploy deployment & sync manager -> Composer stops & unsubscribes -> clock.*-polling poll-feed idles out and stops!
      undeployDeployment(db, dep.id, true);
      await manager.sync();
      expect(manager.get(dep.id)).toBeUndefined();
      expect(rooms.wanted(feedInstId)).toEqual([]);

      await feedStopped;
      expect(rooms.listeners().some((l) => l.room === "clock.1s" && l.name === `kit:poll-feed:${feedInstId}`)).toBe(false);
    } finally {
      await manager.stopAll();
      await sandboxes.stopAll();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
