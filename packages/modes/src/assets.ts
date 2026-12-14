import { AssetList } from "@agentix/spec";
export { AssetList };

export type Place = string | { list: string; min: number; max: number };
export type Shape = readonly Place[];

const ASSET = /^[a-z0-9_-]+:[^*\s]+$/;

export class AssetsRefused extends Error {}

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

export function readAssets(mode: string, shape: Shape, list: unknown): Record<string, string | string[]> {
  if (!isList(list)) throw new AssetsRefused(`${mode} takes a list of assets, not ${typeof list}`);
  if (list.length !== shape.length) {
    throw new AssetsRefused(`${mode} takes ${shape.length} asset${shape.length === 1 ? "" : "s"}: ${shape.map(roleOf).join(", ")}. Got ${list.length}`);
  }
  return Object.fromEntries(shape.map((p, i) => [roleOf(p), typeof p === "string" ? oneAsset(p, list[i]) : someAssets(p, list[i])]));
}

export const assetsKey = (list: AssetList) => JSON.stringify(list);
export const fromKey = (key: string): AssetList => AssetList.parse(JSON.parse(key));
export const sameAssets = (a: AssetList, b: AssetList) => assetsKey(a) === assetsKey(b);

const flat = (list: AssetList): string[] => list.map((x) => (typeof x === "string" ? x : flat(x).join("+")));

export const assetsPath = (list: AssetList) => flat(list).map(encodeURIComponent).join("/");

export const assetsSubject = (list: AssetList) =>
  flat(list)
    .map((a) => a.replaceAll("%", "%25").replaceAll("-", "%2D").replaceAll(".", "%2E").replaceAll("*", "%2A"))
    .join("-");

export const assetsText = (list: AssetList) => flat(list).join(" / ");
