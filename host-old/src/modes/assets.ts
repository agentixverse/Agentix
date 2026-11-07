// Assets in a list (docs/modes/assets.mdx). What a position trades is a list of asset ids, and its
// mode's shape says what each place means. Nothing reads a list except through here, and nothing
// above a thread parses a name.
import { z } from "zod";

export type AssetList = readonly (string | AssetList)[];
export const AssetList: z.ZodType<AssetList> = z.lazy(() => z.array(z.union([z.string(), AssetList])).readonly());

/** A place in a shape: one asset by its role, or a bounded list of them. */
export type Place = string | { list: string; min: number; max: number };
export type Shape = readonly Place[];

/** An asset id, as everywhere else: `type:address`. */
const ASSET = /^[a-z0-9_-]+:[^*\s]+$/;

export class AssetsRefused extends Error {}

// Each rule is one small check, and readAssets is them in order. A rule that fails says which place.
const isList = (v: unknown): v is readonly unknown[] => Array.isArray(v);
const oneAsset = (role: string, v: unknown) => {
  if (typeof v !== "string") throw new AssetsRefused(`${role} must be one asset, not ${isList(v) ? "a list" : typeof v}`);
  if (!ASSET.test(v)) throw new AssetsRefused(`${role} isn't an asset id in type:address form: ${v}`);
  return v;
};
const someAssets = (p: { list: string; min: number; max: number }, v: unknown) => {
  if (!isList(v)) throw new AssetsRefused(`${p.list} must be a list`);
  if (v.length < p.min) throw new AssetsRefused(`${p.list} needs at least ${p.min}. Got ${v.length}`);
  if (v.length > p.max) throw new AssetsRefused(`${p.list} takes at most ${p.max}. Got ${v.length}`);
  return v.map((x, i) => oneAsset(`${p.list}[${i}]`, x));
};
const roleOf = (p: Place) => (typeof p === "string" ? p : p.list);

/** Checks a list against a shape, and names its places. The only way to read one. */
export function readAssets(mode: string, shape: Shape, list: unknown): Record<string, string | string[]> {
  if (!isList(list)) throw new AssetsRefused(`${mode} takes a list of assets, not ${typeof list}`);
  if (list.length !== shape.length) throw new AssetsRefused(`${mode} takes ${shape.length} asset${shape.length === 1 ? "" : "s"}: ${shape.map(roleOf).join(", ")}. Got ${list.length}`);
  return Object.fromEntries(shape.map((p, i) => [roleOf(p), typeof p === "string" ? oneAsset(p, list[i]) : someAssets(p, list[i])]));
}

/** One list as one string, the same every time: for a key, a column or a hash. */
export const assetsKey = (list: AssetList) => JSON.stringify(list);
export const fromKey = (key: string): AssetList => AssetList.parse(JSON.parse(key));
export const sameAssets = (a: AssetList, b: AssetList) => assetsKey(a) === assetsKey(b);

const flat = (list: AssetList): string[] => list.map((x) => (typeof x === "string" ? x : flat(x).join("+")));

/** In an address, each asset is one part of the path. */
export const assetsPath = (list: AssetList) => flat(list).map(encodeURIComponent).join("/");

/** On the bus, one word: parts joined by `-`, with `%`, `-`, `.` and `*` inside a name escaped so no two lists meet. */
export const assetsSubject = (list: AssetList) =>
  flat(list)
    .map((a) => a.replaceAll("%", "%25").replaceAll("-", "%2D").replaceAll(".", "%2E").replaceAll("*", "%2A"))
    .join("-");

/** For a sentence, when nothing better is known. A thread's `display` is better. */
export const assetsText = (list: AssetList) => flat(list).join(" / ");
