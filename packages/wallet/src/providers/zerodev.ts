import {
  constants,
  createKernelAccount,
  createKernelAccountClient,
  createZeroDevPaymasterClient,
} from "@zerodev/sdk";
import { signerToEcdsaValidator } from "@zerodev/ecdsa-validator";
import {
  formatUserOperationRequest,
  getUserOperationHash,
  type UserOperation,
  type UserOperationReceipt,
} from "viem/account-abstraction";
import { createPublicClient, defineChain, http, type Chain } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  parseEip155ChainId,
  type AccountRef,
  type Caip2,
  type Covers,
  type CreateAddressRequest,
  type ExportedKey,
  type ExportKeyRequest,
  type Family,
  type Hex,
  type ProviderConnectContext,
  type ProviderDescriptor,
  type ProviderHealth,
  type ProviderPlugin,
  type ProviderSendRequest,
  type ProviderSession,
  type SendStatus,
  type SignMessageRequest,
  type SignTypedDataRequest,
} from "../provider";
import { encryptLocalPrivateKey } from "./local";

const KEY_PREFIX = "wallet:zerodev:key:";
const IDEM_PREFIX = "wallet:zerodev:idem:";
const ADDR_PREFIX = "wallet:zerodev:addr:";

export const ENTRY_POINT_V07_ADDRESS: Hex =
  "0x0000000071727De22E5E9d8BAf0edAc6f37da032";

export const ZERODEV_PROVIDER_DESCRIPTOR: ProviderDescriptor = {
  id: "zerodev",
  name: "ZeroDev (Kernel 4337)",
  kinds: ["wallet"],
  chainTypes: { eip155: { accounts: ["smart-4337"] } },
  custody: "local",
  export: "passphrase",
  config: [
    {
      key: "projectId",
      label: "ZeroDev Project ID",
      help: "ZeroDev dashboard project ID used to construct v3 bundler/paymaster endpoints.",
      required: true,
      kind: "text",
      placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    },
    {
      key: "bundlerRpc",
      label: "Bundler RPC URL",
      help: "Optional custom ERC-4337 bundler RPC URL override.",
      required: false,
      kind: "url",
      placeholder: "https://rpc.zerodev.app/api/v3/<projectId>/chain/<chainId>",
    },
    {
      key: "paymasterRpc",
      label: "Paymaster RPC URL",
      help: "Optional custom paymaster RPC URL override.",
      required: false,
      kind: "url",
      placeholder: "https://rpc.zerodev.app/api/v2/paymaster/<projectId>",
    },
    {
      key: "sponsor",
      label: "Gas Sponsorship",
      help: "Enable ZeroDev paymaster gas sponsorship for UserOperations.",
      required: false,
      kind: "select",
      options: [
        { value: "on", label: "On" },
        { value: "off", label: "Off" },
      ],
    },
    {
      key: "chains",
      label: "Chains",
      help: "Comma-separated CAIP-2 chains to probe and serve (e.g. eip155:84532).",
      required: false,
      kind: "chains",
      placeholder: "eip155:84532",
    },
  ],
  broadcastByChain: () => "provider",
  capabilities: {
    atomicBatch: true,
    gasSponsorship: true,
    sessionKeys: true,
    signMessage: true,
    signTypedData: true,
  },
};

export interface ZeroDevPreparedPayload {
  signedUserOp: UserOperation<"0.7">;
  chain: Caip2;
  entryPoint: Hex;
}

function makeChain(chainId: number, rpcUrl: string): Chain {
  return defineChain({
    id: chainId,
    name: `eip155:${chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: { http: [rpcUrl] },
    },
  });
}

function parseConfiguredChains(raw?: string): Caip2[] {
  if (!raw || !raw.trim()) return ["eip155:84532"];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is Caip2 => /^eip155:\d+$/.test(s));
}

function resolveBundlerUrl(config: Record<string, string>, chain: Caip2): string {
  const chainId = parseEip155ChainId(chain);
  if (config.bundlerRpc) {
    return config.bundlerRpc.replace("{chainId}", String(chainId));
  }
  const projectId = config.projectId?.trim();
  if (!projectId) {
    throw new Error("ZeroDev provider requires config.projectId or config.bundlerRpc");
  }
  return `https://rpc.zerodev.app/api/v3/${projectId}/chain/${chainId}`;
}

function resolvePaymasterUrl(config: Record<string, string>, chain: Caip2): string {
  const chainId = parseEip155ChainId(chain);
  if (config.paymasterRpc) {
    return config.paymasterRpc.replace("{chainId}", String(chainId));
  }
  return resolveBundlerUrl(config, chain);
}

function resolvePublicRpcUrl(config: Record<string, string>, chain: Caip2): string {
  const chainId = parseEip155ChainId(chain);
  if (config.rpcUrl) {
    return config.rpcUrl.replace("{chainId}", String(chainId));
  }
  return resolveBundlerUrl(config, chain);
}

async function jsonRpcCall<T>(
  fetchFn: typeof globalThis.fetch,
  url: string,
  method: string,
  params: unknown[],
): Promise<T> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC ${method} failed with HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    result?: T;
    error?: { code?: number; message?: string };
  };
  if (json.error) {
    throw new Error(`RPC ${method} error: ${json.error.message ?? JSON.stringify(json.error)}`);
  }
  return json.result as T;
}

class ZeroDevProviderSession implements ProviderSession {
  readonly descriptor = ZERODEV_PROVIDER_DESCRIPTOR;
  private readonly entryPoint = constants.getEntryPoint("0.7");
  private readonly kernelVersion = constants.KERNEL_V3_1;
  private readonly coversCache = new Map<string, Covers>();

  constructor(private readonly ctx: ProviderConnectContext) {}

  private get fetchFn(): typeof globalThis.fetch {
    return this.ctx.fetch ?? globalThis.fetch;
  }

  async covers(chainType: Family, network: Caip2): Promise<Covers> {
    if (!this.descriptor.chainTypes[chainType]) {
      return { ok: false, reason: `zerodev does not hold chain type "${chainType}" for ${network}` };
    }
    if (!/^eip155:\d+$/.test(network)) {
      return { ok: false, reason: `zerodev cannot cover non-EVM network ${network}` };
    }
    const cacheKey = `${chainType}:${network}`;
    const cached = this.coversCache.get(cacheKey);
    if (cached) return cached;

    let result: Covers;
    try {
      const expectedChainId = parseEip155ChainId(network);
      const bundlerUrl = resolveBundlerUrl(this.ctx.config, network);
      const [chainIdHex, eps] = await Promise.all([
        jsonRpcCall<string>(this.fetchFn, bundlerUrl, "eth_chainId", []),
        jsonRpcCall<string[]>(this.fetchFn, bundlerUrl, "eth_supportedEntryPoints", []),
      ]);
      const actualChainId = typeof chainIdHex === "string" ? Number.parseInt(chainIdHex, 16) : Number.NaN;
      if (actualChainId !== expectedChainId) {
        result = {
          ok: false,
          reason: `zerodev bundler for ${network} answered chainId ${actualChainId}, expected ${expectedChainId}`,
        };
      } else {
        const hasV07 =
          Array.isArray(eps) &&
          eps.some((ep) => ep.toLowerCase() === ENTRY_POINT_V07_ADDRESS.toLowerCase());
        result = hasV07
          ? { ok: true }
          : {
              ok: false,
              reason: `zerodev bundler for ${network} does not support EntryPoint v0.7 (${ENTRY_POINT_V07_ADDRESS})`,
            };
      }
    } catch (err) {
      // Not cached: a bundler that is down now may be back on the next ask (P13).
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `zerodev bundler unreachable for ${network}: ${detail}` };
    }

    this.coversCache.set(cacheKey, result);
    return result;
  }

  async health(): Promise<ProviderHealth> {
    const started = performance.now();
    const chains = parseConfiguredChains(this.ctx.config.chains);
    const supportedChains: Caip2[] = [];
    const errors: string[] = [];

    for (const chain of chains) {
      try {
        const bundlerUrl = resolveBundlerUrl(this.ctx.config, chain);
        const eps = await jsonRpcCall<string[]>(
          this.fetchFn,
          bundlerUrl,
          "eth_supportedEntryPoints",
          [],
        );
        const hasV07 =
          Array.isArray(eps) &&
          eps.some(
            (ep) => ep.toLowerCase() === ENTRY_POINT_V07_ADDRESS.toLowerCase(),
          );
        if (hasV07) {
          supportedChains.push(chain);
        } else {
          errors.push(`${chain}: EntryPoint v0.7 not listed`);
        }
      } catch (err) {
        errors.push(`${chain}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const latencyMs = Math.round(performance.now() - started);
    if (supportedChains.length > 0) {
      return {
        ok: true,
        detail: `EntryPoint v0.7 supported on: ${supportedChains.join(", ")}`,
        latencyMs,
      };
    }
    return {
      ok: false,
      detail: errors.length > 0 ? errors.join("; ") : "no chains support EntryPoint v0.7",
      latencyMs,
    };
  }

  private async getOwnerKey(providerRef: string): Promise<Hex> {
    const pk = await this.ctx.secrets.get(`${KEY_PREFIX}${providerRef}`);
    if (!pk) {
      throw new Error(`ZeroDev owner key not found for ${providerRef}`);
    }
    return pk as Hex;
  }

  private async buildKernelAccount(ownerPk: Hex, chain: Caip2) {
    const chainId = parseEip155ChainId(chain);
    const rpcUrl = resolvePublicRpcUrl(this.ctx.config, chain);
    const viemChain = makeChain(chainId, rpcUrl);
    const publicClient = createPublicClient({
      chain: viemChain,
      transport: http(rpcUrl, { fetchFn: this.fetchFn }),
    });
    const owner = privateKeyToAccount(ownerPk);
    const validator = await signerToEcdsaValidator(publicClient, {
      signer: owner,
      entryPoint: this.entryPoint,
      kernelVersion: this.kernelVersion,
    });
    const account = await createKernelAccount(publicClient, {
      entryPoint: this.entryPoint,
      kernelVersion: this.kernelVersion,
      plugins: {
        sudo: validator,
      },
    });
    return { account, publicClient, viemChain };
  }

  async createAddress(req: CreateAddressRequest): Promise<AccountRef> {
    if (!this.descriptor.chainTypes[req.chainType]) {
      throw new Error(`ZeroDev provider only supports eip155, got ${req.chainType}`);
    }
    const chain: Caip2 =
      req.chain ?? parseConfiguredChains(this.ctx.config.chains)[0] ?? "eip155:84532";

    const idemKey = `${IDEM_PREFIX}${req.idempotencyKey}`;
    const existingRef = await this.ctx.secrets.get(idemKey);
    if (existingRef) {
      const existingAddr = await this.ctx.secrets.get(`${ADDR_PREFIX}${existingRef}`);
      if (existingAddr) {
        return {
          providerRef: existingRef,
          address: existingAddr as Hex,
          family: "eip155",
          accountType: "smart-4337",
        };
      }
      const existingPk = await this.getOwnerKey(existingRef);
      const { account } = await this.buildKernelAccount(existingPk, chain);
      await this.ctx.secrets.set(`${ADDR_PREFIX}${existingRef}`, account.address);
      return {
        providerRef: existingRef,
        address: account.address,
        family: "eip155",
        accountType: "smart-4337",
      };
    }

    const pk = generatePrivateKey();
    const { account } = await this.buildKernelAccount(pk, chain);
    const providerRef = `zerodev_${account.address.toLowerCase()}`;
    await this.ctx.secrets.set(`${KEY_PREFIX}${providerRef}`, pk);
    await this.ctx.secrets.set(`${ADDR_PREFIX}${providerRef}`, account.address);
    await this.ctx.secrets.set(idemKey, providerRef);

    return {
      providerRef,
      address: account.address,
      family: "eip155",
      accountType: "smart-4337",
    };
  }

  async send(req: ProviderSendRequest): Promise<{ id: string; userOpHash?: Hex }> {
    if (req.payload.length === 0) {
      throw new Error("send requires at least one call");
    }
    const chainId = parseEip155ChainId(req.network);
    const bundlerUrl = resolveBundlerUrl(this.ctx.config, req.network);
    const ownerPk = await this.getOwnerKey(req.account.providerRef);
    const { account, publicClient, viemChain } = await this.buildKernelAccount(
      ownerPk,
      req.network,
    );

    const sponsorEnabled =
      this.ctx.config.sponsor === "on" || Boolean(req.sponsor);

    const paymaster = sponsorEnabled
      ? {
          getPaymasterData: async (userOperation: Parameters<ReturnType<typeof createZeroDevPaymasterClient>["sponsorUserOperation"]>[0]["userOperation"]) => {
            const pm = createZeroDevPaymasterClient({
              chain: viemChain,
              transport: http(resolvePaymasterUrl(this.ctx.config, req.network), {
                fetchFn: this.fetchFn,
              }),
            });
            return pm.sponsorUserOperation({ userOperation });
          },
        }
      : undefined;

    const kernelClient = createKernelAccountClient({
      account,
      chain: viemChain,
      bundlerTransport: http(bundlerUrl, { fetchFn: this.fetchFn }),
      client: publicClient,
      paymaster,
    });

    const unsigned = (await kernelClient.prepareUserOperation({
      account,
      calls: req.payload.map((c) => ({
        to: c.to,
        data: c.data ?? "0x",
        value: c.value ?? 0n,
      })),
    })) as UserOperation<"0.7">;

    const signature = await account.signUserOperation({
      ...unsigned,
      chainId,
    });

    const signedUserOp: UserOperation<"0.7"> = {
      ...unsigned,
      signature,
    };

    const userOpHash = getUserOperationHash({
      chainId,
      entryPointAddress: this.entryPoint.address,
      entryPointVersion: "0.7",
      userOperation: signedUserOp,
    });

    // Notify caller BEFORE submitting so the deterministic userOpHash is persisted first (wallet.4).
    req.onPrepared?.({ id: userOpHash, userOpHash });

    const rpcUserOp = formatUserOperationRequest(signedUserOp);
    const hash = await jsonRpcCall<Hex>(
      this.fetchFn,
      bundlerUrl,
      "eth_sendUserOperation",
      [rpcUserOp, this.entryPoint.address],
    );
    if (hash.toLowerCase() !== userOpHash.toLowerCase()) {
      throw new Error(
        `Bundler returned userOpHash ${hash} which does not match prepared hash ${userOpHash}`,
      );
    }
    return { id: hash, userOpHash: hash };
  }

  async status(id: string, chain: Caip2): Promise<SendStatus> {
    const bundlerUrl = resolveBundlerUrl(this.ctx.config, chain);
    let raw: UserOperationReceipt | null = null;
    try {
      raw = await jsonRpcCall<UserOperationReceipt | null>(
        this.fetchFn,
        bundlerUrl,
        "eth_getUserOperationReceipt",
        [id],
      );
    } catch {
      return { id, state: "pending" };
    }

    if (!raw) {
      return { id, state: "pending" };
    }

    const actualGasCost = BigInt(raw.actualGasCost ?? 0);
    const actualGasUsed = BigInt(raw.actualGasUsed ?? 0);
    const effectiveGasPrice =
      actualGasUsed > 0n ? actualGasCost / actualGasUsed : 0n;
    const txHash = raw.receipt?.transactionHash as Hex | undefined;
    const blockNumber =
      raw.receipt?.blockNumber !== undefined
        ? BigInt(raw.receipt.blockNumber)
        : undefined;

    return {
      id,
      state: raw.success ? "confirmed" : "failed",
      txHash,
      blockNumber,
      gasUsed: actualGasUsed,
      effectiveGasPrice,
      detail: `actualGasCost=${actualGasCost.toString()}`,
    };
  }

  async signMessage(req: SignMessageRequest): Promise<Hex> {
    const pk = await this.getOwnerKey(req.account.providerRef);
    const owner = privateKeyToAccount(pk);
    const message =
      typeof req.message === "string" ? req.message : { raw: req.message };
    return owner.signMessage({ message });
  }

  async signTypedData(req: SignTypedDataRequest): Promise<Hex> {
    const pk = await this.getOwnerKey(req.account.providerRef);
    const owner = privateKeyToAccount(pk);
    return owner.signTypedData({
      domain: req.domain,
      types: req.types,
      primaryType: req.primaryType,
      message: req.message,
    });
  }

  async exportKey(req: ExportKeyRequest): Promise<ExportedKey> {
    if (!req.passphrase) {
      throw new Error("ZeroDev provider exportKey requires a passphrase");
    }
    const pk = await this.getOwnerKey(req.account.providerRef);
    return encryptLocalPrivateKey(pk, req.passphrase);
  }
}

export const zerodevProviderPlugin: ProviderPlugin = {
  descriptor: ZERODEV_PROVIDER_DESCRIPTOR,
  connect(ctx: ProviderConnectContext): ProviderSession {
    return new ZeroDevProviderSession(ctx);
  },
};
