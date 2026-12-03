/**
 * The install screen's reading of a release (9.2d), line by line from
 * `GET /threads` (publicRelease, server.ts:155) and the manifest behind it.
 *
 * Every line is the host's own words quoted by the docs:
 *
 *   - capabilities: "What the user sees at install" (docs/reference/threads/
 *     capabilities/*.mdx). One line per declared capability, trade's line
 *     naming each mode in plain words.
 *   - addresses: the thread "says it talks to these addresses" (hosts.mdx
 *     rule 3). Never "can only" — a thread with `hosts` uses plain fetch.
 *   - custody: "who holds the keys" (orb.mdx: "It keeps its own login, such as
 *     a Binance API key, or uses Agentix's key store").
 *   - trust/decline: releaseMachine (lifecycle/machines.ts:23); declining is
 *     final (trust.mdx rule 3).
 *   - revoke: RELEASE_REVOCABLE (machines.ts:26); the HOST enforces it too —
 *     `revokeRelease` refuses with 409 — so these predicates only decide
 *     which button the screen shows; refusal sentences stay the server's.
 */

export type PublicRelease = {
  hash: string;
  name: string;
  version: string;
  state: string;
  trusted_by: string | null;
  scan: { flags: string[]; checked: string[]; not_checked: string[]; skipped?: string[] } | null;
  kind: string;
  offline?: boolean;
  hosts: string[];
  permissions: string[];
  account: string | null;
  /** How it is listed (manifest, display only). Older rows read them absent. */
  author?: string;
  display_name?: string | null;
  description?: string | null;
  categories?: string[];
  repository?: string | null;
  license?: string | null;
  /** Its icon as a data URL, when it ships one (`GET /threads`, `GET /sectors/:id/threads`). */
  icon?: string | null;
  capabilities: Record<string, unknown>;
  custody: string | null;
  /** The rooms it publishes, by pattern. */
  publishes?: string[];
  /** Its own tools, each with the description its input schema gives. */
  tools?: { name: string; description: string | null; pure: boolean }[];
  listens?: string[];
  calls?: string[];
  panels?: string[];
  ui?: string[];
  journal_types?: string[];
  waiting?: { orb_id: number; message: string }[];
};

type CapabilityMap = Record<string, unknown>;

/** One "What the user sees at install" line per declared capability. */
export function capabilityLines(capabilities: CapabilityMap): string[] {
  const lines: string[] = [];
  const text = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
  if (capabilities.simulated === true) lines.push("Simulated: no real money");
  if (capabilities.fork === true) lines.push("Supports fork mode (paper & backtest)");
  const md = capabilities.market_data as CapabilityMap | undefined;
  if (md) {
    lines.push("Serves prices");
  }
  const data = capabilities.data as CapabilityMap | undefined;
  if (data) {
    const topics = text(data.topics) ?? text((data as CapabilityMap).name);
    lines.push(topics ? `Serves data: ${topics.join(", ")}` : "Serves data");
  }
  const instruments = capabilities.instruments as CapabilityMap | undefined;
  if (instruments) {
    const kinds = text(instruments.kinds);
    if (kinds) lines.push(`Trades ${kinds.join(", ")}`);
  }
  const trade = capabilities.trade as CapabilityMap | undefined;
  if (trade) {
    for (const mode of Object.keys(trade)) {
      const settings = (trade[mode] as CapabilityMap) ?? {};
      const orderTypes = text(settings.order_types);
      lines.push(`Places orders in ${mode}${orderTypes ? ` (${orderTypes.join(", ")})` : ""}${settings.brackets === true ? " — with brackets" : ""}`);
    }
  }
  if (capabilities.statement) lines.push("Reads your balances");
  const transfer = capabilities.transfer as CapabilityMap | undefined;
  if (transfer) {
    const assets = text(transfer.assets);
    lines.push(assets ? `Can move money out: ${assets.join(", ")}` : "Can move money out");
  }
  const sign = capabilities.sign as CapabilityMap | undefined;
  if (sign) {
    const chains = text(sign.chains);
    lines.push(chains ? `Signs with your wallet on ${chains.join(", ")}` : "Signs with your wallet");
  }
  const credentials = capabilities.credentials as CapabilityMap | undefined;
  if (credentials) {
    const kinds = text(credentials.kinds);
    if (kinds) lines.push(`Stores ${kinds.join(", ")}`);
  }
  return lines;
}

/** Compact chip for the same declaration `capabilityLines` spells out full (chips[i]
 * is the compact form of things[i], walked in the same order). */
export function capabilityChips(capabilities: CapabilityMap): string[] {
  const chips: string[] = [];
  const text = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
  const cap = (s: string) => s.replaceAll("_", " ").replace(/(^|\s)(\S)/g, (_, lead, ch) => lead + ch.toUpperCase());
  if (capabilities.simulated === true) chips.push("Simulated");
  if (capabilities.fork === true) chips.push("Fork mode");
  if (capabilities.market_data) chips.push("Prices");
  const data = capabilities.data as CapabilityMap | undefined;
  if (data) {
    const topics = text(data.topics) ?? text((data as CapabilityMap).name);
    chips.push(topics ? `Data: ${topics.join(", ")}` : "Data");
  }
  const instruments = capabilities.instruments as CapabilityMap | undefined;
  const kinds = instruments ? text(instruments.kinds) : null;
  if (kinds) chips.push(kinds.map(cap).join(", "));
  const trade = capabilities.trade as CapabilityMap | undefined;
  if (trade) {
    for (const mode of Object.keys(trade)) {
      const settings = (trade[mode] as CapabilityMap) ?? {};
      const orderTypes = text(settings.order_types);
      if (!orderTypes) {
        chips.push(cap(mode));
      } else {
        const shown = orderTypes.slice(0, 3).map(cap).join(" · ");
        const extra = orderTypes.length > 3 ? ` +${orderTypes.length - 3}` : "";
        chips.push(`${shown}${extra}`);
      }
    }
  }
  if (capabilities.statement) chips.push("Reads balances");
  const transfer = capabilities.transfer as CapabilityMap | undefined;
  if (transfer) chips.push("Moves money out");
  const sign = capabilities.sign as CapabilityMap | undefined;
  if (sign) chips.push("Signs with wallet");
  const credentials = capabilities.credentials as CapabilityMap | undefined;
  if (credentials) chips.push("Stores keys");
  return chips;
}

/** Who holds the keys (install Step "Use" / orb.mdx, "Made by one network thread"). */
export function keyHolder(custody: string | null): string {
  if (custody === "wallet") return "Agentix's key store holds your wallet's keys; the thread signs only what the door lets through.";
  if (custody === "thread") return "This thread keeps its own login (a stored secret) and can't withdraw from it.";
  return "This release declares no custody.";
}

/** Whether a release has things after the last one the user trusted. */
export function waitingLine(release: PublicRelease): string {
  switch (release.state) {
    case "scanned":
      return `${release.name} ${release.version} waits for your decision — it hasn't been trusted yet.`;
    case "revoking":
      return `Trust in ${release.name} ${release.version} is being taken away — it stays up only until what is open is closed.`;
    case "revoked":
      return `${release.name} ${release.version} is revoked — nothing new can use it, and it never runs again.`;
    case "declined":
      return `You declined ${release.name} ${release.version} — that is final.`;
    default:
      return `${release.name} ${release.version} is ${release.state}.`;
  }
}

export type InstallView = {
  name: string;
  version: string;
  state: string;
  trustedBy: string | null;
  account: string;
  things: string[];
  hosts: string[];
  keys: string;
  scan: { flagged: string[]; notChecked: string[] } | null;
  rooms: string[];
  calls: string[];
  panels: string[];
  journalTypes: string[];
  waiting: { orb_id: number; message: string }[];
};

/** The install screen's whole reading, from one publicRelease row. */
export function describeInstall(release: PublicRelease): InstallView {
  const scan = release.scan;
  return {
    name: release.name,
    version: release.version,
    state: release.state,
    trustedBy: release.trusted_by,
    account: release.account ?? `This ${release.kind} declares no account sentence.`,
    things: capabilityLines(release.capabilities),
    hosts: release.hosts,
    keys: keyHolder(release.custody),
    scan: scan
      ? { flagged: scan.flags, notChecked: scan.not_checked }
      : null,
    rooms: release.listens ?? [],
    calls: release.calls ?? [],
    panels: release.panels ?? [],
    journalTypes: release.journal_types ?? [],
    waiting: release.waiting ?? [],
  };
}
/**
 * dot-numeric version compare for the older-pin guard (versions are semver
 * triples; non-numeric segments compare as strings).
 */
export function versionOlder(a: string, b: string): boolean {
  const seg = (v: string) => v.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  const pa = seg(a);
  const pb = seg(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x < y;
    return String(x) < String(y);
  }
  return false;
}

/**
 * Why the Trust button is absent, or `null` to offer it. The host enforces the
 * same rule (`trustRelease` refuses a release that isn't `scanned` with 409,
 * and an older-than-installed one with 409 "a pin only moves forward" —
 * trust.mdx rule 4); the sentence here only decides availability, and a
 * refusal is shown verbatim on press.
 */
export function trustBlocked(release: Pick<PublicRelease, "state"> & { installedNewer?: boolean }): string | null {
  if (release.installedNewer) {
    // trustRelease refuses a pin that only moves forward (trust.mdx rule 4).
    return "A release older than the installed one can't be trusted.";
  }
  if (release.state !== "scanned") return `${release.state} is not waiting for trust.`;
  return null;
}

/** Why the Revoke button is absent, or `null` to offer it (RELEASE_REVOCABLE). */
export function revokeBlocked(release: Pick<PublicRelease, "state">): string | null {
  if (release.state === "revoked") return "The trust on this release has already been revoked.";
  if (release.state === "installed" || release.state === "superseded" || release.state === "revoking") return null;
  return `${release.state} has no trust to revoke.`;
}
