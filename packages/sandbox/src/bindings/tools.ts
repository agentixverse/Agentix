import { ThreadError } from "@agentix/spec";
import { z } from "zod";
import type { Gates } from "./outbound";

export type Check = (value: unknown) => string | null;

/** A tool as its thread serves it. `<thread>.<name>` is how it is called. */
export type ToolSpec = { thread: string; name: string; input: Check; output: Check; movesMoney: boolean; pure: boolean };

/** Target of a tool call: either a concrete sector instance or a shared public worker. */
export type CallTarget =
  | { kind: "instance"; instanceId: number; sectorId: number; thread: string; releaseHash: string; orbId: number | null }
  | { kind: "public"; thread: string; releaseHash: string };

/** Who is calling, and on which target. Only the door calls a tool that moves money. */
export type Caller =
  | { door: true; target: CallTarget }
  | { host: true; target: CallTarget }
  | { agent: true; target: CallTarget };

/** A thread's answer, as delivered: its output, or what it said under `error` in the one shape. */
/** `late` is the kit link's own deadline passing: never something a thread can send. */
export type Delivered = { output: unknown } | { error: unknown; late?: true };

/** The call can't be made at all: no such tool, or a caller not allowed it. */
export class CallRefused extends Error {}

const ErrorBody = ThreadError.shape.error;
export type ErrorBody = z.infer<typeof ErrorBody>;

/** The call failed, in the one error shape. */
export class CallFailed extends Error {
  constructor(readonly error: ErrorBody) {
    super(error.message);
  }
}

const THREAD_KINDS = new Set(["rate_limited", "unauthorized", "venue_down", "refused"]);
const ThreadSaid = ErrorBody.refine((e) => THREAD_KINDS.has(e.kind));
const Jobs = z.strictObject({ jobs: z.array(z.unknown()).min(1) });
const JobAnswers = z.strictObject({ jobs: z.array(z.unknown()) });

export const CALL_DEADLINE_MS = 10_000;

export function createTools(deps: {
  tool: (name: string, target: CallTarget) => ToolSpec | null;
  deliver: (tool: ToolSpec, target: CallTarget, input: unknown, deadline: number) => Promise<Delivered>;
  gates: Gates;
  log: (event: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const fail = (kind: ErrorBody["kind"], message: string, retry_after_ms?: number): never => {
    throw new CallFailed({ kind, message, ...(retry_after_ms !== undefined ? { retry_after_ms } : {}) });
  };

  function allowed(t: ToolSpec, full: string, caller: Caller): string | null {
    if ("door" in caller) return null;
    if (t.movesMoney) return `only the door calls ${full}, a tool that moves money`;
    return null;
  }

  return {
    async call(name: string, input: unknown, caller: Caller, o: { deadlineMs?: number; urgent?: boolean } = {}): Promise<unknown> {
      const t = deps.tool(name, caller.target);
      if (!t) throw new CallRefused(`there is no tool ${name}`);
      const refused = allowed(t, name, caller);
      if (refused) throw new CallRefused(refused);

      const jobs = Jobs.safeParse(input);
      for (const [i, job] of (jobs.success ? jobs.data.jobs : [input]).entries()) {
        const why = t.input(job);
        if (why) fail("invalid", jobs.success ? `job ${i} of ${name}'s input doesn't fit: ${why}` : `${name}'s input doesn't fit: ${why}`);
      }

      const at = { thread: t.thread, orb_id: caller.target.kind === "instance" ? (caller.target.orbId ?? caller.target.instanceId) : 0 };
      const gate = deps.gates.shut(at);
      if (gate && !t.movesMoney && !o.urgent) {
        fail("rate_limited", `${t.thread} is rate limited for another ${gate.until - now()} ms`, gate.until - now());
      }

      const ms = o.deadlineMs ?? CALL_DEADLINE_MS;
      const deadline = now() + ms;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CallFailed({ kind: "timeout", message: `${name} didn't answer within ${ms} ms` })), ms);
      });
      let answer: Delivered;
      try {
        answer = await Promise.race([deps.deliver(t, caller.target, input, deadline), late]);
      } catch (error) {
        if (error instanceof CallFailed) throw error;
        return fail("timeout", `${name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        clearTimeout(timer);
      }

      if ("error" in answer) {
        if ("late" in answer && answer.late) return fail("timeout", `${name} didn't answer within ${ms} ms`);
        const said = ThreadSaid.safeParse(answer.error);
        if (!said.success) return fail("invalid", `${name} answered with an error outside the one error shape`);
        if (said.data.kind === "rate_limited") deps.gates.shutFor(at, said.data.retry_after_ms);
        throw new CallFailed(said.data);
      }

      let shut = false;
      if (jobs.success) {
        const out = JobAnswers.safeParse(answer.output);
        if (!out.success || out.data.jobs.length !== jobs.data.jobs.length) {
          return fail("invalid", `${name} didn't answer each of its ${jobs.data.jobs.length} jobs in order`);
        }
        for (const [i, a] of out.data.jobs.entries()) {
          const said = ThreadError.safeParse(a);
          if (said.success && ThreadSaid.safeParse(said.data.error).success) {
            const kind = ThreadSaid.parse(said.data.error);
            if (kind.kind === "rate_limited") {
              deps.gates.shutFor(at, kind.retry_after_ms);
              shut = true;
            }
            continue;
          }
          const why = t.output(a);
          if (why) return fail("invalid", `job ${i} of ${name}'s output doesn't fit: ${why}`);
        }
      } else {
        const why = t.output(answer.output);
        if (why) return fail("invalid", `${name}'s output doesn't fit: ${why}`);
      }
      if (!shut) deps.gates.answered(at);
      return answer.output;
    },
  };
}
export type Tools = ReturnType<typeof createTools>;
