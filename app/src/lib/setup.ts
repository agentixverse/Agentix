import type { AgentixInputSpec, AgentixNode, AgentixRoomSpec, AgentixStrategyFile, PaperOrb, ThreadStatus } from "../types";

/**
 * The strategy's setup (docs/reference/composer/uses-inputs-rooms.mdx): `uses` (connectors), `inputs` (values the
 * steps read by name) and `rooms` (streams they listen to). One reading of it for the Setup card on the tree and the
 * Details summary, and the edits both make. Items are keyed "uses/main", "inputs/pair", "rooms/bars".
 */

export type Section = "uses" | "inputs" | "rooms";
export type SetupItem = { key: string; section: Section; name: string; says: string };

export const SECTION_WORDS: Record<Section, { title: string; one: string; hint: string }> = {
  uses: { title: "Connectors", one: "connector", hint: "What this strategy can talk to. An orb handle trades through an account on that market; a thread handle reaches a tool or data thread." },
  inputs: { title: "Inputs", one: "input", hint: "Values the steps read by name. Fixed ones change only with a new version; deploy ones can be set each time you deploy." },
  rooms: { title: "Rooms", one: "room", hint: "Streams the steps listen to, like price bars. Each comes from a connector and keeps its newest items." },
};

export const inputType = (s: AgentixInputSpec) => String((s.schema as { type?: string }).type ?? "value");

/** A short, plain reading of a value: pairs as BASE/QUOTE, numbers as they are. */
export function shortValue(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x).split(":").pop()!.toUpperCase()).join("/");
  if (v === undefined) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
}

export function roomWords(r: AgentixRoomSpec): string {
  const bar = /bar\.(\w+)$/.exec(r.room);
  const what = bar ? `${bar[1]} bars` : r.room;
  const of = r.assets?.length ? ` of ${r.assets.map((a) => (typeof a === "string" ? a : shortValue(a))).join("/")}` : "";
  return `${what}${of} from ${r.from}`;
}

export function setupItems(file: AgentixStrategyFile, orbs: PaperOrb[]): Record<Section, SetupItem[]> {
  const uses = Object.entries(file.uses ?? {}).map(([h, c]) => {
    let says: string;
    if ("orb" in c) {
      const on = orbs.filter((o) => o.thread === c.orb);
      says = on.length === 1 ? on[0]!.name : on.length ? `${on.length} orbs on ${c.orb}` : `${c.orb} (no orb yet)`;
    } else says = c.thread;
    return { key: `uses/${h}`, section: "uses" as const, name: h, says };
  });
  const inputs = Object.entries(file.inputs ?? {}).map(([k, spec]) => ({
    key: `inputs/${k}`,
    section: "inputs" as const,
    name: k,
    says: spec.default !== undefined && !(Array.isArray(spec.default) && spec.default.length === 0) ? shortValue(spec.default) : spec.by === "deploy" ? "set at deploy" : "not set",
  }));
  const rooms = Object.entries(file.rooms ?? {}).map(([k, r]) => ({ key: `rooms/${k}`, section: "rooms" as const, name: k, says: roomWords(r) }));
  return { uses, inputs, rooms };
}

export function freshName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}_${i}`)) return `${base}_${i}`;
}

export function rekey<T>(obj: Record<string, T>, from: string, to: string): Record<string, T> {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k === from ? to : k, v]));
}

const targetOf = (c: { orb: string } | { thread: string }) => ("orb" in c ? c.orb : c.thread);

/** A new item in a section, with sensible first values; returns the file and the new item's key (to open it). */
export function addItem(file: AgentixStrategyFile, section: Section, threads: ThreadStatus[], orbs: PaperOrb[]): { file: AgentixStrategyFile; key: string } | null {
  const uses = file.uses ?? {};
  const inputs = file.inputs ?? {};
  const rooms = file.rooms ?? {};
  if (section === "uses") {
    const markets = threads.filter((t) => t.kind === "network");
    const others = threads.filter((t) => t.kind !== "network");
    // the first connector is an orb you have (somewhere for orders to go); then the threads not yet connected
    const orbMarket = markets.find((m) => orbs.some((o) => o.thread === m.name));
    const hasOrb = Object.values(uses).some((c) => "orb" in c);
    const t = (!hasOrb ? orbMarket : undefined) ?? others.find((x) => !Object.values(uses).some((c) => "thread" in c && c.thread === x.name)) ?? orbMarket;
    if (!t) return null;
    const name = freshName(t.kind === "network" ? "main" : t.name.replace(/[^a-z0-9_]/g, "_"), Object.keys(uses));
    return { file: { ...file, uses: { ...uses, [name]: t.kind === "network" ? { orb: t.name } : { thread: t.name } } }, key: `uses/${name}` };
  }
  const assetInputs = Object.entries(inputs).filter(([, s]) => inputType(s) === "assets").map(([k]) => k);
  if (section === "inputs") {
    const name = freshName(assetInputs.length ? "value" : "pair", Object.keys(inputs));
    const spec: AgentixInputSpec = name === "pair" ? { schema: { type: "assets", mode: "spot" }, by: "fixed", default: [] } : { schema: { type: "number" }, by: "fixed", default: 0 };
    return { file: { ...file, inputs: { ...inputs, [name]: spec } }, key: `inputs/${name}` };
  }
  const from = Object.entries(uses).find(([, c]) => "orb" in c)?.[0] ?? Object.keys(uses)[0];
  if (!from) return null;
  const offered = threads.find((t) => t.name === targetOf(uses[from]!))?.rooms ?? [];
  const room = offered.find((r) => r.endsWith(".bar.1h")) ?? offered[0] ?? "";
  const spec: AgentixRoomSpec = { from, room, last: 100, wake: "each", ...(room.includes("{assets}") && assetInputs[0] ? { assets: [assetInputs[0]] } : {}) };
  const name = freshName(room.includes(".bar.") ? "bars" : "room", Object.keys(rooms));
  return { file: { ...file, rooms: { ...rooms, [name]: spec } }, key: `rooms/${name}` };
}

/** Rename an item in place; any name the steps use is not rewritten (the check then says where it's missing). */
export function renameItem(file: AgentixStrategyFile, section: Section, from: string, to: string): AgentixStrategyFile {
  const obj = (file[section] ?? {}) as Record<string, unknown>;
  return { ...file, [section]: rekey(obj, from, to) };
}

export function removeItem(file: AgentixStrategyFile, section: Section, name: string): AgentixStrategyFile {
  const obj = { ...((file[section] ?? {}) as Record<string, unknown>) };
  delete obj[name];
  return { ...file, [section]: obj };
}

/**
 * The steps that read a name: a connector as `main.…` in a tool or expression, an input or room as a bare name.
 * A text search over each step's own fields (not its children), so it is a guide, not a proof.
 */
export function readBy(tree: AgentixNode, section: Section, name: string): { id: string; title: string }[] {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = section === "uses" ? new RegExp(`(?<![\\w.])${esc}\\.`) : new RegExp(`(?<![\\w.])${esc}(?![\\w])`);
  const out: { id: string; title: string }[] = [];
  const walk = (n: AgentixNode) => {
    const own: Record<string, unknown> = { ...n };
    delete own.children;
    delete own.then;
    delete own.else;
    delete own.id;
    delete own.title;
    if (re.test(JSON.stringify(own))) out.push({ id: n.id, title: n.title || n.id.replace(/[_-]+/g, " ") });
    const kids = n.kind === "if" ? [...n.then, ...(n.else ?? [])] : "children" in n ? n.children : [];
    kids.forEach(walk);
  };
  walk(tree);
  return out;
}
