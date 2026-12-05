import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

export interface ProviderDescriptorJson {
  id: string;
  name: string;
  kinds: ("wallet" | "card")[];
  chainTypes: Partial<Record<Family, ChainTypeSupport>>;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  defaultBroadcast: "host" | "provider";
  config: ConfigField[];
  capabilities: {
    atomicBatch: boolean;
    gasSponsorship: boolean;
    sessionKeys: boolean;
    signMessage: boolean;
    signTypedData: boolean;
  };
}

export interface ProviderConnectionHealth {
  ok: boolean;
  detail: string;
  checkedAt?: string;
}

export interface ProviderConnectionSummary {
  id: string;
  sectorId: number;
  name: string;
  provider: string;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  chainTypes: Partial<Record<Family, ChainTypeSupport>>;
  health: ProviderConnectionHealth;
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
  providerConnectionId: string;
  address: string;
  accountType: string;
  networks: AddressNetworkEntry[];
  createdAt: string;
}

export interface OrbWalletEntry {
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
  providerConnectionId: string | null;
  retiredAt: string;
}

export interface SectorOrbsResponse {
  sectorId: number;
  orbs: OrbWalletEntry[];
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

export interface TestProviderConnectionResult {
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
  walletProviders: ["wallet", "providers"] as const,
  sectorProviders: (sectorId: number | string) => ["treasury-providers", String(sectorId)] as const,
  sectorOrbs: (sectorId: number | string) => ["treasury-orbs", String(sectorId)] as const,
  chains: ["treasury", "chains"] as const,
};

const TREASURY_STALE_TIME = 5 * 60 * 1000;

function sectorBase(sectorId: number | string): string {
  return `/sectors/${encodeURIComponent(String(sectorId))}/treasury`;
}

/** Global catalog of supported wallet providers. */
export function useWalletProviders() {
  return useQuery({
    queryKey: treasuryKeys.walletProviders,
    queryFn: async (): Promise<ProviderDescriptorJson[]> => {
      const res = (await client.request("/wallet/providers")) as { providers: ProviderDescriptorJson[] };
      return res.providers ?? [];
    },
    staleTime: TREASURY_STALE_TIME,
    refetchOnWindowFocus: false,
  });
}

/** Configured provider connections for the active sector (P14). */
export function useSectorProviderConnections(sectorId: number | string | null | undefined) {
  return useQuery({
    queryKey: treasuryKeys.sectorProviders(sectorId ?? ""),
    enabled: Boolean(sectorId),
    queryFn: async (): Promise<ProviderConnectionSummary[]> => {
      const res = (await client.request(`${sectorBase(sectorId!)}/providers`)) as {
        providers: ProviderConnectionSummary[];
      };
      return res.providers ?? [];
    },
    staleTime: TREASURY_STALE_TIME,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });
}

/** Orb wallets (orb -> address -> networks) + retired addresses for the active sector (P14, P16). */
export function useSectorTreasuryOrbs(sectorId: number | string | null | undefined) {
  return useQuery({
    queryKey: treasuryKeys.sectorOrbs(sectorId ?? ""),
    enabled: Boolean(sectorId),
    queryFn: async (): Promise<SectorOrbsResponse> => {
      return (await client.request(`${sectorBase(sectorId!)}/orbs`)) as SectorOrbsResponse;
    },
    staleTime: TREASURY_STALE_TIME,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });
}

export async function testProviderConnectionRequest(
  sectorId: number | string,
  input: { provider: string; config: Record<string, string> },
): Promise<TestProviderConnectionResult> {
  return (await client.request(`${sectorBase(sectorId)}/providers/test`, {
    method: "POST",
    body: input,
  })) as TestProviderConnectionResult;
}

export function useTestProviderConnection(sectorId: number | string) {
  return useMutation({
    mutationFn: (input: {
      provider: string;
      config: Record<string, string>;
    }): Promise<TestProviderConnectionResult> => testProviderConnectionRequest(sectorId, input),
  });
}

export function useCreateProviderConnection(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      name: string;
      provider: string;
      config: Record<string, string>;
    }): Promise<ProviderConnectionSummary> => {
      const res = (await client.request(`${sectorBase(sectorId)}/providers`, {
        method: "POST",
        body: input,
      })) as { connection: ProviderConnectionSummary };
      return res.connection;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorProviders(sectorId) });
    },
  });
}

export function useCheckProviderHealth(sectorId: number | string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (connectionId: string): Promise<TestProviderConnectionResult> => {
      return (await client.request(
        `${sectorBase(sectorId)}/providers/${encodeURIComponent(connectionId)}/health`,
        { method: "POST" },
      )) as TestProviderConnectionResult;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorProviders(sectorId) });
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
        body: input,
      })) as ExportAddressKeyResult;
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
        body: input,
      })) as { transfer?: TransferResult } & TransferResult;
      return res.transfer ?? res;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorOrbs(sectorId) });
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
        body: input,
      })) as { transfer?: TransferResult } & TransferResult;
      return res.transfer ?? res;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorOrbs(sectorId) });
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
          body: {
            network: input.network,
            gasReserve: input.gasReserve,
            ...(input.issueId !== undefined ? { issueId: input.issueId } : {}),
          },
        },
      )) as { network?: AddressNetworkEntry } & AddressNetworkEntry;
      return res.network ?? res;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: treasuryKeys.sectorOrbs(sectorId) });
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
    staleTime: TREASURY_STALE_TIME,
    refetchOnWindowFocus: false,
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
        body: input,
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
