import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, client } from "@/api/client";

/**
 * Whether a transfer's failure is its last word: the server marks a send that reverted or was refused for good
 * with `settled`. Only then does a retry start a new transfer; any other error (a timeout, no answer) keeps the
 * same transferId, so a send that may still land is never sent twice.
 */
export function transferEnded(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const settled = (err.body as { settled?: unknown } | null | undefined)?.settled;
  return settled === "reverted" || settled === "failed";
}

export type Family = "eip155" | "solana";

export type AccountType = "eoa" | "smart-4337" | "eip7702" | "keypair";

export type ConfigFieldKind = "text" | "secret" | "url" | "select" | "chains";

export interface ConfigField {
  key: string;
  label: string;
  help?: string;
  required: boolean;
  kind: ConfigFieldKind;
  options?: { value: string; label: string }[];
  placeholder?: string;
}

export interface ChainTypeSupport {
  accounts: AccountType[];
}

export interface EngineDescriptorJson {
  id: string;
  name: string;
  kinds: ("wallet" | "card")[];
  chainTypes: Partial<Record<Family, ChainTypeSupport>>;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  defaultBroadcast: "host" | "engine";
  config: ConfigField[];
  capabilities: {
    atomicBatch: boolean;
    gasSponsorship: boolean;
    sessionKeys: boolean;
    signMessage: boolean;
    signTypedData: boolean;
  };
}

export interface EngineConnectionHealth {
  ok: boolean;
  detail: string;
  checkedAt?: string;
}

export interface EngineConnectionSummary {
  id: string;
  sectorId: number;
  name: string;
  engine: string;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  chainTypes: Partial<Record<Family, ChainTypeSupport>>;
  health: EngineConnectionHealth;
  addressCount: number;
  createdAt: string;
}

export interface NetworkAssetBalance {
  asset: string;
  symbol?: string;
  amount: string;
  decimals?: number;
}

export interface AddressNetworkEntry {
  network: string;
  gasReserve: string | null;
  addedBy: "agentix" | "owner" | "thread";
  addedAt: string;
  nativeBalance?: string | null;
  balances?: NetworkAssetBalance[];
  depositQrPayload?: string;
}

export interface OrbAddressEntry {
  id: string;
  sectorId: number;
  orbId: number | null;
  chainType: Family;
  engineConnectionId: string;
  address: string;
  accountType: string;
  networks: AddressNetworkEntry[];
  createdAt: string;
}

export interface OrbFolderEntry {
  orbId: number;
  orbName: string;
  sectorId: number;
  archived: boolean;
  addresses: OrbAddressEntry[];
}

export interface RetiredAddressEntry {
  id: string;
  address: string;
  chainType: Family;
  engineConnectionId: string | null;
  retiredAt: string;
}

export interface SectorFoldersResponse {
  sectorId: number;
  orbs: OrbFolderEntry[];
  retiredAddresses: RetiredAddressEntry[];
}

export interface ChainEntry {
  caip2: string;
  name: string;
  nodes: string[];
  native: string;
  native_decimals?: number;
  decimals?: number;
  explorer: string;
  checkedAt?: string;
  healthy: boolean;
  supportsSimulateV1: boolean;
  detail?: string;
}

export interface TestEngineConnectionResult {
  ok: boolean;
  detail: string;
  latencyMs: number;
}

export interface CheckChainHealthResult {
  ok: boolean;
  supportsSimulateV1: boolean;
  latencyMs: number;
  detail: string;
}

export interface ExportAddressKeyResult {
  mode: "browser-sealed" | "passphrase";
  ciphertext: string;
  algorithm: string;
  kdf?: string;
  salt?: string;
  iv?: string;
  tag?: string;
}

export interface AllowlistEntry {
  id?: string;
  sectorId?: number;
  chain: string;
  address: string;
  label: string;
  addedAt: number;
  maturesAt: number;
  mature: boolean;
}

export interface TransferResult {
  transferId: string;
  txHash: string;
  chain: string;
  asset: string;
  amount: string;
  decimals: number;
  fromAddress: string;
  toAddress: string;
  feeWei?: string;
  l1FeeWei?: string;
}

export const treasuryKeys = {
  enginesCatalog: ["wallet", "engines"] as const,
  sectorEngines: (sectorId: number | string) => ["sectors", String(sectorId), "treasury", "engines"] as const,
  sectorFolders: (sectorId: number | string) => ["sectors", String(sectorId), "treasury", "folders"] as const,
  sectorAllowlist: (sectorId: number | string) => ["sectors", String(sectorId), "treasury", "allowlist"] as const,
  chains: ["treasury", "chains"] as const,
};

function sectorBase(sectorId: number | string): string {
  return `/sectors/${encodeURIComponent(String(sectorId))}/treasury`;
}

/** Global catalog of available wallet engine plugins. */
export function useWalletEngines() {
  return useQuery({
    queryKey: treasuryKeys.enginesCatalog,
    queryFn: async (): Promise<EngineDescriptorJson[]> => {
      const res = (await client.request("/wallet/engines")) as { engines: EngineDescriptorJson[] };
      return res.engines ?? [];
    },
  });
}

/** Installed engine connections for the active sector (P14). */
export function useSectorEngineConnections(sectorId: number | string | null | undefined) {
  return useQuery({
    queryKey: treasuryKeys.sectorEngines(sectorId ?? ""),
    enabled: Boolean(sectorId),
    queryFn: async (): Promise<EngineConnectionSummary[]> => {
      const res = (await client.request(`${sectorBase(sectorId!)}/engines`)) as {
        engines: EngineConnectionSummary[];
      };
      return res.engines ?? [];
    },
  });
}

/** Orb folders (orb -> address -> networks) + retired addresses for the active sector (P14, P16). */
export function useSectorTreasuryFolders(sectorId: number | string | null | undefined) {
  return useQuery({
    queryKey: treasuryKeys.sectorFolders(sectorId ?? ""),
    enabled: Boolean(sectorId),
    queryFn: async (): Promise<SectorFoldersResponse> => {
      return (await client.request(`${sectorBase(sectorId!)}/folders`)) as SectorFoldersResponse;
    },
  });
}

export function useTestEngineConnection(sectorId: number | string) {
  return useMutation({
    mutationFn: async (input: {
      engine: string;
      config: Record<string, string>;
    }): Promise<TestEngineConnectionResult> => {
      return (await client.request(`${sectorBase(sectorId)}/engines/test`, {
        method: "POST",
        body: JSON.stringify(input),
      })) as TestEngineConnectionResult;
    },
  });
}

export function useCreateEngineConnection(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      name: string;
      engine: string;
      config: Record<string, string>;
    }): Promise<EngineConnectionSummary> => {
      const res = (await client.request(`${sectorBase(sectorId)}/engines`, {
        method: "POST",
        body: JSON.stringify(input),
      })) as { connection: EngineConnectionSummary };
      return res.connection;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorEngines(sectorId) });
    },
  });
}

export function useCheckEngineHealth(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (connectionId: string): Promise<TestEngineConnectionResult> => {
      return (await client.request(
        `${sectorBase(sectorId)}/engines/${encodeURIComponent(connectionId)}/health`,
        { method: "POST" },
      )) as TestEngineConnectionResult;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorEngines(sectorId) });
    },
  });
}

export function useExportAddressKey(sectorId: number | string) {
  return useMutation({
    mutationFn: async (input: {
      addressId: string;
      browserPublicKeySpki?: string;
      passphrase?: string;
    }): Promise<ExportAddressKeyResult> => {
      return (await client.request(`${sectorBase(sectorId)}/export`, {
        method: "POST",
        body: JSON.stringify(input),
      })) as ExportAddressKeyResult;
    },
  });
}

export function useSectorAllowlist(sectorId: number | string | null | undefined) {
  return useQuery({
    queryKey: treasuryKeys.sectorAllowlist(sectorId ?? ""),
    enabled: Boolean(sectorId),
    queryFn: async (): Promise<AllowlistEntry[]> => {
      const res = (await client.request(`${sectorBase(sectorId!)}/allowlist`)) as {
        entries?: AllowlistEntry[];
        allowlist?: AllowlistEntry[];
      };
      return res.entries ?? res.allowlist ?? [];
    },
  });
}

export function useAddAllowlistEntry(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { chain: string; address: string; label: string }): Promise<AllowlistEntry> => {
      const res = (await client.request(`${sectorBase(sectorId)}/allowlist`, {
        method: "POST",
        body: JSON.stringify(input),
      })) as { entry: AllowlistEntry };
      return res.entry;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorAllowlist(sectorId) });
    },
  });
}

export function useRemoveAllowlistEntry(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { chain: string; address: string }): Promise<{ ok: boolean }> => {
      return (await client.request(
        `${sectorBase(sectorId)}/allowlist/${encodeURIComponent(input.chain)}/${encodeURIComponent(input.address)}`,
        { method: "DELETE" },
      )) as { ok: boolean };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorAllowlist(sectorId) });
    },
  });
}

export function useWithdrawFromOrb(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orbId: number;
      toAddress: string;
      asset: string;
      amount: string;
      amountUnits?: "base" | "human";
      decimals?: number;
      chain: string;
      tokenAddress?: string;
      transferId?: string;
    }): Promise<TransferResult> => {
      const res = (await client.request(`${sectorBase(sectorId)}/withdraw`, {
        method: "POST",
        body: JSON.stringify(input),
      })) as { transfer?: TransferResult } & TransferResult;
      return res.transfer ?? res;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorFolders(sectorId) });
    },
  });
}

export function useOrbToOrbTransfer(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      fromOrbId: number;
      toOrbId: number;
      asset: string;
      amount: string;
      amountUnits?: "base" | "human";
      decimals?: number;
      chain: string;
      tokenAddress?: string;
      transferId?: string;
    }): Promise<TransferResult> => {
      const res = (await client.request(`${sectorBase(sectorId)}/orb-to-orb`, {
        method: "POST",
        body: JSON.stringify(input),
      })) as { transfer?: TransferResult } & TransferResult;
      return res.transfer ?? res;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorFolders(sectorId) });
    },
  });
}

export function useAddAddressNetwork(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      addressId: string;
      network: string;
      gasReserve: string;
      issueId?: number | string;
    }): Promise<AddressNetworkEntry> => {
      const res = (await client.request(
        `${sectorBase(sectorId)}/addresses/${encodeURIComponent(input.addressId)}/networks`,
        {
          method: "POST",
          body: JSON.stringify({
            network: input.network,
            gasReserve: input.gasReserve,
            ...(input.issueId !== undefined ? { issueId: input.issueId } : {}),
          }),
        },
      )) as { network?: AddressNetworkEntry } & AddressNetworkEntry;
      return res.network ?? res;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorFolders(sectorId) });
    },
  });
}

/**
 * Converts a positive whole-unit decimal string (e.g. "1.5") into a base-unit integer string
 * using the exact `decimals` provided by the API. Throws if empty, zero, negative, or invalid.
 */
export function wholeUnitsToBaseUnits(raw: string, decimals: number): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Amount is required");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`Invalid decimals: ${decimals}`);
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid decimal amount: "${raw}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  if (frac.length > decimals) {
    throw new Error(`Too many decimal places (${frac.length} > ${decimals})`);
  }
  const scaled =
    BigInt(whole!) * 10n ** BigInt(decimals) +
    BigInt(frac.padEnd(decimals, "0") || "0");
  if (scaled <= 0n) {
    throw new Error("Amount must be greater than zero");
  }
  return scaled.toString();
}

/** Global chain catalog. */
export function useTreasuryChains() {
  return useQuery({
    queryKey: treasuryKeys.chains,
    queryFn: async (): Promise<ChainEntry[]> => {
      const res = (await client.request("/treasury/chains")) as { chains: ChainEntry[] };
      return res.chains ?? [];
    },
  });
}

export function useSaveTreasuryChain() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      caip2: string;
      name: string;
      nodes: string[];
      native: string;
      explorer: string;
    }): Promise<ChainEntry> => {
      const res = (await client.request(`/treasury/chains/${encodeURIComponent(input.caip2)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      })) as { chain: ChainEntry };
      return res.chain;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.chains });
    },
  });
}

export function useCheckChainHealth() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (caip2: string): Promise<CheckChainHealthResult> => {
      return (await client.request(`/treasury/chains/${encodeURIComponent(caip2)}/health`, {
        method: "POST",
      })) as CheckChainHealthResult;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.chains });
    },
  });
}

/**
 * Generates an RSA-OAEP-256 key pair in the browser (WebCrypto) for `browser-sealed` export.
 */
export async function generateBrowserExportKeyPair(): Promise<{
  publicKeySpkiBase64: string;
  privateKey: CryptoKey;
}> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    false,
    ["encrypt", "decrypt"],
  );
  const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  const bytes = new Uint8Array(spki);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return {
    publicKeySpkiBase64: btoa(binary),
    privateKey: keyPair.privateKey,
  };
}

/**
 * Decrypts a `browser-sealed` ciphertext in the browser using the ephemeral private key.
 */
export async function decryptBrowserSealedKey(
  ciphertextBase64: string,
  privateKey: CryptoKey,
): Promise<string> {
  const binary = atob(ciphertextBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const plainBuf = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKey, bytes);
  return new TextDecoder().decode(plainBuf);
}
