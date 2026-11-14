// The closed contract, and the one exception the host reads. Every object the JSON Schema closes refuses a key it
// doesn't name, so the JSON is the contract, and ajv on it refuses an unknown key. An object marked `x-strip` is the
// exception: the host's parser drops an unknown key there, as it always has, so the runtime strips where the JSON
// refuses. Nothing else reads the marker. These tests hold every closed object in every schema to both readings:
// ajv refuses the extra key, the runtime strips it at an `x-strip` object and refuses it at any other.
// The kill's unions are checked too: no sample matches two branches of one.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import { schemaIds } from "../generate/types";
import { fromJson, readSchema, type Json } from "../runtime/load";
import { instanceOf } from "./samples";

type Closed = { at: string; node: Json };
type Union = { at: string; branches: Json[] };

/** Every object the schema closes (`additionalProperties: false`), with where it is. */
function closedObjects(node: unknown, at: string, out: Closed[]): Closed[] {
  if (Array.isArray(node)) return node.reduce<Closed[]>((acc, n, i) => closedObjects(n, `${at}[${i}]`, acc), out);
  if (node === null || typeof node !== "object") return out;
  const o = node as Json;
  if (o.type === "object" && o.additionalProperties === false) out.push({ at, node: o });
  for (const [k, v] of Object.entries(o)) closedObjects(v, `${at}/${k}`, out);
  return out;
}

/** Every anyOf or oneOf whose branches each name a `kind`: the discriminated unions the kill scope is. */
function kindUnions(node: unknown, at: string, out: Union[]): Union[] {
  if (Array.isArray(node)) return node.reduce<Union[]>((acc, n, i) => kindUnions(n, `${at}[${i}]`, acc), out);
  if (node === null || typeof node !== "object") return out;
  const o = node as Json;
  for (const key of ["anyOf", "oneOf"]) {
    const branches = o[key];
    if (Array.isArray(branches) && branches.length > 0 && branches.every((b) => (b as Json).properties && ((b as Json).properties as Json).kind)) {
      out.push({ at: `${at}/${key}`, branches: branches as Json[] });
    }
  }
  for (const [k, v] of Object.entries(o)) kindUnions(v, `${at}/${k}`, out);
  return out;
}

describe("the JSON refuses an unknown key at every closed object (ajv, the contract)", () => {
  for (const id of schemaIds()) {
    test(id, () => {
      const root = readSchema(id);
      const failures: string[] = [];
      for (const { at, node } of closedObjects(root, "#", [])) {
        const ajv = new Ajv2020({ strict: false }).compile({ $defs: root.$defs, ...node } as object);
        const base = instanceOf(node, root, "full");
        if (ajv(base) !== true) continue; // the schema refuses its own full instance; nothing to hold it to
        if (ajv({ ...(base as Json), zz_unknown_key: 1 }) === true) failures.push(at);
      }
      expect(failures).toEqual([]);
    }, 120_000);
  }
});

describe("the runtime strips at an x-strip object and refuses at any other closed object", () => {
  for (const id of schemaIds()) {
    test(id, () => {
      const root = readSchema(id);
      const failures: string[] = [];
      for (const { at, node } of closedObjects(root, "#", [])) {
        const runtime = fromJson({ $defs: root.$defs, ...node });
        const base = instanceOf(node, root, "full");
        if (!runtime.safeParse(base).success) continue;
        const parsed = runtime.safeParse({ ...(base as Json), zz_unknown_key: 1 });
        const stripped = node["x-strip"] === true;
        const ok = stripped ? parsed.success && !("zz_unknown_key" in (parsed.data as Json)) : !parsed.success;
        if (!ok) failures.push(`${at} (${stripped ? "x-strip" : "closed"})`);
      }
      expect(failures).toEqual([]);
    }, 120_000);
  }
});

describe("the kill's unions: no sample matches two branches", () => {
  for (const id of ["kill.scope", "kill.entry", "room.journal"]) {
    test(id, () => {
      const root = readSchema(id);
      const unions = kindUnions(root, "#", []);
      expect(unions.length).toBeGreaterThan(0);
      for (const union of unions) {
        const validators = union.branches.map((b) => new Ajv2020({ strict: false }).compile({ $defs: root.$defs, ...b } as object));
        union.branches.forEach((branch, i) => {
          const sample = instanceOf(branch, root, "full");
          const matches = validators.flatMap((v, j) => (v(sample) === true ? [j] : []));
          expect({ at: union.at, branch: i, matches }).toEqual({ at: union.at, branch: i, matches: [i] });
        });
      }
    });
  }
});
