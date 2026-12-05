// The Threads screen's reading of a release: its listed name, its category, its state in this sector, and the
// README Agentix writes for a thread that ships none. Pure, so the screen and its tests share one source.
// Spec: docs/reference/app/screens.mdx ("Threads") and docs/reference/threads/release.mdx ("Fields").

import { capabilityLines, keyHolder, versionOlder, type PublicRelease } from "./install";

/** The categories a manifest may list (manifest.schema.json `categories`), in the order the screen shows them. */
export const CATEGORY_LABELS: Record<string, string> = {
  exchange: "Exchanges",
  broker: "Brokers",
  chain: "Chains",
  "market-data": "Market data",
  indicators: "Indicators",
  news: "News",
  research: "Research",
};

/** Its name as people read it: `display_name`, else the id. */
export function displayName(r: Pick<PublicRelease, "name" | "display_name">): string {
  return r.display_name?.trim() || r.name;
}

/** Its one line: `description`, else the first thing it can do, else what kind of thread it is. */
export function oneLine(r: PublicRelease): string {
  if (r.description?.trim()) return r.description.trim();
  const first = capabilityLines(r.capabilities)[0];
  if (first) return first;
  return r.kind === "network" ? "A network thread: it makes orbs." : "A data thread: it supplies data.";
}

/** Its first category's label, or "Other". */
export function categoryOf(r: Pick<PublicRelease, "categories">): string {
  const c = r.categories?.[0];
  return (c && CATEGORY_LABELS[c]) || "Other";
}

/** Rows grouped by their first category, in the screen's category order, "Other" last; names sorted within. */
export function groupByCategory<T extends { release: PublicRelease }>(rows: T[]): { label: string; rows: T[] }[] {
  const order = [...Object.values(CATEGORY_LABELS), "Other"];
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const label = categoryOf(row.release);
    groups.set(label, [...(groups.get(label) ?? []), row]);
  }
  return order
    .filter((label) => groups.has(label))
    .map((label) => ({
      label,
      rows: groups.get(label)!.sort((a, b) => displayName(a.release).localeCompare(displayName(b.release))),
    }));
}

/** Whether a row matches the search box: its id, name, description or category. */
export function matches(r: PublicRelease, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [r.name, displayName(r), oneLine(r), categoryOf(r)].some((t) => t.toLowerCase().includes(q));
}

/**
 * The README Agentix writes for a release that ships none, from its manifest alone. Labelled as generated on
 * screen, so it is never mistaken for the author's words.
 */
export function generatedReadme(r: PublicRelease): string {
  const lines = capabilityLines(r.capabilities);
  const out = [`# ${displayName(r)}`, "", oneLine(r), ""];
  out.push("## What it does with your account", "", r.account ?? (r.kind === "network" ? "It declares no account sentence." : "Nothing: it is a data thread, and moves no money."), "");
  if (lines.length) out.push("## What it can do", "", ...lines.map((l) => `- ${l}`), "");
  if (r.tools?.length) out.push("## Tools", "", `${r.tools.length} tool${r.tools.length === 1 ? "" : "s"}, listed in the \"What it can do\" tab.`, "");
  out.push("## Addresses it reaches", "", ...(r.hosts.length ? r.hosts.map((h) => `- \`${h}\``) : ["None of its own."]), "");
  if (r.kind === "network") out.push("## Keys", "", keyHolder(r.custody), "");
  return out.join("\n");
}

/** A short form of a release hash, as the screen shows it. */
export const shortHash = (hash: string) => hash.slice(0, 12);

/**
 * The releases that wait for you: one `scanned` row per thread `name` — the highest semver, breaking
 * ties by highest `id` (or later array index when `id` is absent). A thread with several scanned rows
 * (rebuilt before trust) shows once, for its latest version.
 */
export function latestWaitingReleases<T extends { name: string; version: string; id?: number; hash: string; state: string }>(
  releases: readonly T[],
): T[] {
  const best = new Map<string, { item: T; index: number }>();
  releases.forEach((item, index) => {
    if (item.state !== "scanned") return;
    const prev = best.get(item.name);
    if (!prev) {
      best.set(item.name, { item, index });
      return;
    }
    if (versionOlder(prev.item.version, item.version)) {
      best.set(item.name, { item, index });
    } else if (!versionOlder(item.version, prev.item.version)) {
      // Same version: highest `id` wins, or the later row when `id` is absent.
      const wins =
        prev.item.id !== undefined && item.id !== undefined
          ? item.id > prev.item.id
          : index > prev.index;
      if (wins) best.set(item.name, { item, index });
    }
  });
  return [...best.values()].map(({ item }) => item);
}
