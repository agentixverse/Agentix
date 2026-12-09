import { thread, publish, Says } from "agentix:thread";
export { KitObject } from "agentix:thread";
import { checkBadge, isRecord, verifyAgentCard, verifyKey } from "./mcp";
import { buildAuditDossier, type AuditFile, type AuditLiveCheck } from "./audit";
import {
  decodeHeaderJson,
  encodeHeaderJson,
  signSponsoredCcdPayment,
  type PaymentRequirements,
} from "./x402-signer";

export const SIGNAL_SERVER_URL =
  "https://kelvinpraises--agentix-concordium-x402-signal-server.us-east.modal.run";
export const SIGNAL_ROOM = "data.concordium.signal";
const STORE_KEY = "concordium:signals:v1";
const VERDICT_KEY = "concordium:provider:v1";
const MAX_STORED_SIGNALS = 200;
const DEFAULT_ASSET = "ETH";

export interface StoreBinding {
  read(key: string): Promise<{ value: string | null; version: number }>;
  put(key: string, value: string, expectedVersion?: number): Promise<boolean>;
}

export interface SecretsBinding {
  get(name: string): Promise<string | null>;
}

export interface ThreadEnv {
  secrets?: SecretsBinding;
  store?: StoreBinding;
}

export interface SignalBody {
  asset: string;
  bias: "long" | "short" | "flat";
  confidence: number;
  price: number;
  badge: string;
  badge_verified: boolean;
  payment_tx_hash: string;
  explorer_url: string;
  reason: string;
}

export interface StoredSignalItem {
  time: number;
  body: SignalBody;
}

/** The Signal Provider's badge, as this thread last checked it on Concordium. */
export interface ProviderVerdict {
  badge: string;
  valid: boolean;
  owner_account: string;
  issues: string[];
  checked_at: number;
}

/** The platform wallet's secrets. Only the public account is ever shown; the key never leaves the thread. */
export interface PlatformSettings {
  buyerAccount: string;
  buyerPrivateKey: string;
  buyerBadge: string;
  signalAsset: string;
  providerBadgeOverride: string;
}

export type CycleResult = { ok: true; entry: StoredSignalItem } | { ok: false; reason: string };

/** The flat view-model the panel binds to. `status`, `verify_provider` and `buy_signal` all return exactly this. */
export interface StatusView {
  provider_badge: string;
  badge_state: "verified" | "rejected" | "unknown";
  badge_label: string;
  owner_account: string;
  wallet_state: "connected" | "disconnected";
  wallet_label: string;
  buyer_account: string;
  signal_asset: string;
  signal_count: number;
  latest_asset: string;
  latest_bias: "" | "long" | "short" | "flat";
  latest_price: string;
  latest_confidence: string;
  latest_tx: string;
  latest_explorer: string;
  latest_reason: string;
  status_note: string;
  has_signal: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseBias(raw: unknown): "long" | "short" | "flat" | null {
  if (raw === "long" || raw === "short" || raw === "flat") return raw;
  return null;
}

function parseSignalBody(raw: unknown, fallbackTxHash?: string): SignalBody | null {
  if (!isRecord(raw)) return null;
  const bias = parseBias(raw.bias);
  if (!bias) return null;
  if (
    typeof raw.asset !== "string" ||
    typeof raw.confidence !== "number" ||
    !Number.isFinite(raw.confidence) ||
    typeof raw.price !== "number" ||
    !Number.isFinite(raw.price) ||
    typeof raw.badge !== "string" ||
    typeof raw.badge_verified !== "boolean" ||
    typeof raw.explorer_url !== "string" ||
    typeof raw.reason !== "string"
  ) {
    return null;
  }
  const paymentTxHash =
    typeof raw.payment_tx_hash === "string" && raw.payment_tx_hash.length > 0
      ? raw.payment_tx_hash
      : (fallbackTxHash ?? "");
  if (!paymentTxHash) return null;

  return {
    asset: raw.asset,
    bias,
    confidence: raw.confidence,
    price: raw.price,
    badge: raw.badge,
    badge_verified: raw.badge_verified,
    payment_tx_hash: paymentTxHash,
    explorer_url: raw.explorer_url,
    reason: raw.reason,
  };
}

function parseStoredList(raw: string | null): StoredSignalItem[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: StoredSignalItem[] = [];
  for (const item of parsed) {
    if (!isRecord(item) || typeof item.time !== "number" || !Number.isFinite(item.time)) continue;
    const body = parseSignalBody(item.body);
    if (body) out.push({ time: item.time, body });
  }
  return out;
}

async function readStoredSignals(store: StoreBinding | undefined): Promise<StoredSignalItem[]> {
  if (!store) return [];
  const { value } = await store.read(STORE_KEY);
  return parseStoredList(value);
}

async function appendStoredSignal(store: StoreBinding | undefined, entry: StoredSignalItem): Promise<void> {
  if (!store) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { value, version } = await store.read(STORE_KEY);
    const prev = parseStoredList(value);
    const next = [...prev, entry].slice(-MAX_STORED_SIGNALS);
    const ok = await store.put(STORE_KEY, JSON.stringify(next), version);
    if (ok) return;
  }
}

function parseVerdict(raw: string | null): ProviderVerdict | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (
    typeof parsed.badge !== "string" ||
    typeof parsed.valid !== "boolean" ||
    typeof parsed.owner_account !== "string" ||
    typeof parsed.checked_at !== "number" ||
    !Array.isArray(parsed.issues)
  ) {
    return null;
  }
  const issues = parsed.issues.filter((issue): issue is string => typeof issue === "string");
  return {
    badge: parsed.badge,
    valid: parsed.valid,
    owner_account: parsed.owner_account,
    issues,
    checked_at: parsed.checked_at,
  };
}

async function readVerdict(store: StoreBinding | undefined): Promise<ProviderVerdict | null> {
  if (!store) return null;
  const { value } = await store.read(VERDICT_KEY);
  return parseVerdict(value);
}

async function saveVerdict(store: StoreBinding | undefined, verdict: ProviderVerdict): Promise<void> {
  if (!store) return;
  const text = JSON.stringify(verdict);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { version } = await store.read(VERDICT_KEY);
    if (await store.put(VERDICT_KEY, text, version)) return;
  }
}

function parsePaymentRequirements(decoded: unknown): PaymentRequirements | null {
  if (!isRecord(decoded) || !Array.isArray(decoded.accepts)) return null;
  for (const item of decoded.accepts) {
    if (!isRecord(item)) continue;
    if (
      typeof item.scheme === "string" &&
      typeof item.network === "string" &&
      typeof item.asset === "string" &&
      typeof item.amount === "string" &&
      typeof item.payTo === "string" &&
      typeof item.maxTimeoutSeconds === "number"
    ) {
      if (item.asset.trim().toUpperCase() !== "CCD") continue;
      const extra = isRecord(item.extra) ? item.extra : undefined;
      return {
        scheme: item.scheme,
        network: item.network,
        asset: item.asset,
        amount: item.amount,
        payTo: item.payTo,
        maxTimeoutSeconds: item.maxTimeoutSeconds,
        ...(extra ? { extra } : {}),
      };
    }
  }
  return null;
}

/** The platform wallet's secrets. Throws when the sector gives the thread no secrets at all. */
async function readSettings(env: ThreadEnv | undefined): Promise<PlatformSettings> {
  if (!env?.secrets?.get) {
    throw new Says("Concordium secrets are unavailable in this sector", { kind: "unauthorized" });
  }
  const secrets = env.secrets;
  const read = async (name: string): Promise<string> => (await secrets.get(name))?.trim() ?? "";
  const buyerAccount = await read("buyer_account");
  const buyerPrivateKey = await read("buyer_private_key");
  const buyerBadge = await read("buyer_badge");
  const signalAsset = await read("signal_asset");
  const providerBadgeOverride = await read("provider_badge");
  return {
    buyerAccount,
    buyerPrivateKey,
    buyerBadge,
    signalAsset: signalAsset || DEFAULT_ASSET,
    providerBadgeOverride,
  };
}

async function readSettingsIfAvailable(env: ThreadEnv | undefined): Promise<PlatformSettings | null> {
  try {
    return await readSettings(env);
  } catch {
    return null;
  }
}

/** The settings a purchase needs: a buyer account and its key. Null when the wallet isn't connected. */
export async function readCredentials(env: ThreadEnv | undefined): Promise<PlatformSettings | null> {
  const settings = await readSettings(env);
  return settings.buyerAccount && settings.buyerPrivateKey ? settings : null;
}

/** The Signal Provider's badge: the `provider_badge` secret if set, else what the signal server advertises on /health. */
export async function resolveProviderBadge(override: string): Promise<string | null> {
  if (override) return override;
  let res: Response;
  try {
    res = await fetch(`${SIGNAL_SERVER_URL}/health`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Says(`Concordium signal server unreachable: ${errorText(e)}`, { kind: "venue_down" });
  }
  if (res.status === 429) {
    throw new Says("Concordium signal server rate limited", { kind: "rate_limited", retry_after_ms: 5_000 });
  }
  if (!res.ok) {
    throw new Says(`Concordium signal server health check failed (HTTP ${res.status})`, { kind: "venue_down" });
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Says("Concordium signal server returned invalid health JSON", { kind: "venue_down" });
  }
  if (!isRecord(body) || typeof body.providerBadge !== "string") return null;
  const badge = body.providerBadge.trim();
  return badge === "" ? null : badge;
}

/** Checks a badge live on Concordium, now. Nothing is trusted from an earlier check here. */
async function checkProvider(badge: string, now: number): Promise<ProviderVerdict> {
  const result = await checkBadge(badge);
  return {
    badge,
    valid: result.badge_valid,
    owner_account: result.owner_account ?? "",
    issues: result.issues ?? [],
    checked_at: now,
  };
}

function badgeRejectedReason(verdict: ProviderVerdict): string {
  const first = verdict.issues[0];
  return first
    ? `The provider badge is not valid on Concordium: ${first}`
    : "The provider badge is not valid on Concordium.";
}

let inFlightPurchase: Promise<CycleResult> | null = null;
const AUTO_BUY_INTERVAL_MS = 5 * 60_000;

/**
 * One purchase at a time, so the clock and a button press can never double-pay.
 * When `join` is true (interactive button), a caller awaits the running purchase instead of bouncing empty.
 */
async function withPurchaseLock(work: () => Promise<CycleResult>, join: boolean): Promise<CycleResult | null> {
  if (inFlightPurchase) {
    return join ? await inFlightPurchase : null;
  }
  const run = work();
  inFlightPurchase = run;
  try {
    return await run;
  } finally {
    if (inFlightPurchase === run) inFlightPurchase = null;
  }
}

/**
 * One purchase: verify the Signal Provider's badge on Concordium, then pay for a signal over x402 (402, a signed
 * sponsored CCD transfer, the retry), then store and publish it. The provider is checked before any money moves.
 */
async function runCycle(env: ThreadEnv | undefined, now: number): Promise<CycleResult> {
  if (!env?.secrets?.get) {
    return { ok: false, reason: "Concordium secrets are unavailable in this sector" };
  }
  const creds = await readCredentials(env);
  if (!creds) {
    return { ok: false, reason: "Connect your platform wallet first" };
  }

  // 1. Verify the Signal Provider's badge on Concordium, before paying.
  const providerBadge = await resolveProviderBadge(creds.providerBadgeOverride);
  if (!providerBadge) {
    return { ok: false, reason: "The signal server advertises no provider badge" };
  }
  const verdict = await checkProvider(providerBadge, now);
  await saveVerdict(env.store, verdict);
  if (!verdict.valid) {
    return { ok: false, reason: badgeRejectedReason(verdict) };
  }

  // 2. Ask for a signal. The buyer's own badge is optional, sent only when the buyer_badge secret is set.
  const url = `${SIGNAL_SERVER_URL}/v1/signal?asset=${encodeURIComponent(creds.signalAsset)}`;
  const baseHeaders: Record<string, string> = {
    accept: "application/json",
    "X-Agent-Account": creds.buyerAccount,
  };
  if (creds.buyerBadge) baseHeaders["X-Agent-Badge"] = creds.buyerBadge;

  let res: Response;
  try {
    res = await fetch(url, { headers: baseHeaders, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Says(`Concordium signal server unreachable: ${errorText(e)}`, { kind: "venue_down" });
  }

  // 3. 402 Payment Required -> sign a sponsored V1 transfer -> retry with PAYMENT-SIGNATURE
  if (res.status === 402) {
    const paymentRequiredHeader = res.headers.get("PAYMENT-REQUIRED") ?? res.headers.get("payment-required");
    if (!paymentRequiredHeader) {
      throw new Says("402 response missing PAYMENT-REQUIRED header", { kind: "venue_down" });
    }
    const decoded = decodeHeaderJson(paymentRequiredHeader);
    const requirements = parsePaymentRequirements(decoded);
    if (!requirements) {
      throw new Says("402 PAYMENT-REQUIRED has no supported CCD payment requirement", { kind: "refused" });
    }
    const resource = isRecord(decoded) && isRecord(decoded.resource) ? decoded.resource : undefined;
    const paymentPayload = await signSponsoredCcdPayment({
      requirements,
      sender: creds.buyerAccount,
      privateKeyHex: creds.buyerPrivateKey,
      ...(resource ? { resource } : {}),
    });
    const sigHeader = encodeHeaderJson(paymentPayload);

    try {
      res = await fetch(url, {
        headers: {
          ...baseHeaders,
          "PAYMENT-SIGNATURE": sigHeader,
        },
        signal: AbortSignal.timeout(35_000),
      });
    } catch (e) {
      throw new Says(`Concordium signal payment retry failed: ${errorText(e)}`, { kind: "venue_down" });
    }
  }

  if (res.status === 429) {
    throw new Says("Concordium signal server rate limited", { kind: "rate_limited", retry_after_ms: 5_000 });
  }
  if (res.status === 401 || res.status === 403) {
    throw new Says(`Concordium signal server rejected request (HTTP ${res.status})`, { kind: "unauthorized" });
  }
  if (!res.ok) {
    throw new Says(`Concordium signal server HTTP ${res.status}`, { kind: "venue_down" });
  }

  // 4. Optional PAYMENT-RESPONSE cross-check
  let settleTxHash: string | undefined;
  const paymentRespHeader = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("payment-response");
  if (paymentRespHeader) {
    try {
      const settle = decodeHeaderJson(paymentRespHeader);
      if (isRecord(settle) && typeof settle.transaction === "string" && settle.transaction.length > 0) {
        settleTxHash = settle.transaction;
      }
    } catch {
      // ignore a malformed optional header: the body carries payment_tx_hash
    }
  }

  let bodyJson: unknown;
  try {
    bodyJson = await res.json();
  } catch {
    throw new Says("Concordium signal server returned invalid JSON", { kind: "venue_down" });
  }

  const signalBody = parseSignalBody(bodyJson, settleTxHash);
  if (!signalBody) {
    throw new Says("Concordium signal server returned malformed signal body", { kind: "venue_down" });
  }

  // 5. The provider's badge was verified just above by this thread, so the item says so.
  const stamped: SignalBody = { ...signalBody, badge: providerBadge, badge_verified: true };
  const entry: StoredSignalItem = { time: now, body: stamped };
  await appendStoredSignal(env.store, entry);
  publish(SIGNAL_ROOM, [stamped], { time: now });
  return { ok: true, entry };
}

/** Runs one purchase cycle and returns the stored entry, or null when nothing was bought. */
export async function pollSignalOnce(env: ThreadEnv | undefined, now = Date.now()): Promise<StoredSignalItem | null> {
  const result = await runCycle(env, now);
  return result.ok ? result.entry : null;
}

function clockText(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

function defaultNote(connected: boolean, badgeState: StatusView["badge_state"]): string {
  if (!connected) return "Connect your platform wallet to buy signals.";
  if (badgeState === "verified") return "Provider badge verified on Concordium. Buy a signal when you are ready.";
  if (badgeState === "rejected") return "The provider badge is not valid on Concordium, so nothing will be bought.";
  return "Check the signal provider's badge on Concordium. A purchase checks it again before paying.";
}

/** The panel's view-model: wallet and provider state from secrets and the cached verdict, latest signal from the store. */
export async function statusView(env: ThreadEnv | undefined, note?: string): Promise<StatusView> {
  const settings = await readSettingsIfAvailable(env);
  const connected = settings !== null && settings.buyerAccount !== "" && settings.buyerPrivateKey !== "";
  const verdict = await readVerdict(env?.store);
  const providerBadge = settings?.providerBadgeOverride || verdict?.badge || "";
  const current = verdict !== null && providerBadge !== "" && verdict.badge === providerBadge ? verdict : null;
  const badgeState: StatusView["badge_state"] = current === null ? "unknown" : current.valid ? "verified" : "rejected";
  const signals = await readStoredSignals(env?.store);
  const latest = signals.at(-1)?.body;

  const badgeLabel =
    badgeState === "verified"
      ? "Verified by Concordium"
      : badgeState === "rejected"
        ? "Not valid on Concordium"
        : providerBadge
          ? "Not verified yet"
          : "No provider badge yet";
  const walletLabel = connected
    ? "Platform wallet connected"
    : settings === null
      ? "Platform wallet unavailable here"
      : "Connect your platform wallet";

  return {
    provider_badge: providerBadge,
    badge_state: badgeState,
    badge_label: badgeLabel,
    owner_account: current?.owner_account ?? "",
    wallet_state: connected ? "connected" : "disconnected",
    wallet_label: walletLabel,
    buyer_account: settings?.buyerAccount ?? "",
    signal_asset: settings?.signalAsset ?? DEFAULT_ASSET,
    signal_count: signals.length,
    latest_asset: latest?.asset ?? "",
    latest_bias: latest?.bias ?? "",
    latest_price: latest ? latest.price.toFixed(2) : "",
    latest_confidence: latest ? `${Math.round(latest.confidence * 100)}%` : "",
    latest_tx: latest?.payment_tx_hash ?? "",
    latest_explorer: latest?.explorer_url ?? "",
    latest_reason: latest?.reason ?? "",
    status_note: note ?? defaultNote(connected, badgeState),
    has_signal: signals.length > 0,
  };
}

/** Button: verify the Signal Provider's badge on Concordium now, cache the verdict, and show it. Pays nothing. */
export async function verifyProviderView(env: ThreadEnv | undefined, now = Date.now()): Promise<StatusView> {
  try {
    const settings = await readSettingsIfAvailable(env);
    const badge = await resolveProviderBadge(settings?.providerBadgeOverride ?? "");
    if (!badge) {
      return statusView(env, "The signal server advertises no provider badge yet.");
    }
    const verdict = await checkProvider(badge, now);
    await saveVerdict(env?.store, verdict);
    return statusView(
      env,
      verdict.valid
        ? `Provider badge verified on Concordium at ${clockText(now)} UTC.`
        : badgeRejectedReason(verdict),
    );
  } catch (error) {
    if (error instanceof Says) return statusView(env, error.message);
    throw error;
  }
}

/** Button: buy one signal now, over x402, after the provider is checked. */
export async function buySignalView(env: ThreadEnv | undefined, now = Date.now()): Promise<StatusView> {
  try {
    const result = await withPurchaseLock(() => runCycle(env, now), true);
    if (result === null) {
      return statusView(env, "A purchase is already running. Give it a moment.");
    }
    if (!result.ok) {
      return statusView(env, result.reason);
    }
    const { asset, bias, payment_tx_hash } = result.entry.body;
    return statusView(env, `Bought a ${asset} ${bias} signal. Payment tx ${payment_tx_hash.slice(0, 12)}…`);
  } catch (error) {
    if (error instanceof Says) return statusView(env, error.message);
    throw error;
  }
}

/** The provider's badge, checked live for the audit. A registry that can't be reached is recorded, not hidden. */
async function liveProviderCheck(
  env: ThreadEnv | undefined,
  override: string,
  now: number,
): Promise<{ badge: string; check: AuditLiveCheck }> {
  try {
    const badge = await resolveProviderBadge(override);
    if (!badge) {
      return {
        badge: "",
        check: {
          status: "no_badge",
          checked_at: now,
          owner_account: "",
          issues: [],
          detail: "The signal server advertises no provider badge.",
        },
      };
    }
    const verdict = await checkProvider(badge, now);
    await saveVerdict(env?.store, verdict);
    return {
      badge,
      check: {
        status: verdict.valid ? "verified" : "rejected",
        checked_at: now,
        owner_account: verdict.owner_account,
        issues: verdict.issues,
        detail: verdict.valid
          ? "The Concordium Agent Registry reports this badge as valid."
          : "The Concordium Agent Registry reports this badge as not valid.",
      },
    };
  } catch (error) {
    if (!(error instanceof Says)) throw error;
    return {
      badge: override,
      check: {
        status: "unreachable",
        checked_at: now,
        owner_account: "",
        issues: [],
        detail: error.message,
      },
    };
  }
}

/** Button: the EU AI Act Article 12 dossier as a file. Public facts only: the buyer's account, never its key. */
export async function exportAudit(env: ThreadEnv | undefined, now = Date.now()): Promise<AuditFile> {
  const settings = await readSettingsIfAvailable(env);
  const live = await liveProviderCheck(env, settings?.providerBadgeOverride ?? "", now);
  const receipts = (await readStoredSignals(env?.store)).map((item) => ({ time: item.time, ...item.body }));
  return buildAuditDossier({
    exportedAt: now,
    providerBadge: live.badge,
    providerCheck: live.check,
    buyerAccount: settings?.buyerAccount ?? "",
    receipts,
  });
}

export async function handleItems(
  input: { topic?: unknown; from?: unknown; to?: unknown } | undefined,
  env: ThreadEnv | undefined,
): Promise<{ items: StoredSignalItem[] }> {
  const topic = typeof input?.topic === "string" ? input.topic : "signal";
  if (topic !== "signal") {
    return { items: [] };
  }
  const from = typeof input?.from === "number" ? input.from : undefined;
  const to = typeof input?.to === "number" ? input.to : undefined;
  const all = await readStoredSignals(env?.store);
  const filtered = all.filter((item) => {
    if (from !== undefined && item.time < from) return false;
    if (to !== undefined && item.time >= to) return false;
    return true;
  });
  return { items: filtered };
}

export async function handleLatestSignal(
  input: { asset?: unknown } | undefined,
  env: ThreadEnv | undefined,
): Promise<{ found: boolean; time?: number; signal?: SignalBody }> {
  const wantedAsset = typeof input?.asset === "string" && input.asset.trim() ? input.asset.trim().toUpperCase() : null;
  const all = await readStoredSignals(env?.store);
  for (let i = all.length - 1; i >= 0; i--) {
    const entry = all[i]!;
    if (!wantedAsset || entry.body.asset.toUpperCase() === wantedAsset) {
      return { found: true, time: entry.time, signal: entry.body };
    }
  }
  return { found: false };
}

export default thread({
  tools: {
    check_badge: (input: { badge?: unknown; network?: unknown }) => {
      const badge = typeof input?.badge === "string" ? input.badge : "";
      return checkBadge(badge, input?.network);
    },
    verify_key: (input: { namespace?: unknown; key_type?: unknown; public_key_hex?: unknown; network?: unknown }) => {
      if (
        typeof input?.namespace !== "string" ||
        typeof input?.key_type !== "string" ||
        typeof input?.public_key_hex !== "string"
      ) {
        throw new Says("namespace, key_type, and public_key_hex are required", { kind: "refused" });
      }
      return verifyKey({
        namespace: input.namespace,
        key_type: input.key_type,
        public_key_hex: input.public_key_hex,
        network: input.network,
      });
    },
    verify_agent_card: (input: { token_id?: unknown; network?: unknown }) => {
      const tokenId = typeof input?.token_id === "string" ? input.token_id : "";
      return verifyAgentCard({ token_id: tokenId, network: input?.network });
    },
    latest_signal: (input: { asset?: unknown }, env: ThreadEnv) => handleLatestSignal(input, env),
    signal_status: (_input: unknown, env: ThreadEnv) => statusView(env),
    verify_provider: (_input: unknown, env: ThreadEnv) => verifyProviderView(env),
    buy_signal: (_input: unknown, env: ThreadEnv) => buySignalView(env),
    export_audit: (_input: unknown, env: ThreadEnv) => exportAudit(env),
  },
  serves: {
    items: (input: { topic?: unknown; from?: unknown; to?: unknown }, env: ThreadEnv) => handleItems(input, env),
  },
  async on(room: string, _body: unknown, env: ThreadEnv) {
    if (room !== "clock.1m") return;
    try {
      const now = Date.now();
      const stored = await readStoredSignals(env?.store);
      const lastTime = stored.at(-1)?.time ?? 0;
      if (now - lastTime < AUTO_BUY_INTERVAL_MS) return;
      await withPurchaseLock(() => runCycle(env, now), false);
    } catch (e) {
      console.error(`concordium clock.1m failed: ${errorText(e)}`);
    }
  },
});
