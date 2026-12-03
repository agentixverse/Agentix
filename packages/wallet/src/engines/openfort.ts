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
import { buildAtomicSelfCall } from "../calibur";
import {
  parseEip155ChainId,
  type AccountRef,
  type CreateAccountRequest,
  type EngineConnectContext,
  type EngineDescriptor,
  type EngineHealth,
  type EnginePlugin,
  type EngineSession,
  type ExportedKey,
  type ExportKeyRequest,
  type Hex,
  type PreparedSend,
  type PrepareRequest,
  type SendStatus,
} from "../engine";

export const DEFAULT_OPENFORT_BASE_URL = "https://api.openfort.io";

export const OPENFORT_ENGINE_DESCRIPTOR: EngineDescriptor = {
  id: "openfort",
  name: "Openfort Backend Wallets",
  kinds: ["wallet"],
  families: ["eip155", "solana"],
  chains: "any",
  custody: "remote-tee",
  account: "eip7702",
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
    signMessage: true,
    signTypedData: true,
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

class OpenfortEngineSession implements EngineSession {
  readonly descriptor = OPENFORT_ENGINE_DESCRIPTOR;
  private readonly apiSecretKey: string;
  private readonly walletSecret: string;
  private readonly basePath: string;

  constructor(ctx: EngineConnectContext) {
    const apiSecretKey = ctx.config["apiSecretKey"];
    const walletSecret = ctx.config["walletSecret"];
    if (!apiSecretKey) {
      throw new Error("Openfort engine requires apiSecretKey");
    }
    if (!walletSecret) {
      throw new Error("Openfort engine requires walletSecret");
    }
    this.apiSecretKey = apiSecretKey;
    this.walletSecret = walletSecret;
    this.basePath = ctx.config["baseUrl"] || DEFAULT_OPENFORT_BASE_URL;
  }

  private applyClientConfig(): void {
    configure({
      apiKey: this.apiSecretKey,
      walletSecret: this.walletSecret,
      basePath: this.basePath,
    });
  }

  async health(): Promise<EngineHealth> {
    const started = performance.now();
    try {
      this.applyClientConfig();
      await getAccountsV2({ limit: 1 });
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

  async createAccount(req: CreateAccountRequest): Promise<AccountRef> {
    this.applyClientConfig();
    const chainType = req.family === "solana" ? "SVM" : "EVM";
    // Use low-level createBackendWallet so X-Idempotency-Key is actually sent!
    const created = await createBackendWallet(
      { chainType },
      { idempotencyKey: req.idempotencyKey },
    );

    return {
      engineRef: created.id,
      address: created.address as Hex,
      family: req.family,
      accountType: "eip7702",
    };
  }

  async prepare(req: PrepareRequest): Promise<PreparedSend> {
    if (req.calls.length === 0) {
      throw new Error("prepare requires at least one call");
    }
    this.applyClientConfig();
    const chainId = parseEip155ChainId(req.chain);

    const hasAuth = Boolean(req.authorizationList && req.authorizationList.length > 0);
    const isBatch = req.calls.length > 1 || hasAuth;
    const outerCall = isBatch
      ? buildAtomicSelfCall(req.account.address, req.calls)
      : req.calls[0]!;

    const defaultGas = isBatch ? 500_000n : outerCall.data && outerCall.data !== "0x" ? 150_000n : 21_000n;
    const gas = req.gasLimit ?? defaultGas;
    const maxFeePerGas = req.maxFeePerGas ?? 1_000_000_000n;
    const maxPriorityFeePerGas = req.maxPriorityFeePerGas ?? 1_000_000_000n;
    const nonce = req.nonce ?? 0;

    let signedBytes: Hex;
    if (hasAuth) {
      const signedAuthList: SignedAuthorization[] = [];
      for (const auth of req.authorizationList!) {
        const authHash = hashAuthorization({
          contractAddress: auth.address,
          chainId: auth.chainId,
          nonce: auth.nonce,
        });
        const authSig = await openfortSign(req.account.engineRef, {
          data: authHash,
        });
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
        chainId,
        to: outerCall.to,
        data: outerCall.data ?? "0x",
        value: outerCall.value ?? 0n,
        nonce,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        authorizationList: signedAuthList,
      };
      const unsignedSerialized = serializeTransaction(tx);
      const txHashToSign = keccak256(unsignedSerialized);
      const sigResp = await openfortSign(req.account.engineRef, {
        data: txHashToSign,
      });
      const { r, s, yParity } = parseSignatureHex(sigResp.signature);
      signedBytes = serializeTransaction(tx, { r, s, yParity });
    } else {
      const tx: TransactionSerializableEIP1559 = {
        type: "eip1559",
        chainId,
        to: outerCall.to,
        data: outerCall.data ?? "0x",
        value: outerCall.value ?? 0n,
        nonce,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
      };
      const unsignedSerialized = serializeTransaction(tx);
      const txHashToSign = keccak256(unsignedSerialized);
      const sigResp = await openfortSign(req.account.engineRef, {
        data: txHashToSign,
      });
      const { r, s, yParity } = parseSignatureHex(sigResp.signature);
      signedBytes = serializeTransaction(tx, { r, s, yParity });
    }

    const txHash = keccak256(signedBytes);
    return {
      id: txHash,
      broadcast: "host",
      payload: { signedBytes },
      signedBytes,
      txHash,
    };
  }

  async submit(prepared: PreparedSend): Promise<{ id: string }> {
    return { id: prepared.id };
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
    this.applyClientConfig();
    // Low-level exportPrivateKey returns sealed ciphertext; NEVER decrypt in Node!
    const resp = await exportPrivateKey(req.account.engineRef, {
      encryptionKey: req.browserPublicKey,
    });

    return {
      mode: "browser-sealed",
      algorithm: "RSA-OAEP-SHA256",
      ciphertext: resp.encryptedPrivateKey,
    };
  }
}

export const openfortEnginePlugin: EnginePlugin = {
  descriptor: OPENFORT_ENGINE_DESCRIPTOR,
  connect(ctx: EngineConnectContext): EngineSession {
    return new OpenfortEngineSession(ctx);
  },
};
