import type { Manifest } from "./manifest";

export type ScanReport = { flags: string[]; checked: string[]; not_checked: string[] };

// Says what it looked at and what it didn't: a scan that claims more than it did is how a
// "scanned" badge starts lying. The checks listed under not_checked come with the store.
export function scan(manifest: Manifest, files: Record<string, string>): ScanReport {
  const flags: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (/\beval\s*\(/.test(text)) flags.push(`${path}: eval`);
    if (/\bnew\s+Function\s*\(/.test(text)) flags.push(`${path}: new Function`);
    if (/\bimport\s*\(/.test(text)) flags.push(`${path}: dynamic import`);
    for (const m of text.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)) {
      const host = m[1]!;
      // `http://host/...` is how code addresses its HOST binding, not a place on the network.
      if (host === "host" && manifest.permissions.includes("storage")) continue;
      if (!manifest.hosts.includes(host)) flags.push(`${path}: undeclared host ${host}`);
    }
  }
  return {
    flags: [...new Set(flags)],
    checked: ["eval", "new Function", "dynamic import", "hosts against the manifest"],
    not_checked: ["dependencies against known-bad lists", "obfuscated code", "remote scripts in the UI"],
  };
}
