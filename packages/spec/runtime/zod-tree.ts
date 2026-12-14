// Rebuilds a zod schema tree, node by node. The converter (zod-from-json-schema) turns a JSON Schema into zod,
// but one thing the spec needs isn't in the JSON: an `x-strip` object strips its unknown keys. `mapZod` lets a
// rule see every node and put its change where the node is, with the rest of the tree as it was. By itself it
// changes nothing.
import { z } from "zod";

export type Def = { type: string; [key: string]: unknown };
type Internal = z.ZodType & { _zod: { def: Def }; clone(def: Def): z.ZodType };

export const defOf = (node: z.ZodType): Def => (node as Internal)._zod.def;

/** The same node with some of its definition changed. Checks, shape and description are kept. */
export const cloneWith = (node: z.ZodType, change: Partial<Def>): z.ZodType => (node as Internal).clone({ ...defOf(node), ...change });

/** Maps every node, children first, then `visit` with the rebuilt node. A node shared by two parents is mapped once. */
export function mapZod(root: z.ZodType, visit: (node: z.ZodType) => z.ZodType): z.ZodType {
  const done = new Map<z.ZodType, z.ZodType>();
  const go = (node: z.ZodType): z.ZodType => {
    const known = done.get(node);
    if (known) return known;
    const def = defOf(node);
    if (def.type === "lazy") {
      // A cycle runs through a lazy node, so the wrapper is recorded before what it wraps is mapped.
      const getter = def.getter as () => z.ZodType;
      const wrapper = z.lazy(() => go(getter()));
      done.set(node, wrapper);
      return wrapper;
    }
    const out = visit(rebuild(node, def, go));
    done.set(node, out);
    return out;
  };
  return go(root);
}

function rebuild(node: z.ZodType, def: Def, go: (n: z.ZodType) => z.ZodType): z.ZodType {
  switch (def.type) {
    case "object": {
      // A catch-all is a schema too: an object whose other keys take a schema (a partial record) keeps it there.
      const shape = Object.fromEntries(Object.entries(def.shape as Record<string, z.ZodType>).map(([k, v]) => [k, go(v)]));
      const catchall = def.catchall ? go(def.catchall as z.ZodType) : def.catchall;
      return cloneWith(node, { shape, catchall });
    }
    case "array": return cloneWith(node, { element: go(def.element as z.ZodType) });
    case "union": return cloneWith(node, { options: (def.options as z.ZodType[]).map(go) });
    case "intersection": return cloneWith(node, { left: go(def.left as z.ZodType), right: go(def.right as z.ZodType) });
    case "record": return cloneWith(node, { keyType: go(def.keyType as z.ZodType), valueType: go(def.valueType as z.ZodType) });
    case "tuple": return cloneWith(node, { items: (def.items as z.ZodType[]).map(go), rest: def.rest ? go(def.rest as z.ZodType) : def.rest });
    case "pipe": return cloneWith(node, { in: go(def.in as z.ZodType), out: go(def.out as z.ZodType) });
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
      return cloneWith(node, { innerType: go(def.innerType as z.ZodType) });
    default:
      return node;
  }
}
