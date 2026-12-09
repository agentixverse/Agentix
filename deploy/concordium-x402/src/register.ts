import { credentials } from "@grpc/grpc-js";
import { secp256k1 } from "@noble/curves/secp256k1";
import * as ed25519 from "@noble/ed25519";
import { keccak_256 } from "@noble/hashes/sha3";
import { sha512 } from "@noble/hashes/sha512";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createBadgeGate, type BadgeCheckResult, type FetchLike } from "./badge-gate";
import { parseWalletExport } from "./wallet-export";

// Configure @noble/ed25519 sync sha512 for Bun runtime.
ed25519.etc.sha512Sync = (...messages: Uint8Array[]) => {
  const total = messages.reduce((sum, m) => sum + m.length, 0);
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const m of messages) {
    combined.set(m, offset);
    offset += m.length;
  }
  return sha512(combined);
};

export const DEFAULT_MCP_URL = "https://agent-registry-mcp.concordium.com/mcp";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error("Invalid hex string length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) throw new Error("Invalid hex character");
    out[i] = byte;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/**
 * EIP-191 `ethereum-personal-sign` over raw CIS-8 canonical bytes.
 * Returns 65-byte uncompressed secp256k1 public key hex (04...) and 65-byte r||s||v hex (v = 27 | 28).
 */
export function signEthereumPersonal(
  canonicalBytes: Uint8Array,
  evmPrivateKeyHex: string,
): { publicKeyUncompressedHex: string; signatureHex: string } {
  const privBytes = hexToBytes(evmPrivateKeyHex);
  if (privBytes.length !== 32) {
    throw new Error("EVM private key must be 32 bytes (64 hex chars)");
  }
  const pubUncompressed = secp256k1.getPublicKey(privBytes, false);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${canonicalBytes.length}`);
  const prefixed = new Uint8Array(prefix.length + canonicalBytes.length);
  prefixed.set(prefix, 0);
  prefixed.set(canonicalBytes, prefix.length);
  const digest = keccak_256(prefixed);

  const sig = secp256k1.sign(digest, privBytes, { prehash: false });
  const compact = sig.toCompactRawBytes();
  const out = new Uint8Array(65);
  out.set(compact, 0);
  out[64] = 27 + sig.recovery;

  return {
    publicKeyUncompressedHex: bytesToHex(pubUncompressed),
    signatureHex: bytesToHex(out),
  };
}

/**
 * Ed25519 signature over raw CIS-8 canonical bytes for Solana key binding.
 */
export async function signSolanaEd25519(
  canonicalBytes: Uint8Array,
  solanaPrivateKeyHex: string,
): Promise<{ publicKeyHex: string; signatureHex: string }> {
  const privBytes = hexToBytes(solanaPrivateKeyHex);
  if (privBytes.length !== 32) {
    throw new Error("Solana private key must be 32 bytes (64 hex chars)");
  }
  const pub = await ed25519.getPublicKeyAsync(privBytes);
  const sig = await ed25519.signAsync(canonicalBytes, privBytes);
  return {
    publicKeyHex: bytesToHex(pub),
    signatureHex: bytesToHex(sig),
  };
}

export interface McpClient {
  callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export function createMcpClient(opts?: {
  mcpUrl?: string;
  fetchImpl?: FetchLike;
}): McpClient {
  const mcpUrl = opts?.mcpUrl ?? DEFAULT_MCP_URL;
  const fetchImpl = opts?.fetchImpl ?? fetch;
  let nextId = 1;

  return {
    async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      const res = await fetchImpl(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextId++,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const text = await res.text();
      if (!res.ok) {
        throw new Error(`MCP ${name} failed with HTTP ${res.status}: ${text.slice(0, 200)}`);
      }

      // Handle both plain JSON and SSE `data: {...}` responses.
      let jsonStr = text.trim();
      if (jsonStr.startsWith("event:") || jsonStr.startsWith("data:")) {
        const dataLine = jsonStr
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice("data:".length)
          .trim();
        if (dataLine) jsonStr = dataLine;
      }

      const envelope: unknown = JSON.parse(jsonStr);
      if (!isRecord(envelope)) {
        throw new Error(`MCP ${name} returned non-object envelope`);
      }
      if (isRecord(envelope.error)) {
        const msg = typeof envelope.error.message === "string" ? envelope.error.message : "MCP error";
        throw new Error(`MCP ${name} error: ${msg}`);
      }
      const result = isRecord(envelope.result) ? envelope.result : null;
      if (!result) {
        throw new Error(`MCP ${name} missing result`);
      }
      if (Array.isArray(result.content)) {
        const first = result.content[0];
        if (isRecord(first) && typeof first.text === "string") {
          if (result.isError === true) {
            throw new Error(`MCP ${name} error: ${first.text}`);
          }
          const inner: unknown = JSON.parse(first.text);
          if (isRecord(inner)) return inner;
        }
      }
      if (result.isError === true) {
        throw new Error(`MCP ${name} returned error result`);
      }
      if (isRecord(result.structuredContent)) {
        return result.structuredContent;
      }
      return result;
    },
  };
}

export interface ContractUpdateParams {
  contractIndex: number;
  contractSubindex: number;
  receiveName: string;
  parameterHex: string;
  energy: number;
}

export interface TransactionSubmitter {
  submitUpdateContract(params: ContractUpdateParams): Promise<string>;
}

export function createConcordiumSubmitter(opts: {
  senderAddress: string;
  senderPrivateKeyHex: string;
  grpcHost?: string;
  grpcPort?: number;
}): TransactionSubmitter {
  const grpcHost = opts.grpcHost ?? "grpc.testnet.concordium.com";
  const grpcPort = opts.grpcPort ?? 20000;
  let sdkPromise:
    | Promise<{
        client: import("@concordium/web-sdk/nodejs").ConcordiumGRPCNodeClient;
        sdk: typeof import("@concordium/web-sdk");
        Transaction: typeof import("@concordium/web-sdk/transactions").Transaction;
      }>
    | undefined;

  const loadSdk = () => {
    if (!sdkPromise) {
      sdkPromise = Promise.all([
        import("@concordium/web-sdk/nodejs"),
        import("@concordium/web-sdk"),
        import("@concordium/web-sdk/transactions"),
      ]).then(([nodejs, sdk, txMod]) => ({
        client: new nodejs.ConcordiumGRPCNodeClient(grpcHost, grpcPort, credentials.createSsl()),
        sdk,
        Transaction: txMod.Transaction,
      }));
    }
    return sdkPromise;
  };

  return {
    async submitUpdateContract(params: ContractUpdateParams): Promise<string> {
      const { client, sdk, Transaction } = await loadSdk();
      const sender = sdk.AccountAddress.fromBase58(opts.senderAddress);
      const nonceInfo = await client.getNextAccountNonce(sender);

      const tx = Transaction.updateContract(
        {
          amount: sdk.CcdAmount.zero(),
          address: sdk.ContractAddress.create(params.contractIndex, params.contractSubindex),
          receiveName: sdk.ReceiveName.fromJSON(params.receiveName),
          message: sdk.Parameter.fromJSON(params.parameterHex),
        },
        sdk.Energy.create(params.energy),
      )
        .addMetadata({
          sender,
          nonce: nonceInfo.nonce,
          expiry: sdk.TransactionExpiry.futureMinutes(5),
        })
        .build();

      const signer = sdk.buildBasicAccountSigner(opts.senderPrivateKeyHex);
      const signed = await Transaction.sign(tx, signer);
      const finalized = Transaction.finalize(signed);
      const txHash = await client.sendTransaction(finalized);
      await client.waitForTransactionFinalization(txHash);
      return sdk.TransactionHash.toHexString(txHash);
    },
  };
}

function extractUpdateParams(built: Record<string, unknown>): ContractUpdateParams {
  const addr = isRecord(built.contract_address) ? built.contract_address : null;
  const contractIndex = addr && typeof addr.index === "number" ? addr.index : 0;
  const contractSubindex = addr && typeof addr.subindex === "number" ? addr.subindex : 0;
  const receiveName = typeof built.receive_name === "string" ? built.receive_name : "";
  const parameterHex = typeof built.parameter_hex === "string" ? built.parameter_hex : "";
  const energy = typeof built.suggested_energy === "number" ? built.suggested_energy : 30000;
  if (!contractIndex || !receiveName || !parameterHex) {
    throw new Error("MCP builder output missing contract_address, receive_name, or parameter_hex");
  }
  return { contractIndex, contractSubindex, receiveName, parameterHex, energy };
}

export interface RegisterOptions {
  ownerAddress: string;
  agentUri: string;
  name?: string;
  description?: string;
  evmPrivateKeyHex?: string;
  solanaPrivateKeyHex?: string;
  outCardPath?: string;
  tokenId?: number;
  skipSetUri?: boolean;
  dryRun?: boolean;
  network?: "testnet" | "mainnet";
  mcp: McpClient;
  submitter?: TransactionSubmitter;
  fetchImpl?: FetchLike;
}

export interface RegistrationResult {
  dryRun: boolean;
  ownerAddress: string;
  agentUri: string;
  transactions: Array<{ step: string; txHash: string; explorerUrl: string }>;
  tokenId: number | null;
  badge: string | null;
  agentCardJson: string;
  metadataHashHex: string;
  badgeCheck: BadgeCheckResult | null;
}

const EVM_CAIP2 = "eip155:8453";
const SOLANA_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

function parseTokenId(item: Record<string, unknown>): number | null {
  const raw = item.token_id ?? item.token_id_u64;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw)) return Number.parseInt(raw, 10);
  return null;
}

export async function runRegistration(opts: RegisterOptions): Promise<RegistrationResult> {
  const network = opts.network ?? "testnet";
  const dryRun = opts.dryRun === true;
  const skipSetUri = opts.skipSetUri === true;
  const name = opts.name ?? "Agentix Trading Agent";
  const description =
    opts.description ??
    "Autonomous multi-venue trading agent with Concordium CIS-8 key binding and CIS-8004 identity.";
  const transactions: Array<{ step: string; txHash: string; explorerUrl: string }> = [];

  const submitStep = async (step: string, params: ContractUpdateParams): Promise<string> => {
    if (dryRun || !opts.submitter) {
      const hash = `dry-run:${step}:${params.receiveName}`;
      transactions.push({ step, txHash: hash, explorerUrl: "" });
      return hash;
    }
    const txHash = await opts.submitter.submitUpdateContract(params);
    transactions.push({
      step,
      txHash,
      explorerUrl: `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${txHash}`,
    });
    return txHash;
  };

  let tokenId: number | null = opts.tokenId ?? null;
  let badge: string | null = null;
  let initialHash = "";

  // If --token-id is supplied, skip CIS-8 binds & mint and jump straight to card + set_agent_uri.
  if (tokenId === null) {
    // 1. Optional EVM key binding on CIS-8 <12801,0>
    if (opts.evmPrivateKeyHex) {
      const privBytes = hexToBytes(opts.evmPrivateKeyHex);
      const pubHex = bytesToHex(secp256k1.getPublicKey(privBytes, false));
      const canonicalRes = await opts.mcp.callTool("build_cis8_canonical_bytes", {
        network,
        concordium_account: opts.ownerAddress,
        external_namespace: EVM_CAIP2,
        external_key_namespace: EVM_CAIP2,
        external_key_type: "secp256k1-uncompressed",
        external_public_key_hex: pubHex,
        proof_scheme: "ethereum-personal-sign",
      });
      const bytesHex = typeof canonicalRes.bytes_hex === "string" ? canonicalRes.bytes_hex : "";
      if (!bytesHex) throw new Error("build_cis8_canonical_bytes (EVM) missing bytes_hex");

      const signed = signEthereumPersonal(hexToBytes(bytesHex), opts.evmPrivateKeyHex);
      const built = await opts.mcp.callTool("build_cis8_register", {
        network,
        sender: opts.ownerAddress,
        external_key: {
          namespace: EVM_CAIP2,
          key_type: "secp256k1-uncompressed",
          public_key_hex: signed.publicKeyUncompressedHex,
        },
        proof: {
          scheme: "ethereum-personal-sign",
          signature_hex: signed.signatureHex,
        },
      });
      await submitStep("cis8_bind_evm", extractUpdateParams(built));
    }

    // 2. Optional Solana key binding on CIS-8 <12801,0>
    if (opts.solanaPrivateKeyHex) {
      const privBytes = hexToBytes(opts.solanaPrivateKeyHex);
      const pubHex = bytesToHex(await ed25519.getPublicKeyAsync(privBytes));
      const canonicalRes = await opts.mcp.callTool("build_cis8_canonical_bytes", {
        network,
        concordium_account: opts.ownerAddress,
        external_namespace: SOLANA_CAIP2,
        external_key_namespace: SOLANA_CAIP2,
        external_key_type: "ed25519",
        external_public_key_hex: pubHex,
        proof_scheme: "solana-ed25519",
      });
      const bytesHex = typeof canonicalRes.bytes_hex === "string" ? canonicalRes.bytes_hex : "";
      if (!bytesHex) throw new Error("build_cis8_canonical_bytes (Solana) missing bytes_hex");

      const signed = await signSolanaEd25519(hexToBytes(bytesHex), opts.solanaPrivateKeyHex);
      const built = await opts.mcp.callTool("build_cis8_register", {
        network,
        sender: opts.ownerAddress,
        external_key: {
          namespace: SOLANA_CAIP2,
          key_type: "ed25519",
          public_key_hex: signed.publicKeyHex,
        },
        proof: {
          scheme: "solana-ed25519",
          signature_hex: signed.signatureHex,
        },
      });
      await submitStep("cis8_bind_solana", extractUpdateParams(built));
    }

    // 3. Build initial Agent Card & mint CIS-8004 NFT on <12802,0>
    const initialCardRes = await opts.mcp.callTool("build_agent_card", {
      network,
      name,
      description,
      agent_uri: opts.agentUri,
      owner_account: opts.ownerAddress,
    });
    initialHash =
      typeof initialCardRes.metadata_hash_hex === "string"
        ? initialCardRes.metadata_hash_hex
        : "";

    const mintBuilt = await opts.mcp.callTool("build_register", {
      network,
      sender: opts.ownerAddress,
      agent_uri: opts.agentUri,
      ...(initialHash ? { metadata_hash_hex: initialHash } : {}),
    });
    await submitStep("cis8004_register", extractUpdateParams(mintBuilt));

    // 4a. Resolve highest minted token_id (retry up to 5x2s for indexer catch-up)
    if (!dryRun) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const owned = await opts.mcp.callTool("agents_by_owner", {
          network,
          owner_account: opts.ownerAddress,
        });
        if (Array.isArray(owned.agents) && owned.agents.length > 0) {
          let maxId: number | null = null;
          for (const item of owned.agents) {
            if (!isRecord(item)) continue;
            const parsedId = parseTokenId(item);
            if (parsedId !== null && (maxId === null || parsedId > maxId)) {
              maxId = parsedId;
            }
          }
          if (maxId !== null) {
            tokenId = maxId;
            break;
          }
        }
        await Bun.sleep(2000);
      }
    }
  }

  // 4b. Resolve badge address if we have a tokenId
  if (!dryRun && tokenId !== null) {
    const info = await opts.mcp.callTool("agent_of", { network, token_id: tokenId });
    if (typeof info.token_address === "string") {
      badge = info.token_address;
    }
  }

  const finalCardRes = await opts.mcp.callTool("build_agent_card", {
    network,
    name,
    description,
    agent_uri: opts.agentUri,
    owner_account: opts.ownerAddress,
    ...(tokenId !== null ? { token_id: tokenId } : {}),
  });

  const agentCardJson =
    typeof finalCardRes.agent_card_json === "string"
      ? finalCardRes.agent_card_json
      : JSON.stringify(finalCardRes, null, 2);
  const metadataHashHex =
    typeof finalCardRes.metadata_hash_hex === "string"
      ? finalCardRes.metadata_hash_hex
      : initialHash;
  if (!badge && typeof finalCardRes.token_address === "string") {
    badge = finalCardRes.token_address;
  }

  if (opts.outCardPath) {
    writeFileSync(opts.outCardPath, agentCardJson, "utf8");
  }

  if (!skipSetUri && tokenId !== null && metadataHashHex) {
    const setUriBuilt = await opts.mcp.callTool("build_set_agent_uri", {
      network,
      sender: opts.ownerAddress,
      token_id: tokenId,
      agent_uri: opts.agentUri,
      metadata_hash_hex: metadataHashHex,
    });
    await submitStep("cis8004_set_agent_uri", extractUpdateParams(setUriBuilt));
  }

  let badgeCheck: BadgeCheckResult | null = null;
  if (!dryRun && badge) {
    const gate = createBadgeGate({ fetchImpl: opts.fetchImpl });
    badgeCheck = await gate.checkBadge(badge);
  }

  return {
    dryRun,
    ownerAddress: opts.ownerAddress,
    agentUri: opts.agentUri,
    transactions,
    tokenId,
    badge,
    agentCardJson,
    metadataHashHex,
    badgeCheck,
  };
}

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: bun run dist/register.js --wallet <path.export> --agent-uri <url> [--evm-key <hex>] [--solana-key <hex>] [--generate-demo-keys] [--token-id <n>] [--skip-set-uri] [--out <agent-card.json>] [--dry-run]",
    );
    process.exit(0);
  }

  const dryRun = args["dry-run"] === true;
  const skipSetUri = args["skip-set-uri"] === true;
  const parsedTokenId =
    typeof args["token-id"] === "string" && /^\d+$/.test(args["token-id"])
      ? Number.parseInt(args["token-id"], 10)
      : undefined;
  const walletPath = typeof args.wallet === "string" ? args.wallet : "";
  const agentUri =
    typeof args["agent-uri"] === "string"
      ? args["agent-uri"]
      : "https://agentixverse.tech/.well-known/agent-card.json";
  const outCardPath = typeof args.out === "string" ? args.out : undefined;

  let ownerAddress = "4EudPR463TiE2yBBJNLFsLHrrhCRB58K4nWjv9Vf6LyphDzYyf";
  let ownerSignKey = "";

  if (walletPath) {
    const parsed = parseWalletExport(readFileSync(walletPath, "utf8"));
    ownerAddress = parsed.address;
    ownerSignKey = parsed.signKey;
  } else if (!dryRun) {
    console.error("Missing --wallet <path.export> (or pass --dry-run)");
    process.exit(1);
  }

  const genDemo = args["generate-demo-keys"] === true;
  const evmKey =
    typeof args["evm-key"] === "string"
      ? args["evm-key"]
      : genDemo
        ? randomBytes(32).toString("hex")
        : undefined;
  const solKey =
    typeof args["solana-key"] === "string"
      ? args["solana-key"]
      : genDemo
        ? randomBytes(32).toString("hex")
        : undefined;

  const result = await runRegistration({
    ownerAddress,
    agentUri,
    evmPrivateKeyHex: evmKey,
    solanaPrivateKeyHex: solKey,
    outCardPath,
    tokenId: parsedTokenId,
    skipSetUri,
    dryRun,
    mcp: createMcpClient(),
    submitter:
      !dryRun && ownerSignKey
        ? createConcordiumSubmitter({
            senderAddress: ownerAddress,
            senderPrivateKeyHex: ownerSignKey,
          })
        : undefined,
  });

  console.log(
    JSON.stringify(
      {
        dryRun: result.dryRun,
        ownerAddress: result.ownerAddress,
        agentUri: result.agentUri,
        tokenId: result.tokenId,
        badge: result.badge,
        metadataHashHex: result.metadataHashHex,
        transactions: result.transactions,
        badgeCheck: result.badgeCheck,
      },
      null,
      2,
    ),
  );
}
