// The orb page's thread functions (9.3 C4): which threads can detach,
// the attach/detach bodies, and the row text. Every orb is made by exactly
// one network thread, fixed for life (docs/concepts/orb.mdx:12).
export type Attachment = {
  id: number;
  name: string;
  release_hash: string;
  role: "network" | "extension";
  state: "attached" | "detached";
};

/**
 * Only an attached extension can detach: a network thread is fixed for the
 * orb's life (orb.mdx:12) and the host refuses its detach 409 ("a network
 * thread is fixed for the orb's life", orbs.ts:187) — so the screen shows no
 * button for it rather than a button that always fails.
 */
export function detachable(t: Attachment): boolean {
  return t.role === "extension" && t.state === "attached";
}

/** Detach posts the attachment id (orbs.ts:182, server.ts:501). */
export function detachPath(orbId: number, attachmentId: number): string {
  return `/orbs/${orbId}/threads/${attachmentId}`;
}

/** Attach posts the thread's workspace name (server.ts:72). */
export function attachBody(thread: string): { thread: string } {
  return { thread };
}

/** The row text: the thread, its role, and its state. */
export function threadLine(t: Attachment): string {
  return `${t.name} · ${t.role} · ${t.state}`;
}
