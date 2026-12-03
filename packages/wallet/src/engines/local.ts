import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildAtomicSelfCall } from "../chain-types/evm/calibur";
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
  type SignMessageRequest,
  type SignTypedDataRequest,
} from "../engine";

const KEY_PREFIX = "wallet:local:key:";
const IDEM_PREFIX = "wallet:local:idem:";

export const LOCAL_ENGINE_DESCRIPTOR: EngineDescriptor = {
  id: "local",
  name: "Local Keychain",
  kinds: ["wallet"],
  families: ["eip155"],
  chains: "any",
  custody: "local",
  account: "eip7702",
  export: "passphrase",
  config: [],
  broadcastByChain: () => "host",
  capabilities: {
    atomicBatch: true,
    gasSponsorship: false,
    sessionKeys: false,
    signMessage: true,
    signTypedData: true,
  },
};

export function encryptLocalPrivateKey(
  privateKey: Hex,
  passphrase: string,
): ExportedKey {
  if (!passphrase || passphrase.length < 8) {
    throw new Error("Passphrase must be at least 8 characters");
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(privateKey, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    mode: "passphrase",
    algorithm: "aes-256-gcm",
    kdf: "scrypt",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

export function decryptLocalExportedKey(
  exported: ExportedKey,
  passphrase: string,
): Hex {
  if (exported.mode !== "passphrase" || !exported.salt || !exported.iv || !exported.tag) {
    throw new Error("Invalid passphrase-encrypted export envelope");
  }
  const salt = Buffer.from(exported.salt, "base64");
  const iv = Buffer.from(exported.iv, "base64");
  const tag = Buffer.from(exported.tag, "base64");
  const key = scryptSync(passphrase, salt, 32);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(exported.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return plaintext as Hex;
}

class LocalEngineSession implements EngineSession {
  readonly descriptor = LOCAL_ENGINE_DESCRIPTOR;

  constructor(private readonly ctx: EngineConnectContext) {}

  async health(): Promise<EngineHealth> {
    const started = performance.now();
    try {
      const probeKey = "wallet:local:health-probe";
      await this.ctx.secrets.get(probeKey);
      return {
        ok: true,
        detail: "local secret store reachable",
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
    if (req.family !== "eip155") {
      throw new Error(`Local engine only supports eip155, got ${req.family}`);
    }
    const idemKey = `${IDEM_PREFIX}${req.idempotencyKey}`;
    const existingRef = await this.ctx.secrets.get(idemKey);
    if (existingRef) {
      const existingPk = await this.ctx.secrets.get(`${KEY_PREFIX}${existingRef}`);
      if (existingPk) {
        const account = privateKeyToAccount(existingPk as Hex);
        return {
          engineRef: existingRef,
          address: account.address,
          family: "eip155",
          accountType: "eip7702",
        };
      }
    }

    const pk = generatePrivateKey();
    const account = privateKeyToAccount(pk);
    const engineRef = `local_${account.address.toLowerCase()}`;
    await this.ctx.secrets.set(`${KEY_PREFIX}${engineRef}`, pk);
    await this.ctx.secrets.set(idemKey, engineRef);

    return {
      engineRef,
      address: account.address,
      family: "eip155",
      accountType: "eip7702",
    };
  }

  private async getAccount(engineRef: string) {
    const pk = await this.ctx.secrets.get(`${KEY_PREFIX}${engineRef}`);
    if (!pk) {
      throw new Error(`Local key not found for ${engineRef}`);
    }
    return { pk: pk as Hex, account: privateKeyToAccount(pk as Hex) };
  }

  async prepare(req: PrepareRequest): Promise<PreparedSend> {
    if (req.calls.length === 0) {
      throw new Error("prepare requires at least one call");
    }
    const chainId = parseEip155ChainId(req.chain);
    const { account } = await this.getAccount(req.account.engineRef);

    const hasAuth = Boolean(req.authorizationList && req.authorizationList.length > 0);
    const isBatch = req.calls.length > 1 || hasAuth;
    const outerCall = isBatch
      ? buildAtomicSelfCall(account.address, req.calls)
      : req.calls[0]!;

    const defaultGas = isBatch ? 500_000n : outerCall.data && outerCall.data !== "0x" ? 150_000n : 21_000n;
    const gas = req.gasLimit ?? defaultGas;
    const maxFeePerGas = req.maxFeePerGas ?? 1_000_000_000n;
    const maxPriorityFeePerGas = req.maxPriorityFeePerGas ?? 1_000_000_000n;
    const nonce = req.nonce ?? 0;

    let signedBytes: Hex;
    if (hasAuth) {
      const signedAuthList = [];
      for (const auth of req.authorizationList!) {
        const signed = await account.signAuthorization({
          contractAddress: auth.address,
          chainId: auth.chainId,
          nonce: auth.nonce,
        });
        signedAuthList.push(signed);
      }
      signedBytes = await account.signTransaction({
        chainId,
        to: outerCall.to,
        data: outerCall.data ?? "0x",
        value: outerCall.value ?? 0n,
        nonce,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        authorizationList: signedAuthList,
        type: "eip7702",
      });
    } else {
      signedBytes = await account.signTransaction({
        chainId,
        to: outerCall.to,
        data: outerCall.data ?? "0x",
        value: outerCall.value ?? 0n,
        nonce,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        type: "eip1559",
      });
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
    // Host broadcasts for broadcast === "host"; submit is a no-op returning the txHash.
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

  async signMessage(req: SignMessageRequest): Promise<Hex> {
    const { account } = await this.getAccount(req.account.engineRef);
    const message =
      typeof req.message === "string" ? req.message : { raw: req.message };
    return account.signMessage({ message });
  }

  async signTypedData(req: SignTypedDataRequest): Promise<Hex> {
    const { account } = await this.getAccount(req.account.engineRef);
    return account.signTypedData({
      domain: req.domain,
      types: req.types,
      primaryType: req.primaryType,
      message: req.message,
    });
  }

  async exportKey(req: ExportKeyRequest): Promise<ExportedKey> {
    if (!req.passphrase) {
      throw new Error("Local engine exportKey requires a passphrase");
    }
    const { pk } = await this.getAccount(req.account.engineRef);
    return encryptLocalPrivateKey(pk, req.passphrase);
  }
}

export const localEnginePlugin: EnginePlugin = {
  descriptor: LOCAL_ENGINE_DESCRIPTOR,
  connect(ctx: EngineConnectContext): EngineSession {
    return new LocalEngineSession(ctx);
  },
};
