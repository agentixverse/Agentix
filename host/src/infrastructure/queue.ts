import { Queue, Worker, shutdownManager, type Job } from "bunqueue/client";

export type JobHandler = (data: unknown) => Promise<unknown>;

// The only file that imports bunqueue. Two things here are not optional:
//
// - `durable: true` on every add. By default bunqueue buffers writes: a kill -9 right after
//   add() resolved lost 5 of 5 jobs in testing. With it, all 5 survived.
// - The worker exists only after start(), which the host calls once the door is open. Work
//   must not begin before recovery has finished (RC9).
//
// Delivery is at least once: a job running when the process died runs again after a restart,
// so handlers must be safe to repeat. Money never moves from a job on its own: that goes
// through the door, keyed by an action id.
const QUEUE = "host";

export function createQueue(dataPath: string, handlers: Record<string, JobHandler>) {
  let queue: Queue<unknown> | null = null;
  let worker: Worker<unknown> | null = null;

  return {
    async open() {
      queue = new Queue<unknown>(QUEUE, { embedded: true, dataPath });
      await queue.getJobCounts(); // proves the file opened
    },

    /** Resolves once the job is on disk. `key` makes adding the same job twice one job. */
    async add(name: string, data: unknown, key?: string) {
      if (!queue) throw new Error("the queue isn't open");
      const job = await queue.add(name, data, { durable: true, ...(key ? { jobId: key } : {}) });
      return job.id;
    },

    /** For work that reaches outside and may fail for a while. Backs off and tries again. */
    async addRetrying(name: string, data: unknown, attempts = 8, backoffMs = 2_000) {
      if (!queue) throw new Error("the queue isn't open");
      const job = await queue.add(name, data, { durable: true, attempts, backoff: backoffMs });
      return job.id;
    },

    start() {
      if (worker) return;
      worker = new Worker<unknown>(
        QUEUE,
        async (job: Job<unknown>) => {
          const handle = handlers[job.name];
          if (!handle) throw new Error(`no handler for job "${job.name}"`);
          return handle(job.data);
        },
        { embedded: true, dataPath }
      );
      worker.on("error", (error: Error) => console.error(`[queue] ${error.message}`));
    },

    counts: () => {
      if (!queue) throw new Error("the queue isn't open");
      return queue.getJobCounts();
    },

    /** Lets running jobs finish, up to drainMs. Anything cut off runs again next boot. */
    async stop(drainMs: number) {
      const closing = worker?.close() ?? Promise.resolve();
      worker = null;
      await Promise.race([closing, Bun.sleep(drainMs)]);
      await queue?.close();
      queue = null;
      shutdownManager();
    },
  };
}
export type HostQueue = ReturnType<typeof createQueue>;
