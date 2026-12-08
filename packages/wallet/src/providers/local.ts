import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  sign as cryptoSign,
} from "node:crypto";
import { getAddressDecoder } from "@solana/kit";
import { keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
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
  type SignMessageRequest,
  type SignTypedDataRequest,
  type UnsignedTx,
} from "../provider";

function encodeCompactU16(value: number): Uint8Array {
  const bytes: number[] = [];
  let rem = value;
  do {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem > 0) elem |= 0x80;
    bytes.push(elem);
  } while (rem > 0);
  return Uint8Array.from(bytes);
}

function decodeCompactU16(bytes: Uint8Array, offset = 0): { value: number; nextOffset: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  for (let i = 0; i < 3; i++) {
    if (pos >= bytes.length) throw new Error("Truncated compact-u16 in Solana wire transaction");
    const b = bytes[pos++]!;
    value |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value, nextOffset: pos };
    shift += 7;
  }
  throw new Error("Invalid compact-u16 in Solana wire transaction");
}

function readNumRequiredSignatures(messageBytes: Uint8Array): number {
  if (messageBytes.length < 3) {
    throw new Error("Solana transaction messageBytes is too short");
  }
  const first = messageBytes[0]!;
  // Versioned message: MSB set (0x80 | version), followed by header byte 0 = numRequiredSignatures.
  // Legacy message: byte 0 = numRequiredSignatures.
  const count = (first & 0x80) !== 0 ? messageBytes[1]! : first;
  if (count < 1) {
    throw new Error(`Solana transaction message declares invalid numRequiredSignatures (${count})`);
  }
  return count;
}

const KEY_PREFIX = "wallet:local:key:";
const IDEM_PREFIX = "wallet:local:idem:";

export const LOCAL_PROVIDER_DESCRIPTOR: ProviderDescriptor = {
  id: "local",
  name: "Local Keychain",
  kinds: ["wallet"],
  chainTypes: {
    eip155: { accounts: ["eip7702"] },
    solana: { accounts: ["keypair"] },
  },
  custody: "local",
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

class LocalProviderSession implements ProviderSession {
  readonly descriptor = LOCAL_PROVIDER_DESCRIPTOR;

  constructor(private readonly ctx: ProviderConnectContext) {}

  async health(): Promise<ProviderHealth> {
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

  async covers(chainType: Family, network: Caip2): Promise<Covers> {
    if (!this.descriptor.chainTypes[chainType]) {
      return { ok: false, reason: `local does not hold chain type "${chainType}" for ${network}` };
    }
    if (chainType === "eip155" && !/^eip155:\d+$/.test(network)) {
      return { ok: false, reason: `local cannot cover non-EVM network ${network}` };
    }
    if (chainType === "solana" && !/^solana:[1-9A-HJ-NP-Za-km-z]{16,44}$/.test(network)) {
      return { ok: false, reason: `local cannot cover invalid Solana network ${network}` };
    }
    return { ok: true };
  }

  async createAddress(req: CreateAddressRequest): Promise<AccountRef> {
    if (!this.descriptor.chainTypes[req.chainType]) {
      throw new Error(`Local provider does not support chainType ${req.chainType}`);
    }
    const idemKey = `${IDEM_PREFIX}${req.idempotencyKey}`;
    const existingRef = await this.ctx.secrets.get(idemKey);
    if (req.chainType === "solana") {
      const solAddrDecoder = getAddressDecoder();
      if (existingRef) {
        const existingPkHex = await this.ctx.secrets.get(`${KEY_PREFIX}${existingRef}`);
        if (existingPkHex) {
          const raw = Buffer.from(existingPkHex.replace(/^0x/i, ""), "hex");
          const pubkey = raw.subarray(32, 64);
          return {
            providerRef: existingRef,
            address: solAddrDecoder.decode(pubkey) as Hex,
            family: "solana",
            accountType: "keypair",
          };
        }
      }
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" });
      const spki = publicKey.export({ type: "spki", format: "der" });
      const seed32 = pkcs8.subarray(pkcs8.length - 32);
      const pub32 = spki.subarray(spki.length - 32);
      const keypair64Hex = `0x${Buffer.concat([seed32, pub32]).toString("hex")}`;
      const providerRef = `local_sol_${randomBytes(12).toString("hex")}`;
      await this.ctx.secrets.set(`${KEY_PREFIX}${providerRef}`, keypair64Hex);
      await this.ctx.secrets.set(idemKey, providerRef);
      return {
        providerRef,
        address: solAddrDecoder.decode(pub32) as Hex,
        family: "solana",
        accountType: "keypair",
      };
    }
    if (existingRef) {
      const existingPk = await this.ctx.secrets.get(`${KEY_PREFIX}${existingRef}`);
      if (existingPk) {
        const account = privateKeyToAccount(existingPk as Hex);
        return {
          providerRef: existingRef,
          address: account.address,
          family: "eip155",
          accountType: "eip7702",
        };
      }
    }

    const pk = generatePrivateKey();
    const account = privateKeyToAccount(pk);
    const providerRef = `local_${account.address.toLowerCase()}`;
    await this.ctx.secrets.set(`${KEY_PREFIX}${providerRef}`, pk);
    await this.ctx.secrets.set(idemKey, providerRef);

    return {
      providerRef,
      address: account.address,
      family: "eip155",
      accountType: "eip7702",
    };
  }

  private async getAccount(providerRef: string) {
    const pk = await this.ctx.secrets.get(`${KEY_PREFIX}${providerRef}`);
    if (!pk) {
      throw new Error(`Local key not found for ${providerRef}`);
    }
    return { pk: pk as Hex, account: privateKeyToAccount(pk as Hex) };
  }

  async sign(chainType: Family, unsigned: UnsignedTx): Promise<SignedTx> {
    if (!this.descriptor.chainTypes[chainType]) {
      throw new Error(`Local provider does not support signing for ${chainType}`);
    }
    if (chainType === "solana") {
      if (!("messageBytes" in unsigned) || !(unsigned.messageBytes instanceof Uint8Array) || unsigned.messageBytes.length === 0) {
        throw new Error("Local Solana signing requires non-empty serialized messageBytes");
      }
      const rawHex = await this.ctx.secrets.get(`${KEY_PREFIX}${unsigned.account.providerRef}`);
      if (!rawHex) throw new Error(`Local key not found for ${unsigned.account.providerRef}`);
      const raw = Buffer.from(rawHex.replace(/^0x/i, ""), "hex");
      const seed32 = raw.subarray(0, 32);
      const pkcs8Header = Buffer.from("302e020100300506032b657004220420", "hex");
      const privKey = createPrivateKey({
        key: Buffer.concat([pkcs8Header, seed32]),
        format: "der",
        type: "pkcs8",
      });
      const msgBytes = unsigned.messageBytes;
      const numRequiredSignatures =
        unsigned.numRequiredSignatures ?? readNumRequiredSignatures(msgBytes);
      const signerIndex = unsigned.signerIndex ?? 0;
      if (signerIndex < 0 || signerIndex >= numRequiredSignatures) {
        throw new Error(
          `Solana signerIndex ${signerIndex} is out of bounds for numRequiredSignatures=${numRequiredSignatures}`,
        );
      }

      const sig = cryptoSign(null, msgBytes, privKey);
      const sigSlots = new Uint8Array(numRequiredSignatures * 64);

      if (unsigned.wireTransactionBytes instanceof Uint8Array && unsigned.wireTransactionBytes.length > 0) {
        const { value: existingCount, nextOffset } = decodeCompactU16(unsigned.wireTransactionBytes, 0);
        if (existingCount !== numRequiredSignatures) {
          throw new Error(
            `Wire transaction signature count (${existingCount}) does not match numRequiredSignatures (${numRequiredSignatures})`,
          );
        }
        const sigsEnd = nextOffset + existingCount * 64;
        if (sigsEnd > unsigned.wireTransactionBytes.length) {
          throw new Error("Truncated signature slots in Solana wire transaction");
        }
        sigSlots.set(unsigned.wireTransactionBytes.subarray(nextOffset, sigsEnd), 0);
      }

      sigSlots.set(sig, signerIndex * 64);
      const wire = Buffer.concat([
        Buffer.from(encodeCompactU16(numRequiredSignatures)),
        Buffer.from(sigSlots),
        Buffer.from(msgBytes),
      ]);
      const signedBytes: Hex = `0x${wire.toString("hex")}`;
      const id: Hex = `0x${sig.toString("hex")}`;
      return { signedBytes, id };
    }
    if (!("type" in unsigned)) {
      throw new Error(`Expected UnsignedEvmTx for chainType "${chainType}"`);
    }
    const { account } = await this.getAccount(unsigned.account.providerRef);

    let signedBytes: Hex;
    if (unsigned.type === "eip7702" && unsigned.authorizationList && unsigned.authorizationList.length > 0) {
      const signedAuthList = [];
      for (const auth of unsigned.authorizationList) {
        const signed = await account.signAuthorization({
          contractAddress: auth.address,
          chainId: auth.chainId,
          nonce: auth.nonce,
        });
        signedAuthList.push(signed);
      }
      signedBytes = await account.signTransaction({
        chainId: unsigned.chainId,
        to: unsigned.to,
        data: unsigned.data,
        value: unsigned.value,
        nonce: unsigned.nonce,
        gas: unsigned.gas,
        maxFeePerGas: unsigned.maxFeePerGas,
        maxPriorityFeePerGas: unsigned.maxPriorityFeePerGas,
        authorizationList: signedAuthList,
        type: "eip7702",
      });
    } else {
      signedBytes = await account.signTransaction({
        chainId: unsigned.chainId,
        to: unsigned.to,
        data: unsigned.data,
        value: unsigned.value,
        nonce: unsigned.nonce,
        gas: unsigned.gas,
        maxFeePerGas: unsigned.maxFeePerGas,
        maxPriorityFeePerGas: unsigned.maxPriorityFeePerGas,
        type: "eip1559",
      });
    }

    return { signedBytes, id: keccak256(signedBytes) };
  }

  async status(id: string): Promise<SendStatus> {
    return {
      id,
      state: "unknown",
      txHash: id.startsWith("0x") ? `0x${id.slice(2)}` : undefined,
      detail: "status for host-broadcast transactions is queried from the chain node",
    };
  }

  async signMessage(req: SignMessageRequest): Promise<Hex> {
    const { account } = await this.getAccount(req.account.providerRef);
    const message =
      typeof req.message === "string" ? req.message : { raw: req.message };
    return account.signMessage({ message });
  }

  async signTypedData(req: SignTypedDataRequest): Promise<Hex> {
    const { account } = await this.getAccount(req.account.providerRef);
    return account.signTypedData({
      domain: req.domain,
      types: req.types,
      primaryType: req.primaryType,
      message: req.message,
    });
  }

  async exportKey(req: ExportKeyRequest): Promise<ExportedKey> {
    if (!req.passphrase) {
      throw new Error("Local provider exportKey requires a passphrase");
    }
    const pk = await this.ctx.secrets.get(`${KEY_PREFIX}${req.account.providerRef}`);
    if (!pk) {
      throw new Error(`Local key not found for ${req.account.providerRef}`);
    }
    return encryptLocalPrivateKey(pk as Hex, req.passphrase);
  }
}

export const localProviderPlugin: ProviderPlugin = {
  descriptor: LOCAL_PROVIDER_DESCRIPTOR,
  connect(ctx: ProviderConnectContext): ProviderSession {
    return new LocalProviderSession(ctx);
  },
};
