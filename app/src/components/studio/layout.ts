/**
 * The strategy tree, laid out flat for React Flow (9.2e, M0 spike).
 *
 * This is the one pure function over the composer's `check()` output: the
 * file's tree becomes flat nodes and edges, and the place numbers
 * (docs/reference/composer/blocks/overview.mdx rule 4) rode the same walk.
 * Numbers are never written in the file (strategy-file.mdx rule 5), so the
 * refusals the host answers (e.g. `1.4·1`) match the nodes exactly because
 * both walk the same algorithm: `if`'s children are lettered `${n}{a,b…}`,
 * `all`'s are `${n}·${i}`, everything else's are `${n}.${i}`, root `"1"`.
 * A branch (a node with no `type`) renders as a group card, which is what
 * rule 4's "group can collapse to one card" means to an editor.
 *
 * Coordinates live here and nowhere else: children line up under their
 * parent, a parent sits over the mean of its children, siblings never
 * overlap, and depth descends, which is the shape the canvas draws the same
 * way every time.
 */

export interface StrategyNode {
  id: string;
  type?: string;
  title?: string;
  children?: StrategyNode[];
  [k: string]: unknown;
}

export interface LayoutNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: {
    number: string;
    label: string;
    kind: string;
    isGroup: boolean;
    raw: StrategyNode;
  };
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
}

export interface Layout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

const X_GAP = 320;
const LEVEL_GAP = 260;
const NODE_W = 220;

interface Subtree {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  centerX: number;
}

export function layoutStrategy(file: { tree?: unknown }): Layout {
  if (!file.tree || typeof file.tree !== "object") return { nodes: [], edges: [] };
  const root = file.tree as StrategyNode;

  const childNumber = (kind: string, num: string, i: number) =>
    kind === "if" ? `${num}${String.fromCharCode(97 + i)}` : kind === "all" ? `${num}·${i + 1}` : `${num}.${i + 1}`;

  const walk = (n: StrategyNode, num: string, depth: number): Subtree => {
    const kids = Array.isArray(n.children) ? n.children : [];
    const isGroup = n.type === undefined;
    const kind = n.type ?? "group";
    const mine: LayoutNode = {
      id: n.id,
      type: "strategy",
      position: { x: NODE_W / 2, y: depth * LEVEL_GAP },
      data: { number: num, label: n.title ?? n.id, kind, isGroup, raw: n },
    };

    if (!kids.length) {
      return { nodes: [mine], edges: [], width: NODE_W, centerX: NODE_W / 2 };
    }

    const childSubs = kids.map((c, i) => ({ c, sub: walk(c, childNumber(kind, num, i), depth + 1) }));
    const edges: LayoutEdge[] = childSubs.map(({ c }) => ({ id: `${n.id}->${c.id}`, source: n.id, target: c.id }));
    for (const { sub } of childSubs) edges.push(...sub.edges);

    // Place child frames side by side; the parent then sits over their centers' mean.
    let cursor = 0;
    const offsets: number[] = [];
    for (const { sub } of childSubs) {
      offsets.push(cursor);
      cursor += sub.width + X_GAP;
    }
    const totalWidth = childSubs.reduce((acc, _, i) => acc + childSubs[i].sub.width + X_GAP, 0) - X_GAP;
    const centers = childSubs.map(({ sub }, i) => offsets[i] + sub.centerX);
    // shift everything first so the root is centered on the mean
    const mean = centers.reduce((a, b) => a + b, 0) / centers.length;
    const centerX = totalWidth / 2;
    const shift = centerX - mean;
    childSubs.forEach(({ sub }, i) => {
      for (const nd of sub.nodes) nd.position.x += offsets[i] + shift;
    });
    mine.position.x = centerX;
    const nodes = [mine, ...childSubs.flatMap(({ sub }) => sub.nodes)];
    return { nodes, edges, width: totalWidth, centerX: totalWidth / 2 };
  };

  const { nodes, edges } = walk(root, "1", 0);
  return { nodes, edges };
}
