// The real host, with slow recovery and a job that records itself, so tests can catch it at
// the moments that matter. Test hooks live here, not in the product.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createHost, StoppedDuringBoot } from "../../src/composition/host";
import { loadConfig } from "../../src/infrastructure/config";

const env = process.env;
const config = loadConfig(env);
const recoverMs = Number(env.RECOVER_MS ?? 0);
const jobMs = Number(env.JOB_MS ?? 0);
const record = (line: string) => appendFileSync(join(config.dataDir, "ran.log"), `${line}\n`);

const host = createHost(config, {
  recoverers: [
    {
      name: "fixture",
      async run() {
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

let signalled = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (signalled) return;
    signalled = true;
    host.stop(sig).then(() => process.exit(0));
  });
}

try {
  await host.start();
} catch (error) {
  if (!(error instanceof StoppedDuringBoot)) {
    console.error(`boot failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
