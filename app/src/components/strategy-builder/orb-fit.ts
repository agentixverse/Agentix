import type { Orb } from "@/types/orb";
import { primaryOrbCapability } from "./types";
import type { StrategyDoc } from "./types";

/**
 * Whether an orb can carry this strategy: the orb's network (or a thread attached to it) is the network the
 * strategy's `uses.<k>.orb` names (deployments.mdx: each `{ "orb": "<network>" }` handle binds an orb on that
 * network). One owner for the page's default orb and the Deploy dialog's list.
 */
export function orbFitsThread(o: Pick<Orb, "network"> & { threads?: { name: string; state: string }[] }, thread: string | undefined): boolean {
  return Boolean(
    thread &&
      (o.network === thread ||
        (thread.endsWith("-net") && o.network === thread.slice(0, -4)) ||
        o.threads?.some((t) => t.name === thread && t.state !== "detached")),
  );
}

export function orbsForStrategy<T extends Pick<Orb, "id" | "network"> & { threads?: { name: string; state: string }[] }>(orbs: readonly T[], doc: StrategyDoc): T[] {
  // A strategy that names its orb by id runs on that orb and no other.
  const id = primaryOrbCapability(doc)?.orbId;
  if (id !== undefined) return orbs.filter((o) => o.id === id);
  const thread = primaryOrbCapability(doc)?.thread;
  return thread ? orbs.filter((o) => orbFitsThread(o, thread)) : [...orbs];
}
