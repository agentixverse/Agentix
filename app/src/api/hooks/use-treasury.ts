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

export interface EngineDescriptorJson {
  id: string;
  name: string;
  kinds: ("wallet" | "card")[];
  families: ("eip155" | "solana")[];
  chains: string[] | "any";
  custody: "local" | "remote-tee" | "remote-mpc";
  account: "eoa" | "smart-4337" | "eip7702";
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

export interface WalletHealth {
  ok: boolean;
  detail: string;
  checkedAt?: string;
}

export interface WalletAddress {
  id?: string;
  family: "eip155" | "solana";
  address: string;
}

export interface TreasuryWalletSummary {
  id: string;
  kind: "wallet" | "card";
  name: string;
  engine: string;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  health: WalletHealth;
  totalUsd: number | null;
  chains: string[];
  addresses: WalletAddress[];
  orbCount: number;
  createdAt: string;
}

export interface TreasuryOrbAccount {
  id: string;
  orbId: string;
  orbName?: string;
  sectorId?: string;
  sectorName?: string;
  family: "eip155" | "solana";
  address: string;
  accountType: string;
  gasReserve: string;
  balance?: string;
  archived: boolean;
}

export interface TreasuryWalletDetail extends TreasuryWalletSummary {
  orbs: TreasuryOrbAccount[];
  limits?: Record<string, unknown>;
  allowlist?: string[];
}

export interface ChainEntry {
  caip2: string;
  name: string;
  nodes: string[];
  native: string;
  explorer: string;
  checkedAt?: string;
  healthy: boolean;
  supportsSimulateV1: boolean;
  detail?: string;
}

export interface TestWalletConnectionResult {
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

export interface ExportWalletKeyResult {
  mode: "browser-sealed" | "passphrase";
  sealedPayload: string;
  algorithm: string;
}

export interface AllowlistEntry {
  chain: string;
  address: string;
  label: string;
  addedAt: number;
  matureAt: number;
  maturesAt?: number;
  mature: boolean;
}

export interface TreasuryTransferResult {
  transferId: string;
  txHash: string;
}

export interface SweepAllOrbResult {
  orbId: number;
  txHash?: string;
  error?: string;
}

export interface SweepAllResult {
  transferIds: string[];
  results: SweepAllOrbResult[];
}

export const treasuryKeys = {
  engines: ["wallet", "engines"] as const,
  wallets: ["treasury", "wallets"] as const,
  wallet: (id: string) => ["treasury", "wallets", id] as const,
  allowlist: (id: string) => ["treasury", "wallets", id, "allowlist"] as const,
  chains: ["treasury", "chains"] as const,
};

export function useWalletEngines() {
  return useQuery({
    queryKey: treasuryKeys.engines,
    queryFn: async () => {
      const res = (await client.request("/wallet/engines")) as { engines: EngineDescriptorJson[] };
      return res.engines;
    },
  });
}

export function useTreasuryWallets() {
  return useQuery({
    queryKey: treasuryKeys.wallets,
    queryFn: async () => {
      const res = (await client.request("/treasury/wallets")) as { wallets: TreasuryWalletSummary[] };
      return res.wallets;
    },
  });
}

export function useTreasuryWallet(walletId: string) {
  return useQuery({
    queryKey: treasuryKeys.wallet(walletId),
    queryFn: async () => {
      const res = (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}`)) as {
        wallet: TreasuryWalletDetail;
      };
      return res.wallet;
    },
    enabled: Boolean(walletId),
  });
}

export function useTestTreasuryWallet() {
  return useMutation({
    mutationFn: async (input: { engine: string; config: Record<string, unknown> }) => {
      return (await client.request("/treasury/wallets/test", {
        method: "POST",
        body: input,
      })) as TestWalletConnectionResult;
    },
  });
}

export function useCreateTreasuryWallet() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { name: string; engine: string; config: Record<string, unknown> }) => {
      const res = (await client.request("/treasury/wallets", {
        method: "POST",
        body: input,
      })) as { wallet: TreasuryWalletDetail };
      return res.wallet;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useCheckWalletHealth(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      return (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}/health`, {
        method: "POST",
      })) as TestWalletConnectionResult;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useExportWalletKey(walletId: string) {
  return useMutation({
    mutationFn: async (input: {
      accountId: string;
      browserPublicKeySpki?: string;
      passphrase?: string;
    }) => {
      return (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}/export`, {
        method: "POST",
        body: input,
      })) as ExportWalletKeyResult;
    },
  });
}

function normalizeAllowlistEntry(raw: AllowlistEntry): AllowlistEntry {
  const matureAt = raw.matureAt ?? raw.maturesAt ?? 0;
  return { ...raw, matureAt, maturesAt: matureAt };
}

function normalizeTransferResult(
  raw: TreasuryTransferResult | { transfer: TreasuryTransferResult }
): TreasuryTransferResult {
  if ("transfer" in raw && raw.transfer) return raw.transfer;
  return raw as TreasuryTransferResult;
}

function buildTransferAssetBody(input: {
  asset: string;
  tokenAddress?: string;
  decimals?: number;
  amount: string;
  amountUnits?: "base" | "human";
  transferId?: string;
}) {
  const trimmedAsset = input.asset.trim();
  const inferredToken =
    input.tokenAddress ??
    (/^0x[0-9a-fA-F]{40}$/.test(trimmedAsset) ? trimmedAsset : undefined);
  return {
    asset: trimmedAsset,
    amount: input.amount.trim(),
    amountUnits: input.amountUnits ?? ("human" as const),
    ...(inferredToken ? { tokenAddress: inferredToken } : {}),
    ...(input.decimals !== undefined ? { decimals: input.decimals } : {}),
    ...(input.transferId ? { transferId: input.transferId } : {}),
  };
}

export function useTreasuryAllowlist(walletId: string) {
  return useQuery({
    queryKey: treasuryKeys.allowlist(walletId),
    queryFn: async () => {
      const res = (await client.request(
        `/treasury/wallets/${encodeURIComponent(walletId)}/allowlist`
      )) as { entries?: AllowlistEntry[]; allowlist?: AllowlistEntry[] };
      return (res.entries ?? res.allowlist ?? []).map(normalizeAllowlistEntry);
    },
    enabled: Boolean(walletId),
  });
}

export function useAddAllowlistEntry(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { chain: string; address: string; label: string }) => {
      const res = (await client.request(
        `/treasury/wallets/${encodeURIComponent(walletId)}/allowlist`,
        {
          method: "POST",
          body: input,
        }
      )) as { entry: AllowlistEntry };
      return normalizeAllowlistEntry(res.entry);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.allowlist(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
    },
  });
}

export function useRemoveAllowlistEntry(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { chain: string; address: string }) => {
      return (await client.request(
        `/treasury/wallets/${encodeURIComponent(walletId)}/allowlist/${encodeURIComponent(input.chain)}/${encodeURIComponent(input.address)}`,
        {
          method: "DELETE",
        }
      )) as { ok: boolean; removed?: boolean };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.allowlist(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
    },
  });
}

export function useFundOrb(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orbId: string | number;
      chain: string;
      asset: string;
      amount: string;
      tokenAddress?: string;
      decimals?: number;
      amountUnits?: "base" | "human";
      transferId?: string;
    }) => {
      const res = (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}/fund`, {
        method: "POST",
        body: {
          orbId: Number(input.orbId),
          chain: input.chain,
          ...buildTransferAssetBody(input),
        },
      })) as TreasuryTransferResult | { transfer: TreasuryTransferResult };
      return normalizeTransferResult(res);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useSweepOrb(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orbId: string | number;
      chain: string;
      asset: string;
      amount: string;
      tokenAddress?: string;
      decimals?: number;
      amountUnits?: "base" | "human";
      transferId?: string;
    }) => {
      const res = (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}/sweep`, {
        method: "POST",
        body: {
          orbId: Number(input.orbId),
          chain: input.chain,
          ...buildTransferAssetBody(input),
        },
      })) as TreasuryTransferResult | { transfer: TreasuryTransferResult };
      return normalizeTransferResult(res);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useSweepAllOrbs(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      toAddress: string;
      chain: string;
      asset?: string;
      tokenAddress?: string;
      decimals?: number;
    }) => {
      const trimmedAsset = input.asset?.trim();
      const inferredToken =
        input.tokenAddress ??
        (trimmedAsset && /^0x[0-9a-fA-F]{40}$/.test(trimmedAsset) ? trimmedAsset : undefined);
      return (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}/sweep-all`, {
        method: "POST",
        body: {
          toAddress: input.toAddress,
          chain: input.chain,
          ...(trimmedAsset ? { asset: trimmedAsset } : {}),
          ...(inferredToken ? { tokenAddress: inferredToken } : {}),
          ...(input.decimals !== undefined ? { decimals: input.decimals } : {}),
        },
      })) as SweepAllResult;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useWithdrawTreasury(walletId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orbId?: string | number;
      toAddress: string;
      chain: string;
      asset: string;
      amount: string;
      tokenAddress?: string;
      decimals?: number;
      amountUnits?: "base" | "human";
      transferId?: string;
    }) => {
      const res = (await client.request(`/treasury/wallets/${encodeURIComponent(walletId)}/withdraw`, {
        method: "POST",
        body: {
          ...(input.orbId !== undefined && String(input.orbId).trim() !== ""
            ? { orbId: Number(input.orbId) }
            : {}),
          toAddress: input.toAddress,
          chain: input.chain,
          ...buildTransferAssetBody(input),
        },
      })) as TreasuryTransferResult | { transfer: TreasuryTransferResult };
      return normalizeTransferResult(res);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useTransferOrbToOrb(walletId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      fromOrbId: string | number;
      toOrbId: string | number;
      chain: string;
      asset: string;
      amount: string;
      tokenAddress?: string;
      decimals?: number;
      amountUnits?: "base" | "human";
      transferId?: string;
    }) => {
      const res = (await client.request("/treasury/transfers/orb-to-orb", {
        method: "POST",
        body: {
          fromOrbId: Number(input.fromOrbId),
          toOrbId: Number(input.toOrbId),
          chain: input.chain,
          ...buildTransferAssetBody(input),
        },
      })) as TreasuryTransferResult | { transfer: TreasuryTransferResult };
      return normalizeTransferResult(res);
    },
    onSuccess: () => {
      if (walletId) {
        void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallet(walletId) });
      }
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.wallets });
    },
  });
}

export function useTreasuryChains() {
  return useQuery({
    queryKey: treasuryKeys.chains,
    queryFn: async () => {
      const res = (await client.request("/treasury/chains")) as { chains: ChainEntry[] };
      return res.chains;
    },
  });
}

export function useUpdateTreasuryChain() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      caip2: string;
      nodes: string[];
      native?: string;
      explorer?: string;
    }) => {
      const { caip2, ...body } = input;
      const res = (await client.request(`/treasury/chains/${encodeURIComponent(caip2)}`, {
        method: "PUT",
        body,
      })) as { chain: ChainEntry };
      return res.chain;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.chains });
    },
  });
}

export function useCheckChainHealth() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (caip2: string) => {
      return (await client.request(`/treasury/chains/${encodeURIComponent(caip2)}/health`, {
        method: "POST",
      })) as CheckChainHealthResult;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: treasuryKeys.chains });
    },
  });
}

/** Generate an ephemeral in-browser 4096-bit RSA-OAEP-SHA256 keypair for browser-sealed key export (H11 / Openfort TEE). */
export async function generateBrowserSealKeypair(): Promise<{
  publicKeySpkiBase64: string;
  privateKey: CryptoKey;
}> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 4096,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"]
  );
  const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  const bytes = new Uint8Array(spki);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return {
    publicKeySpkiBase64: btoa(binary),
    privateKey: keyPair.privateKey,
  };
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "0x";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function isPrintableAscii(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    const ok = (b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09;
    if (!ok) return false;
  }
  return true;
}

/**
 * Decrypt a base64-encoded RSA-OAEP-SHA256 sealed payload locally in the browser.
 * Openfort TEE encrypts raw 32-byte (EVM) / 64-byte (SVM) private key bytes, so raw binary keys
 * are formatted as `0x<hex>` rather than decoded as UTF-8.
 */
export async function decryptBrowserSealedPayload(
  sealedPayloadBase64: string,
  privateKey: CryptoKey
): Promise<string> {
  const binary = atob(sealedPayloadBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const decrypted = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKey, bytes));
  if (decrypted.length === 32 || !isPrintableAscii(decrypted)) {
    return bytesToHex(decrypted);
  }
  return new TextDecoder().decode(decrypted);
}
