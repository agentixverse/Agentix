// The real host, with slow recovery and a job that records itself, so tests can catch it at
// the moments that matter. Test hooks live here, not in the product.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHost, StoppedDuringBoot } from "../../src/composition/host";
import { wireShutdown } from "../../src/composition/shutdown";
import { loadConfig } from "../../src/infrastructure/config";
import type { ThreadCaller } from "../../src/tradespace/connect";

const env = process.env;
const config = loadConfig(env);
const recoverMs = Number(env.RECOVER_MS ?? 0);
const jobMs = Number(env.JOB_MS ?? 0);
const record = (line: string) => appendFileSync(join(config.dataDir, "ran.log"), `${line}\n`);

// A stand-in for the sandbox, which arrives in Flow 03. Its behaviour comes from env, and it
// counts calls in a file so a restart can't hide a second one.
const calls = () => {
  const p = join(config.dataDir, "connect-calls.log");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").length : 0;
};
const threads: ThreadCaller | null | undefined = env.CONNECT === "real"
  ? undefined
  : env.CONNECT
  ? {
      async connect(orb) {
        const n = calls() + 1;
        appendFileSync(join(config.dataDir, "connect-calls.log"), `${orb.id}\n`);
        console.log(JSON.stringify({ event: "connect-called", n, orb: orb.id }));
        if (env.CONNECT === "hang") await Bun.sleep(60_000);
        if (env.CONNECT === "slow") await Bun.sleep(400);
        if (n <= Number(env.CONNECT_FAILS ?? 0)) throw new Error(`venue said no (${n})`);
        return { address: `0xpaper${orb.id}` };
      },
    }
  : null;

const host = createHost(config, {
  threads,
  // FAIL_DRAIN: the first drain step throws, as a real one might (the test for a stop that fails).
  beforeDrain: env.FAIL_DRAIN ? () => { throw new Error("the drain fault the test asked for"); } : undefined,
  connectBackoffMs: 50,
  callTimeoutMs: env.CALL_MS ? Number(env.CALL_MS) : undefined,
  // Never the machine's keychain, which a test run would fill. "none" is a machine with no keychain.
  masterKey: async () => (env.MASTER_KEY === "none" ? null : Buffer.alloc(32, env.MASTER_KEY ?? "k")),
  sweepMs: env.SWEEP_MS ? Number(env.SWEEP_MS) : undefined,
  gateMaxMs: env.GATE_MAX_MS ? Number(env.GATE_MAX_MS) : undefined,
  reflexMs: env.REFLEX_MS ? Number(env.REFLEX_MS) : undefined,
  statementSilentMs: env.STATEMENT_SILENT_MS ? Number(env.STATEMENT_SILENT_MS) : undefined,
  reviewEveryMs: env.REVIEW_MS ? Number(env.REVIEW_MS) : undefined,
  agentBudgetPerHour: env.AGENT_BUDGET ? Number(env.AGENT_BUDGET) : undefined,
  blockIdleMs: env.BLOCK_IDLE_MS ? Number(env.BLOCK_IDLE_MS) : undefined,
  recoverers: [
    {
      name: "fixture",
      async run() {
        if (env.ADD_FAILS) {
          host.queue!.addRetrying = async () => {
            throw new Error("the job file is unwell");
          };
        }
        if (env.ENQUEUE) {
          await host.queue!.add("note", { label: env.ENQUEUE });
          console.log(JSON.stringify({ event: "enqueued" }));
        }
        await Bun.sleep(recoverMs);
      },
    },
  ],
  jobs: {
    async note(data) {
      const { label } = data as { label: string };
      record(`start ${label} state=${host.status().state}`);
      console.log(JSON.stringify({ event: "job-started", label }));
      await Bun.sleep(jobMs);
      record(`end ${label}`);
    },
  },
});

// The same shutdown as the app's entry (main.ts): one function, so the two can't drift.
wireShutdown(host, config.drainMs);

try {
  await host.start();
} catch (error) {
  if (!(error instanceof StoppedDuringBoot)) {
    console.error(`boot failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
