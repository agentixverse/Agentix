/**
 * One bar of the sample strategy in strategy.json, end to end, with the real parts wherever they exist.
 *
 *   bun run context/samples/rotation/run.ts        (from the repo root, so Bun loads .env and its GO)
 *
 * Real:      unist-util-select for every selector; our reflex, cel_wasm, for every formula on bars;
 *            cel-go v0.33.2 (treecel/) for every formula that reads the tree; JSON Patch, all or none.
 * Made up:   the bars (seeded, so every run is the same), ETH already being held, the agent's pick of
 *            `budget`, and the door, which here refuses NEAR as below a venue minimum to show the slot passing on.
 * Spec:      docs/concepts/composer.mdx
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { selectAll } from "unist-util-select";
import { load, wasmFile, type Bar } from "../../../packages/tradespace/src/strategy/reflex/cel_wasm/load";

const HERE = import.meta.dir;
type Node = { type: string; name: string; children?: Node[]; [field: string]: unknown };
const tree: Node = JSON.parse(readFileSync(join(HERE, "strategy.json"), "utf8"));
const say = (s = "") => console.log(s);
const head = (s: string) => say(`\n── ${s} ${"─".repeat(Math.max(0, 70 - s.length))}`);

// ── 1. Selectors find nodes ─────────────────────────────────────────────────────
head("1. Selectors find nodes (unist-util-select)");
for (const s of ["entry", "cluster[name=majors] > exit", "cluster[mode=spot] probe", "cluster:has(condition)", "select[max=\"2\"]"]) {
  say(`  ${s.padEnd(30)} → ${selectAll(s, tree as never).map((n) => (n as unknown as Node).name).join(", ") || "nothing"}`);
}

// ── 2. Edits by selector: one patch per match, checked, all or none ────────────
head("2. An edit by selector is many patches, applied all or none");
type Patch = { op: "replace"; path: string; value: unknown };
const pathOf = (target: Node): string => {
  const walk = (n: Node, at: string): string | null => {
    if (n === target) return at;
    for (const c of n.children ?? []) {
      const found = walk(c, `${at}/${c.name}`);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(tree, "")!;
};
/** Our addresses read by name, as /majors/buy/stop; JSON Pointer reads by index, so this turns one into the other. */
const pointerOf = (address: string) => {
  let n: Node = tree;
  const parts: string[] = [];
  for (const name of address.split("/").filter(Boolean)) {
    const i = (n.children ?? []).findIndex((c) => c.name === name);
    if (i < 0) {
      parts.push(name);
      continue;
    }
    parts.push("children", String(i));
    n = n.children![i]!;
  }
  return "/" + parts.join("/");
};
const RULES: Record<string, (v: unknown) => string | null> = {
  stop: (v) => (typeof v === "object" && v !== null && "formula" in v ? null : "a stop is a formula"),
  max: (v) => (Number.isInteger(v) && (v as number) >= 0 ? null : "max is a whole number, 0 or more"),
};
function bySelector(selector: string, field: string, value: unknown): Patch[] {
  return selectAll(selector, tree as never).map((n) => ({ op: "replace", path: `${pathOf(n as unknown as Node)}/${field}`, value }));
}
function applyAll(patches: Patch[]): string {
  const refused = patches.flatMap((p) => {
    const why = RULES[p.path.split("/").at(-1)!]?.(p.value) ?? null;
    return why ? [`${p.path}: ${why}`] : [];
  });
  if (refused.length) return `refused, nothing changed: ${refused.join("; ")}`;
  for (const p of patches) {
    const parts = pointerOf(p.path).split("/").slice(1);
    let at: Record<string, unknown> = tree as never;
    for (const k of parts.slice(0, -1)) at = at[k] as Record<string, unknown>;
    at[parts.at(-1)!] = p.value;
  }
  return `applied ${patches.length}`;
}
const wider = bySelector("entry[name]", "stop", { formula: "close(0) - stop_atr * atr(14)" });
say(`  every entry's stop → ${JSON.stringify(wider)}`);
say(`  ${applyAll(wider)}`);
const bad = [...bySelector("select", "max", 3), ...bySelector("select", "max", -1)];
say(`  max 3 and max -1 in one edit → ${applyAll(bad)}`);
say(`  best-two's max is still ${(selectAll("select", tree as never)[0] as unknown as Node).max}`);

// ── 3. Bars: made up, the same every run ───────────────────────────────────────
const cluster = selectAll("cluster", tree as never)[0] as unknown as Node;
const lists = cluster.lists as string[][];
const coin = (l: string[]) => l[0]!.split(":")[1]!;
function barsFor(i: number): Bar[] {
  let seed = 7919 * (i + 1);
  const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const drift = [0.004, 0.006, -0.002, 0.001, -0.004, 0.005, 0.003, 0.0, 0.002, 0.007, -0.001, 0.0035][i]!;
  const spike = [true, true, false, true, false, true, true, false, true, true, false, true][i]!;
  const bars: Bar[] = [];
  let price = 100;
  for (let t = 0; t < 80; t++) {
    const open = price;
    price = price * (1 + drift + (rand() - 0.5) * 0.01);
    const high = Math.max(open, price) * 1.003;
    const low = Math.min(open, price) * 0.997;
    const volume = 1000 * (1 + rand() * 0.2) * (t === 79 && spike ? 2 : 1);
    bars.push([t * 3_600_000, open, high, low, price, volume]);
  }
  return bars;
}

// ── 4. Every formula on bars, through the real reflex ──────────────────────────
const cel = await load(readFileSync(wasmFile));
const values = { budget: 100, stop_atr: 2 }; // budget is a range: here the agent picked 100, and that pick is journaled
/** The checker puts named values into a formula before it runs (putValues in checker.go); this does the same, as text. */
const withValues = (f: string) => Object.entries(values).reduce((s, [k, v]) => s.replace(new RegExp(`\\b${k}\\b`, "g"), String(v)), f);
const formula = (n: Node, field: string) => ((n[field] as { formula: string }).formula);
const kids = (type: string) => (cluster.children ?? []).filter((c) => c.type === type);
const [probe, condition, entry, exit] = [kids("probe")[0]!, kids("condition")[0]!, kids("entry")[0]!, kids("exit")[0]!];
const select = selectAll("select", tree as never)[0] as unknown as Node;

const HELD = new Set(["ETH"]); // made up: ETH was bought earlier, and is still open
const instances = lists.map((list, i) => {
  const bars = barsFor(i);
  const run = (kind: "probe" | "condition" | "stop", f: string) => {
    const a = cel.evaluate(kind, withValues(f), bars);
    if (a.unknown) throw new Error(`${coin(list)} ${f}: ${a.unknown}`);
    return a.value as number | boolean;
  };
  return {
    list,
    coin: coin(list),
    open: HELD.has(coin(list)),
    fired: run("probe", formula(probe, "code")) as boolean,
    passes: run("condition", formula(condition, "code")) as boolean,
    exitFires: run("probe", formula(exit, "when")) as boolean,
    score: run("stop", formula(select, "by")) as number,
    qty: run("stop", (entry.trade as { spot: { qty: { formula: string } } }).spot.qty.formula) as number,
    stop: run("stop", formula(entry, "stop")) as number,
  };
});

// ── 5. Formulas that read the tree, through real cel-go ────────────────────────
const treecel = join(HERE, "treecel", "treecel");
if (!existsSync(treecel)) {
  const go = process.env.GO ?? "go";
  const built = Bun.spawnSync([go, "build", "-o", "treecel", "."], { cwd: join(HERE, "treecel"), env: { ...process.env, GOFLAGS: "-mod=mod", GOPROXY: "off" } });
  if (built.exitCode !== 0) throw new Error(`treecel didn't build: ${built.stderr.toString()}`);
}
type Case = { expr: string; parent?: unknown; self?: unknown };
const ask = (cases: Case[]): { expr: string; value?: unknown; error?: string }[] =>
  JSON.parse(Bun.spawnSync([treecel], { stdin: Buffer.from(JSON.stringify({ root: celView(tree), cases: cases.map((c) => ({ parent: {}, self: {}, ...c })) })) }).stdout.toString());
/** What CEL sees of a node: its fields, its children as a list, and each child by name too. */
function celView(n: Node): Record<string, unknown> {
  const { children, ...fields } = n;
  const view: Record<string, unknown> = { ...fields };
  if (children) {
    view.children = children.map(celView);
    for (const c of children) view[c.name] = celView(c);
  }
  return view;
}
head("3. A formula reads the tree by place (cel-go v0.33.2)");
for (const r of ask([
  { expr: "root.majors.lane" },
  { expr: "root.majors.buy.stop.formula" },
  { expr: 'root.majors.children.filter(b, b.type == "entry").size()' },
  { expr: "root.majors.lists.size()" },
  { expr: 'root.children.exists(n, n.type == "select" && n.max == 2)' },
  { expr: "parent.lane", parent: celView(cluster) },
])) say(`  ${r.expr.padEnd(58)} = ${JSON.stringify(r.value ?? r.error)}`);

// An entry's `when`, left out, is: a probe in its cluster fired, and every condition passes.
// It runs as CEL over the cluster as this instance sees it: each block with its facts for this list.
const DEFAULT_WHEN = 'parent.children.exists(b, b.type == "probe" && b.fired) && parent.children.all(b, b.type != "condition" || b.passes)';
const wants = ask(
  instances.map((x) => ({
    expr: DEFAULT_WHEN,
    parent: { ...celView(cluster), children: [{ type: "probe", fired: x.fired }, { type: "condition", passes: x.passes }, { type: "entry" }, { type: "exit" }] },
  }))
).map((r) => r.value === true);
const live = instances.map((x, i) => ({ ...x, wants: !x.open && wants[i]! }));

head("4. One bar: every coin, every block (formulas on bars run in our reflex)");
say("  coin   held  trend  volume  wants  by (20-bar change)  qty (100 USDT)  stop");
for (const x of live) {
  say(`  ${x.coin.padEnd(6)} ${(x.open ? "yes" : "").padEnd(5)} ${String(x.fired).padEnd(6)} ${String(x.passes).padEnd(7)} ${String(x.wants).padEnd(6)} ${x.score.toFixed(4).padStart(10)}          ${x.qty.toFixed(4).padStart(8)}      ${x.stop.toFixed(2)}`);
}
for (const x of live.filter((x) => x.open && x.exitFires)) say(`  exit lost-trend fires for ${x.coin}: it closes, and no select holds a close back`);

// ── 6. The select: of, where, by, max ──────────────────────────────────────────
head("5. select best-two: of entry · where self.wants · by close(0)/close(20)-1 · max 2");
const where = ask(live.map((x) => ({ expr: formula(select, "where"), self: { wants: x.wants } }))).map((r) => r.value === true);
const inRunning = live.map((x, i) => ({ ...x, i })).filter((x) => where[x.i]);
// The host orders them: highest first, then tree order (one entry here), then list order. cel-go's sortBy isn't stable.
const ordered = [...inRunning].sort((a, b) => b.score - a.score || a.i - b.i);
const held = live.filter((x) => x.open).length;
const room = Math.max(0, (select.max as number) - held);
say(`  candidates: ${selectAll(select.of as string, tree as never).length} entry × ${lists.length} lists = ${lists.length}`);
say(`  where:      ${inRunning.map((x) => x.coin).join(", ")}`);
say(`  by:         ${ordered.map((x) => `${x.coin} ${x.score.toFixed(4)}`).join(" · ")}`);
say(`  held:       ${held} (${[...HELD].join(", ")})   room: ${select.max} − ${held} = ${room}`);

// ── 7. The door, one at a time; a refusal passes the slot on ───────────────────
head("6. The door, in that order (made up here: it refuses NEAR)");
const doorSays = (c: string) => (c === "NEAR" ? "below the venue's minimum" : null);
let left = room;
for (const x of ordered) {
  if (left === 0) {
    say(`  ${x.coin.padEnd(6)} not tried: best-two has no room`);
    continue;
  }
  const no = doorSays(x.coin);
  if (no) {
    say(`  ${x.coin.padEnd(6)} refused: ${no}. The next in line takes its place`);
    continue;
  }
  left--;
  say(`  ${x.coin.padEnd(6)} goes: ${JSON.stringify({ spot: { assets: x.list, side: "buy", qty: x.qty.toFixed(6), order_type: "market" } })}, stop ${x.stop.toFixed(2)}`);
}
say(`\n  held after this bar: ${held + room - left} of ${select.max}`);
