// The orb page's thread row (9.3 C4). Every orb is made by exactly one network thread, fixed for life
// (docs/concepts/orb.mdx), and it is the orb's only thread: there is nothing to attach or detach.
export type Attachment = {
  id: number;
  name: string;
  release_hash: string;
  role: "network";
  state: "attached" | "detached";
};

/** The row text: the thread, its role, and its state. */
export function threadLine(t: Attachment): string {
  return `${t.name} · ${t.role} · ${t.state}`;
}
