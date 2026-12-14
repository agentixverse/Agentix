/**
 * Fail points: named spots in the code that a test can switch to crash, error or delay, so the moments between two writes can be tested. Off, they do nothing.
 *
 * Owns:    —
 * Offers:  failPoint, setFailPoints, FailPointError
 * Asks:    AGENTIX_FAIL_POINTS, read once, the first time a fail point is reached
 * Was:     — (TiKV's fail-rs: fail_point!("name") in the code, FAILPOINTS="name=action" from the test)
 * Spec:    context/build-plan.md (step 0.5)
 * Status:  built
 * Note:    nothing in the product sets AGENTIX_FAIL_POINTS; only tests do
 */

import { BrokenRule } from "./broken";

export class FailPointError extends Error {}

type Action = { kind: "broken" } | { kind: "crash" } | { kind: "error"; message: string } | { kind: "delay"; ms: number };

let points: Map<string, Action> | null = null;

/**
 * "name=action;name=action", where action is crash, error(message), delay(ms) or off.
 * crash is a real kill: the process gets SIGKILL, so nothing after it runs and nothing is flushed.
 */
export function setFailPoints(spec: string) {
  const next = new Map<string, Action>();
  for (const part of spec.split(";").map((p) => p.trim()).filter(Boolean)) {
    const [name, action] = part.split("=").map((s) => s.trim());
    if (!name || !action) throw new Error(`fail point "${part}" isn't name=action`);
    const error = /^error\((.*)\)$/.exec(action);
    const delay = /^delay\((\d+)\)$/.exec(action);
    if (action === "off") continue;
    if (action === "crash") next.set(name, { kind: "crash" });
    else if (action === "broken") next.set(name, { kind: "broken" });
    else if (error) next.set(name, { kind: "error", message: error[1] || name });
    else if (delay) next.set(name, { kind: "delay", ms: Number(delay[1]) });
    else throw new Error(`fail point ${name}: no action called ${action}`);
  }
  points = next;
}

/** The same, for code that may wait: a delay here holds up nothing else. */
export async function failPause(name: string): Promise<void> {
  if (points === null) setFailPoints(process.env.AGENTIX_FAIL_POINTS ?? "");
  const action = points?.get(name);
  if (action?.kind === "delay") await Bun.sleep(action.ms);
}

/** Does nothing unless a test switched this name on. */
export function failPoint(name: string): void {
  if (points === null) setFailPoints(process.env.AGENTIX_FAIL_POINTS ?? "");
  const action = points?.get(name);
  if (!action) return;
  if (action.kind === "error") throw new FailPointError(`fail point ${name}: ${action.message}`);
  if (action.kind === "broken") throw new BrokenRule(`fail point ${name}: a rule of our own broke`);
  if (action.kind === "delay") return Bun.sleepSync(action.ms);
  process.kill(process.pid, "SIGKILL");
  throw new FailPointError(`fail point ${name}: the kill didn't land`);
}
