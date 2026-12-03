import type { Manifest } from "./manifest";

export type ScanReport = { flags: string[]; checked: string[]; not_checked: string[]; skipped?: string[] };

// Says what it looked at and what it didn't: a scan that claims more than it did is how a
// "scanned" badge starts lying. The checks listed under not_checked come with the store.
// What a release shows and never runs: its README, CHANGELOG and icon (release.mdx, "Fields"). The app renders
// the markdown without scripts or remote images, and shows the icon as an image, which can't run or fetch anything,
// so a link in a README or the SVG namespace in an icon is not an address the thread reaches.
export const SHOWN_ONLY = /\.(md|svg|png)$/i;

export function scan(manifest: Manifest, files: Record<string, string>): ScanReport {
  const flags: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (SHOWN_ONLY.test(path)) continue;
    if (/\beval\s*\(/.test(text)) flags.push(`${path}: eval`);
    if (/\bnew\s+Function\s*\(/.test(text)) flags.push(`${path}: new Function`);
    if (/\bimport\s*\(/.test(text)) flags.push(`${path}: dynamic import`);
    for (const m of text.matchAll(/\b(https?|wss?):\/\/[a-zA-Z0-9.-]+(?::\d+)?/g)) {
      // A WebSocket is its origin's, as wss:// is https://.
      const origin = new URL(m[0].replace(/^ws/, "http")).origin;
      if (!manifest.hosts.includes(origin)) flags.push(`${path}: undeclared address ${origin}`);
    }
  }
  flags.push(...addressWarnings(manifest));
  return {
    flags: [...new Set(flags)],
    checked: ["eval", "new Function", "dynamic import", "addresses in the code against the manifest", "what each declared address means for you"],
    // Not code, so not scanned: shown only, as text without scripts and as an image (SHOWN_ONLY).
    ...(Object.keys(files).some((p) => SHOWN_ONLY.test(p)) ? { skipped: Object.keys(files).filter((p) => SHOWN_ONLY.test(p)) } : {}),
    not_checked: ["dependencies against known-bad lists", "obfuscated code", "remote scripts in the UI", "addresses a thread builds while it runs: nothing stops one reaching any public address"],
  };
}

const LOCAL = [/^localhost$/, /\.local$/, /^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^\[(::1|f[cd]|fe[89ab])/];
const isLocal = (name: string) => LOCAL.some((r) => r.test(name));
const isRawIp = (name: string) => /^\d+\.\d+\.\d+\.\d+$/.test(name) || name.startsWith("[");

/** Each of these makes a release wait for you. They say what an address means, and refuse nothing. */
function addressWarnings(manifest: Manifest): string[] {
  return manifest.hosts.flatMap((origin) => {
    const { protocol, hostname } = new URL(origin);
    if (isLocal(hostname)) return [`${origin}: this reaches something on your machine or network, and only works in dev mode`];
    const plain = protocol === "http:";
    return [
      ...(plain ? [`${origin}: data to this address isn't encrypted, and can be read or changed on the way`] : []),
      ...(plain && manifest.capabilities.credentials ? [`${origin}: your login could travel unencrypted`] : []),
      ...(isRawIp(hostname) ? [`${origin}: this address has no name, so its owner can't be checked`] : []),
    ];
  });
}
