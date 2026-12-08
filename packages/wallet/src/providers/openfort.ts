import {
  configure,
  createBackendWallet,
  exportPrivateKey,
  getAccountsV2,
  sign as openfortSign,
} from "@openfort/openfort-node";
import {
  keccak256,
  serializeTransaction,
  type SignedAuthorization,
  type TransactionSerializableEIP1559,
  type TransactionSerializableEIP7702,
} from "viem";
import { hashAuthorization } from "viem/utils";
import {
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
  type ProviderSession,
  type SendStatus,
  type SignedTx,
  type UnsignedTx,
} from "../provider";

export const DEFAULT_OPENFORT_BASE_URL = "https://api.openfort.io";

export const OPENFORT_PROVIDER_DESCRIPTOR: ProviderDescriptor = {
  id: "openfort",
  name: "Openfort Backend Wallets",
  kinds: ["wallet"],
  chainTypes: { eip155: { accounts: ["eip7702"] } },
  custody: "remote-tee",
  export: "browser-sealed",
  config: [
    {
      key: "apiSecretKey",
      label: "API Secret Key",
      help: "Openfort secret key (sk_live_... or sk_test_...)",
      required: true,
      kind: "secret",
      placeholder: "sk_live_...",
    },
    {
      key: "walletSecret",
      label: "Wallet Secret",
      help: "Openfort wallet authentication secret for backend wallets",
      required: true,
      kind: "secret",
      placeholder: "ws_...",
    },
    {
      key: "baseUrl",
      label: "API Base URL",
      help: "Optional custom Openfort API endpoint",
      required: false,
      kind: "url",
      placeholder: DEFAULT_OPENFORT_BASE_URL,
    },
  ],
  broadcastByChain: () => "host",
  capabilities: {
    atomicBatch: true,
    gasSponsorship: false,
    sessionKeys: false,
    signMessage: false,
    signTypedData: false,
  },
};

function parseSignatureHex(sigHex: string): { r: Hex; s: Hex; yParity: number } {
  const clean = sigHex.startsWith("0x") ? sigHex.slice(2) : sigHex;
  if (clean.length !== 130) {
    throw new Error(`Unexpected ECDSA signature length: ${clean.length} hex chars`);
  }
  const r = `0x${clean.slice(0, 64)}` as Hex;
  const s = `0x${clean.slice(64, 128)}` as Hex;
  const vByte = Number.parseInt(clean.slice(128, 130), 16);
  const yParity = vByte >= 27 ? vByte - 27 : vByte;
  return { r, s, yParity };
}

class OpenfortProviderSession implements ProviderSession {
  readonly descriptor = OPENFORT_PROVIDER_DESCRIPTOR;
  private readonly apiSecretKey: string;
  private readonly walletSecret: string;
  private readonly basePath: string;

  constructor(ctx: ProviderConnectContext) {
    const apiSecretKey = ctx.config["apiSecretKey"];
    const walletSecret = ctx.config["walletSecret"];
    if (!apiSecretKey) {
      throw new Error("Openfort provider requires apiSecretKey");
    }
    if (!walletSecret) {
      throw new Error("Openfort provider requires walletSecret");
    }
    this.apiSecretKey = apiSecretKey;
    this.walletSecret = walletSecret;
    this.basePath = ctx.config["baseUrl"] || DEFAULT_OPENFORT_BASE_URL;
  }

  /**
   * Configures a fresh Axios instance (`@openfort/openfort-node` `dist/index.mjs:430`)
   * and invokes the SDK function in the same synchronous tick, before its first await
   * (`openfortApiClient` reads the module-global `axiosInstance` synchronously at
   * `dist/index.mjs:734`). This is safe only while the SDK reads `axiosInstance` before
   * its first await; `packages/wallet/tests/openfort.test.ts` guards this invariant.
   */
  private call<T>(fn: () => Promise<T>): Promise<T> {
    configure({
      apiKey: this.apiSecretKey,
      walletSecret: this.walletSecret,
      basePath: this.basePath,
    });
    return fn();
  }

  async health(): Promise<ProviderHealth> {
    const started = performance.now();
    try {
      await this.call(() => getAccountsV2({ limit: 1 }));
      return {
        ok: true,
        detail: "Openfort API reachable",
        latencyMs: Math.round(performance.now() - started),
      };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        latencyMs: Math.round(performance.now() - started),
      };
    }
  }

  /**
   * `@openfort/openfort-node@0.14.1` has no endpoint listing signing chains (`listChains` at
   * `dist/index.d.ts:10498` is for fiat funding only). Openfort signs raw secp256k1 digests
   * and the host broadcasts, so coverage is answered from the provider's declared chainTypes.
   */
  async covers(chainType: Family, network: Caip2): Promise<Covers> {
    if (!this.descriptor.chainTypes[chainType]) {
      return {
        ok: false,
        reason: `openfort does not hold chain type "${chainType}" for ${network} (not asked of Openfort API)`,
      };
    }
    if (!/^eip155:\d+$/.test(network)) {
      return {
        ok: false,
        reason: `openfort cannot cover non-EVM network ${network} (not asked of Openfort API)`,
      };
    }
    return { ok: true };
  }

  async createAddress(req: CreateAddressRequest): Promise<AccountRef> {
    if (!this.descriptor.chainTypes[req.chainType]) {
      throw new Error(`Openfort provider does not support family "${req.chainType}"`);
    }
    // Use low-level createBackendWallet so X-Idempotency-Key is actually sent!
    const created = await this.call(() =>
      createBackendWallet(
        { chainType: "EVM" },
        { idempotencyKey: req.idempotencyKey },
      ),
    );

    return {
      providerRef: created.id,
      address: created.address as Hex,
      family: req.chainType,
      accountType: "eip7702",
    };
  }

  async sign(chainType: Family, unsigned: UnsignedTx): Promise<SignedTx> {
    if (!this.descriptor.chainTypes[chainType] || !("type" in unsigned)) {
      throw new Error(`Openfort provider does not support family "${chainType}"`);
    }

    let signedBytes: Hex;
    if (unsigned.type === "eip7702" && unsigned.authorizationList && unsigned.authorizationList.length > 0) {
      const signedAuthList: SignedAuthorization[] = [];
      for (const auth of unsigned.authorizationList) {
        const authHash = hashAuthorization({
          contractAddress: auth.address,
          chainId: auth.chainId,
          nonce: auth.nonce,
        });
        const authSig = await this.call(() =>
          openfortSign(unsigned.account.providerRef, {
            data: authHash,
          }),
        );
        const { r, s, yParity } = parseSignatureHex(authSig.signature);
        signedAuthList.push({
          address: auth.address,
          chainId: auth.chainId,
          nonce: auth.nonce,
          r,
          s,
          yParity,
        });
      }

      const tx: TransactionSerializableEIP7702 = {
        type: "eip7702",
        chainId: unsigned.chainId,
        to: unsigned.to,
        data: unsigned.data,
        value: unsigned.value,
        nonce: unsigned.nonce,
        gas: unsigned.gas,
        maxFeePerGas: unsigned.maxFeePerGas,
        maxPriorityFeePerGas: unsigned.maxPriorityFeePerGas,
        authorizationList: signedAuthList,
      };
      const unsignedSerialized = serializeTransaction(tx);
      const txHashToSign = keccak256(unsignedSerialized);
      const sigResp = await this.call(() =>
        openfortSign(unsigned.account.providerRef, {
          data: txHashToSign,
        }),
      );
      const { r, s, yParity } = parseSignatureHex(sigResp.signature);
      signedBytes = serializeTransaction(tx, { r, s, yParity });
    } else {
      const tx: TransactionSerializableEIP1559 = {
        type: "eip1559",
        chainId: unsigned.chainId,
        to: unsigned.to,
        data: unsigned.data,
        value: unsigned.value,
        nonce: unsigned.nonce,
        gas: unsigned.gas,
        maxFeePerGas: unsigned.maxFeePerGas,
        maxPriorityFeePerGas: unsigned.maxPriorityFeePerGas,
      };
      const unsignedSerialized = serializeTransaction(tx);
      const txHashToSign = keccak256(unsignedSerialized);
      const sigResp = await this.call(() =>
        openfortSign(unsigned.account.providerRef, {
          data: txHashToSign,
        }),
      );
      const { r, s, yParity } = parseSignatureHex(sigResp.signature);
      signedBytes = serializeTransaction(tx, { r, s, yParity });
    }

    return { signedBytes, id: keccak256(signedBytes) };
  }

  async status(id: string): Promise<SendStatus> {
    return {
      id,
      state: "unknown",
      txHash: id as Hex,
      detail: "status for host-broadcast transactions is queried from the chain node",
    };
  }

  async exportKey(req: ExportKeyRequest): Promise<ExportedKey> {
    if (!req.browserPublicKey) {
      throw new Error(
        "Openfort exportKey requires browserPublicKey (base64 SPKI DER RSA-4096 public key)",
      );
    }
    const encryptionKey = req.browserPublicKey;
    // Low-level exportPrivateKey returns sealed ciphertext; NEVER decrypt in Node!
    const resp = await this.call(() =>
      exportPrivateKey(req.account.providerRef, {
        encryptionKey,
      }),
    );

    return {
      mode: "browser-sealed",
      algorithm: "RSA-OAEP-SHA256",
      ciphertext: resp.encryptedPrivateKey,
    };
  }
}

export const openfortProviderPlugin: ProviderPlugin = {
  descriptor: OPENFORT_PROVIDER_DESCRIPTOR,
  connect(ctx: ProviderConnectContext): ProviderSession {
    return new OpenfortProviderSession(ctx);
  },
};
