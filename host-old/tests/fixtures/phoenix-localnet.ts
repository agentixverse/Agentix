/**
 * Local Solana Validator + Phoenix Eternal + Ember Test Fixture (Build Plan 12.9).
 *
 * Self-contained fixture with ZERO `@ellipsis-labs/rise` or `@solana/kit` direct
 * dependencies in `host-old`:
 * - Loads mainnet-dumped `phoenix_eternal.so` & `phoenix_ember_program.so` from
 *   `/tmp/agx-phoenix-so/` (dumping via `solana program dump -u m` if missing).
 * - Boots `solana-test-validator` on dynamic ports (`--dynamic-port-range` span >= 30
 *   for Agave 4.1.1).
 * - Replays Phoenix Eternal's `default-localnet.json` in 8 compacted waves (9 txs)
 *   with rebroadcast loop for Agave cold-boot TPU warmup.
 * - Exposes oracle refresh, SOL airdrop, `fakeUsdc` minting, unsigned parent
 *   `RegisterTrader + EmberDeposit + DepositFunds` wire tx builder (so orbs sign
 *   through their own local Treasury wallet), and an independent pure-DataView
 *   on-chain `Trader` PDA decoder.
 */
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  encodeSolanaBase58,
  solana,
  solanaJsonRpc,
  SOLANA_ATA_PROGRAM,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  type AccountRef,
  type Caip2,
  type SolanaInstruction,
  type UnsignedTx,
} from "@agentix/wallet";

const SOLANA_MAINNET: Caip2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PHOENIX_ETERNAL_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const PHOENIX_EMBER_PROGRAM = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
const SO_CACHE_DIR = "/tmp/agx-phoenix-so";

const VALIDATOR_BIN = (() => {
  const active = join(homedir(), ".local/share/solana/install/active_release/bin/solana-test-validator");
  return existsSync(active) ? active : "solana-test-validator";
})();

const SOLANA_CLI_BIN = (() => {
  const active = join(homedir(), ".local/share/solana/install/active_release/bin/solana");
  return existsSync(active) ? active : "solana";
})();

export function hasSolanaTestValidator(): boolean {
  if (VALIDATOR_BIN.includes("/")) return existsSync(VALIDATOR_BIN);
  return Bun.which("solana-test-validator") !== null;
}

// ---------------------------------------------------------------------------
// Pure Base58 + Ed25519 + PDA helpers (zero external SDK deps)
// ---------------------------------------------------------------------------

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, bigint>(
  [...BASE58_ALPHABET].map((ch, idx) => [ch, BigInt(idx)]),
);

export function decodeBase58(str: string): Uint8Array {
  let num = 0n;
  for (const ch of str) {
    const digit = BASE58_MAP.get(ch);
    if (digit === undefined) throw new Error(`Invalid base58 char: ${ch}`);
    num = num * 58n + digit;
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  bytes.reverse();
  let leadingZeros = 0;
  for (const ch of str) {
    if (ch === "1") leadingZeros++;
    else break;
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  out.set(bytes, leadingZeros);
  return out;
}

const ED25519_P = (1n << 255n) - 19n;
const ED25519_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function isOnEd25519Curve(pointBytes: Uint8Array): boolean {
  if (pointBytes.length !== 32) return false;
  let y = 0n;
  for (let i = 0; i < 32; i++) {
    const byte = i === 31 ? pointBytes[i]! & 0x7f : pointBytes[i]!;
    y |= BigInt(byte) << BigInt(i * 8);
  }
  if (y >= ED25519_P) return false;
  const y2 = (y * y) % ED25519_P;
  const u = (y2 - 1n + ED25519_P) % ED25519_P;
  const v = (ED25519_D * y2 + 1n) % ED25519_P;
  if (v === 0n) return false;
  const vInv = modPow(v, ED25519_P - 2n, ED25519_P);
  const x2 = (u * vInv) % ED25519_P;
  if (x2 === 0n) return true;
  const legendre = modPow(x2, (ED25519_P - 1n) >> 1n, ED25519_P);
  return legendre === 1n;
}

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

export function findProgramAddress(seeds: readonly Uint8Array[], programId: string): string {
  const programBytes = decodeBase58(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const hash = createHash("sha256");
    for (const seed of seeds) hash.update(seed);
    hash.update(new Uint8Array([bump]));
    hash.update(programBytes);
    hash.update(PDA_MARKER);
    const candidate = new Uint8Array(hash.digest());
    if (!isOnEd25519Curve(candidate)) {
      return encodeSolanaBase58(candidate);
    }
  }
  throw new Error(`Unable to find PDA for program ${programId}`);
}

export function derivePhoenixTraderPda(
  authority: string,
  pdaIndex: number,
  subaccountIndex: number,
  programId = PHOENIX_ETERNAL_PROGRAM,
): string {
  return findProgramAddress(
    [
      new TextEncoder().encode("trader"),
      decodeBase58(authority),
      new Uint8Array([pdaIndex]),
      new Uint8Array([subaccountIndex]),
    ],
    programId,
  );
}

export function deriveAssociatedTokenAddress(owner: string, mint: string): string {
  return findProgramAddress(
    [decodeBase58(owner), decodeBase58(SOLANA_TOKEN_PROGRAM), decodeBase58(mint)],
    SOLANA_ATA_PROGRAM,
  );
}

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

interface FixtureSigner {
  address: string;
  privateKey: KeyObject;
}

function createEd25519SignerFromSeed(seed32: Uint8Array): FixtureSigner {
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed32)]);
  const privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const pubBytes = new Uint8Array(spki.subarray(spki.length - 32));
  return { address: encodeSolanaBase58(pubBytes), privateKey };
}

function sha256Bytes(input: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(input, "utf8").digest());
}

function anchorDiscriminant(name: string): Uint8Array {
  return sha256Bytes(name).subarray(0, 8);
}

// ---------------------------------------------------------------------------
// Fixture JSON types & loader
// ---------------------------------------------------------------------------

export interface SerializedAccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

export interface SerializedInstruction {
  name: string;
  programId: string;
  accounts: SerializedAccountMeta[];
  dataBase64: string;
}

export interface FixtureTransaction {
  name: string;
  description: string;
  signerSeeds: string[];
  instructions: SerializedInstruction[];
}

export interface SdkLocalnetFixture {
  schemaVersion: number;
  name: string;
  keypairBaseSeed: string;
  keypairDerivation: string;
  programs: {
    phoenixEternal: string;
    ember: string;
    splToken: string;
    associatedToken: string;
    system: string;
  };
  addresses: {
    globalConfig: string;
    logAuthority: string;
    perpAssetMap: string;
    withdrawQueue: string;
    globalVault: string;
    globalTraderIndex: string[];
    activeTraderBuffer: string[];
    emberState: string;
    emberVault: string;
  };
  mints: Array<{
    name: string;
    seed: string;
    pubkey: string;
    decimals: number;
    role: string;
  }>;
  signers: Array<{
    name: string;
    role: string;
    seed: string;
    pubkey: string;
    initialLamports: number;
  }>;
  markets: Array<{
    symbol: string;
    orderbook: string;
    spline: string;
    signerSeed: string;
    baseLotDecimals: number;
    tickSizeInQuoteLotsPerBaseLot: number;
    initialMarkPriceAtoms: number;
    initialSpotPriceAtoms: number;
  }>;
  setupTransactions: FixtureTransaction[];
  actionTemplates: FixtureTransaction[];
}

function loadDefaultLocalnetFixture(): SdkLocalnetFixture {
  const repoRoot = resolve(import.meta.dir, "../../..");
  const candidates = [
    join(repoRoot, "threads/phoenix/node_modules/@ellipsis-labs/rise/test-fixtures/default-localnet.json"),
    "/tmp/agx-spike-129-w2/node_modules/@ellipsis-labs/rise/test-fixtures/default-localnet.json",
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return JSON.parse(readFileSync(p, "utf8")) as SdkLocalnetFixture;
    }
  }
  throw new Error(
    `default-localnet.json not found in any expected location: ${candidates.join(", ")}`,
  );
}

// ---------------------------------------------------------------------------
// On-chain Trader PDA decoder (pure DataView, zero @ellipsis-labs/rise dep)
// ---------------------------------------------------------------------------

export interface DecodedTraderPosition {
  assetId: number;
  baseLotPosition: bigint;
  virtualQuoteLotPosition: bigint;
  cumulativeFundingSnapshot: bigint;
  positionSequenceNumber: number;
}

export interface DecodedTraderState {
  address: string;
  authority: string;
  traderPdaIndex: number;
  traderSubaccountIndex: number;
  maxPositions: number;
  quoteLotCollateral: bigint;
  flags: number;
  positions: DecodedTraderPosition[];
}

const TRADER_POSITION_ENTRY_ASSET_INDEX_BOUND = 0xff000000n;
const TRADER_POSITION_ENTRY_ASSET_INDEX_MASK = 0xffffffffn;

export function decodeTraderAccountBytes(addr: string, bytes: Uint8Array): DecodedTraderState {
  if (bytes.length < 240) {
    throw new Error(`Trader account ${addr} too short: ${bytes.length} bytes`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const authority = encodeSolanaBase58(bytes.subarray(56, 88));
  const quoteLotCollateral = dv.getBigInt64(88, true);
  const flags = dv.getUint32(96, true);
  const maxPositions = dv.getUint32(112, true);
  const traderPdaIndex = bytes[154]!;
  const traderSubaccountIndex = bytes[155]!;
  const entriesLen = Number(dv.getBigUint64(224, true));

  const positions: DecodedTraderPosition[] = [];
  let offset = 240;
  for (let i = 0; i < entriesLen && offset + 40 <= bytes.length; i++) {
    const assetIdRaw = dv.getBigUint64(offset, true);
    const assetIndex = assetIdRaw & TRADER_POSITION_ENTRY_ASSET_INDEX_MASK;
    if (assetIndex < TRADER_POSITION_ENTRY_ASSET_INDEX_BOUND) {
      positions.push({
        assetId: Number(assetIndex),
        baseLotPosition: dv.getBigInt64(offset + 8, true),
        virtualQuoteLotPosition: dv.getBigInt64(offset + 16, true),
        cumulativeFundingSnapshot: dv.getBigInt64(offset + 24, true),
        positionSequenceNumber: bytes[offset + 32]!,
      });
    }
    offset += 40;
  }

  return {
    address: addr,
    authority,
    traderPdaIndex,
    traderSubaccountIndex,
    maxPositions,
    quoteLotCollateral,
    flags,
    positions,
  };
}

// ---------------------------------------------------------------------------
// Instruction builders & wire-tx signing
// ---------------------------------------------------------------------------

function pauseTick(seconds = "0.2"): Promise<number> {
  return Bun.spawn(["sleep", seconds], { stdout: "ignore", stderr: "ignore" }).exited;
}

function buildComputeUnitLimitIx(units: number): SolanaInstruction {
  const data = new Uint8Array(5);
  data[0] = 2; // SetComputeUnitLimit
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: SOLANA_COMPUTE_BUDGET_PROGRAM, accounts: [], data };
}

function buildCreateAtaIdempotentIx(payer: string, owner: string, mint: string): SolanaInstruction {
  const ata = deriveAssociatedTokenAddress(owner, mint);
  return {
    programAddress: SOLANA_ATA_PROGRAM,
    accounts: [
      { address: payer, role: 3 },
      { address: ata, role: 1 },
      { address: owner, role: 0 },
      { address: mint, role: 0 },
      { address: SOLANA_SYSTEM_PROGRAM, role: 0 },
      { address: SOLANA_TOKEN_PROGRAM, role: 0 },
    ],
    data: new Uint8Array([1]),
  };
}

function buildSplMintToIx(
  mint: string,
  destination: string,
  authority: string,
  amount: bigint,
): SolanaInstruction {
  const data = new Uint8Array(9);
  data[0] = 7; // SPL MintTo
  new DataView(data.buffer).setBigUint64(1, amount, true);
  return {
    programAddress: SOLANA_TOKEN_PROGRAM,
    accounts: [
      { address: mint, role: 1 },
      { address: destination, role: 1 },
      { address: authority, role: 2 },
    ],
    data,
  };
}

function buildRegisterTraderIx(params: {
  fixture: SdkLocalnetFixture;
  payer: string;
  trader: string;
  traderAccount: string;
  maxPositions: number;
  traderPdaIndex: number;
  subaccountIndex: number;
}): SolanaInstruction {
  const disc = anchorDiscriminant("global:register_trader");
  const data = new Uint8Array(8 + 10);
  data.set(disc, 0);
  const dv = new DataView(data.buffer);
  dv.setUint32(8, params.maxPositions, true);
  dv.setUint32(12, 0, true); // traderPreferenceBits
  data[16] = params.traderPdaIndex;
  data[17] = params.subaccountIndex;
  return {
    programAddress: params.fixture.programs.phoenixEternal,
    accounts: [
      { address: params.fixture.programs.phoenixEternal, role: 0 },
      { address: params.fixture.addresses.logAuthority, role: 0 },
      { address: params.fixture.addresses.globalConfig, role: 0 },
      { address: params.payer, role: 3 },
      { address: params.trader, role: 0 },
      { address: params.traderAccount, role: 1 },
      { address: SOLANA_SYSTEM_PROGRAM, role: 0 },
    ],
    data,
  };
}

function buildEmberDepositIx(params: {
  fixture: SdkLocalnetFixture;
  owner: string;
  inputMint: string;
  outputMint: string;
  inputTokenAccount: string;
  outputTokenAccount: string;
  amount: bigint;
}): SolanaInstruction {
  const disc = anchorDiscriminant("global:deposit");
  const data = new Uint8Array(16);
  data.set(disc, 0);
  new DataView(data.buffer).setBigUint64(8, params.amount, true);
  return {
    programAddress: params.fixture.programs.ember,
    accounts: [
      { address: params.owner, role: 2 },
      { address: params.fixture.addresses.emberState, role: 0 },
      { address: params.inputMint, role: 0 },
      { address: params.outputMint, role: 1 },
      { address: params.inputTokenAccount, role: 1 },
      { address: params.outputTokenAccount, role: 1 },
      { address: params.fixture.addresses.emberVault, role: 1 },
      { address: SOLANA_TOKEN_PROGRAM, role: 0 },
    ],
    data,
  };
}

function buildDepositFundsIx(params: {
  fixture: SdkLocalnetFixture;
  trader: string;
  traderTokenAccount: string;
  traderAccount: string;
  amount: bigint;
}): SolanaInstruction {
  const disc = anchorDiscriminant("global:deposit_funds");
  const data = new Uint8Array(16);
  data.set(disc, 0);
  new DataView(data.buffer).setBigUint64(8, params.amount, true);
  return {
    programAddress: params.fixture.programs.phoenixEternal,
    accounts: [
      { address: params.fixture.programs.phoenixEternal, role: 0 },
      { address: params.fixture.addresses.logAuthority, role: 0 },
      { address: params.fixture.addresses.globalConfig, role: 1 },
      { address: params.trader, role: 2 },
      { address: params.traderTokenAccount, role: 1 },
      { address: params.traderAccount, role: 1 },
      { address: params.fixture.addresses.globalVault, role: 1 },
      { address: SOLANA_TOKEN_PROGRAM, role: 0 },
      ...params.fixture.addresses.globalTraderIndex.map((a) => ({ address: a, role: 1 as const })),
      ...params.fixture.addresses.activeTraderBuffer.map((a) => ({ address: a, role: 1 as const })),
    ],
    data,
  };
}

function decodeFixtureInstruction(ix: SerializedInstruction): SolanaInstruction {
  return {
    programAddress: ix.programId,
    accounts: ix.accounts.map((a) => ({
      address: a.pubkey,
      role: a.isSigner ? (a.isWritable ? 3 : 2) : a.isWritable ? 1 : 0,
    })),
    data: new Uint8Array(Buffer.from(ix.dataBase64, "base64")),
  };
}

function readCompactU16(bytes: Uint8Array, offset: number): [number, number] {
  let val = 0;
  let shift = 0;
  let pos = offset;
  for (let i = 0; i < 3; i++) {
    const b = bytes[pos++]!;
    val |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return [val, pos];
}

function encodeCompactU16(val: number): Uint8Array {
  const out: number[] = [];
  let v = val;
  while (true) {
    let elem = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(elem);
      break;
    }
    out.push(elem | 0x80);
  }
  return new Uint8Array(out);
}

/**
 * Extracts the ordered list of required signer addresses from a compiled Solana
 * v0 (or legacy) messageBytes buffer.
 */
function extractRequiredSigners(messageBytes: Uint8Array): string[] {
  let pos = 0;
  // Versioned message prefix: bit 7 set -> skip 1-byte version prefix
  if ((messageBytes[0]! & 0x80) !== 0) pos = 1;
  const numRequiredSignatures = messageBytes[pos]!;
  pos += 3; // header: numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned
  const [numAccounts, afterLen] = readCompactU16(messageBytes, pos);
  pos = afterLen;
  if (numAccounts < numRequiredSignatures) {
    throw new Error(`Invalid Solana message: ${numAccounts} accounts < ${numRequiredSignatures} signers`);
  }
  const signers: string[] = [];
  for (let i = 0; i < numRequiredSignatures; i++) {
    signers.push(encodeSolanaBase58(messageBytes.subarray(pos + i * 32, pos + (i + 1) * 32)));
  }
  return signers;
}

function assembleSignedWireTx(
  messageBytes: Uint8Array,
  signerMap: Map<string, FixtureSigner>,
): { wireBase64: string; signature: string } {
  const required = extractRequiredSigners(messageBytes);
  const sigPrefix = encodeCompactU16(required.length);
  const wire = new Uint8Array(sigPrefix.length + required.length * 64 + messageBytes.length);
  wire.set(sigPrefix, 0);
  let firstSig = "";
  for (let i = 0; i < required.length; i++) {
    const addr = required[i]!;
    const signer = signerMap.get(addr);
    if (!signer) throw new Error(`Missing fixture signer for required signer ${addr}`);
    const sigBytes = new Uint8Array(cryptoSign(null, messageBytes, signer.privateKey));
    wire.set(sigBytes, sigPrefix.length + i * 64);
    if (i === 0) firstSig = encodeSolanaBase58(sigBytes);
  }
  wire.set(messageBytes, sigPrefix.length + required.length * 64);
  return { wireBase64: Buffer.from(wire).toString("base64"), signature: firstSig };
}

function ensureProgramBinaries(): { eternalSo: string; emberSo: string } {
  mkdirSync(SO_CACHE_DIR, { recursive: true });
  const eternalSo = join(SO_CACHE_DIR, "phoenix_eternal.so");
  const emberSo = join(SO_CACHE_DIR, "phoenix_ember_program.so");

  const dumpIfMissing = (programId: string, outPath: string) => {
    if (existsSync(outPath)) return;
    const proc = Bun.spawnSync(
      [SOLANA_CLI_BIN, "program", "dump", "-u", "m", programId, outPath],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode !== 0 || !existsSync(outPath)) {
      throw new Error(
        `Failed to dump ${programId} to ${outPath}: ${new TextDecoder().decode(proc.stderr)}`,
      );
    }
  };

  dumpIfMissing(PHOENIX_ETERNAL_PROGRAM, eternalSo);
  dumpIfMissing(PHOENIX_EMBER_PROGRAM, emberSo);
  return { eternalSo, emberSo };
}

function pickFreePortBase(): number {
  const srv = Bun.serve({ port: 0, fetch: () => new Response("ok") });
  const port = srv.port!;
  srv.stop(true);
  // Keep well within ephemeral port range so base+45 stays < 65000
  return port > 60000 ? 22000 + (port % 10000) : port;
}

// ---------------------------------------------------------------------------
// Public fixture handle
// ---------------------------------------------------------------------------

export interface PhoenixLocalnet {
  rpcUrl: string;
  quoteMint: string;
  phoenixCollateralMint: string;
  solAssetId: number;
  fixture: SdkLocalnetFixture;
  refreshOraclePrices: (solPriceUsd?: number) => Promise<string>;
  airdropSol: (address: string, amountLamports: bigint) => Promise<string>;
  mintFakeUsdc: (ownerAddress: string, usdcRaw: bigint) => Promise<string>;
  buildParentDepositTxs: (params: {
    orbAddress: string;
    usdcAmount: bigint;
    skipRegister?: boolean;
  }) => Promise<{ unsigned: UnsignedTx; messageBytes: Uint8Array; wireBase64: string; parentTraderPda: string }>;
  submitSignedWireTx: (signedWireBase64: string, label?: string) => Promise<string>;
  readTraderState: (orbAddress: string, subaccountIndex: number) => Promise<DecodedTraderState | null>;
  stop: () => Promise<void>;
}

export async function startPhoenixLocalnet(): Promise<PhoenixLocalnet> {
  const { eternalSo, emberSo } = ensureProgramBinaries();
  const fixture = loadDefaultLocalnetFixture();

  // Derive deterministic fixture signers
  const signersBySeed = new Map<string, FixtureSigner>();
  const signersByAddress = new Map<string, FixtureSigner>();
  for (const s of fixture.signers) {
    const seedBytes = sha256Bytes(`${fixture.keypairBaseSeed}-${s.seed}`);
    const signer = createEd25519SignerFromSeed(seedBytes);
    if (signer.address !== s.pubkey) {
      throw new Error(`Fixture signer mismatch for ${s.name}: expected ${s.pubkey}, got ${signer.address}`);
    }
    signersBySeed.set(s.seed, signer);
    signersByAddress.set(signer.address, signer);
  }

  const basePort = pickFreePortBase();
  const rpcPort = basePort;
  const faucetPort = basePort + 2;
  const gossipPort = basePort + 4;
  const dynLo = basePort + 10;
  const dynHi = basePort + 42; // 33 ports (>= 27 required by Agave 4.1.1)
  const rpcUrl = `http://127.0.0.1:${rpcPort}`;
  const ledgerDir = mkdtempSync(join(tmpdir(), "agx-phoenix-localnet-"));

  const proc = Bun.spawn(
    [
      VALIDATOR_BIN,
      "--reset",
      "--ledger",
      ledgerDir,
      "--rpc-port",
      String(rpcPort),
      "--faucet-port",
      String(faucetPort),
      "--gossip-port",
      String(gossipPort),
      "--dynamic-port-range",
      `${dynLo}-${dynHi}`,
      "--bpf-program",
      PHOENIX_ETERNAL_PROGRAM,
      eternalSo,
      "--bpf-program",
      PHOENIX_EMBER_PROGRAM,
      emberSo,
      "--quiet",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );

  const stop = async () => {
    try {
      proc.kill("SIGTERM");
      for (let i = 0; i < 20; i++) {
        if (proc.exitCode !== null) break;
        await pauseTick("0.1");
      }
      if (proc.exitCode === null) proc.kill("SIGKILL");
    } catch {
      // already exited
    }
    rmSync(ledgerDir, { recursive: true, force: true });
  };

  try {
    // Wait for validator health
    let healthy = false;
    for (let i = 0; i < 120; i++) {
      try {
        const res = await fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
        });
        if ((await res.text()).includes('"ok"')) {
          healthy = true;
          break;
        }
      } catch {
        // still booting
      }
      await pauseTick("0.2");
    }
    if (!healthy) {
      throw new Error(`solana-test-validator did not become healthy on ${rpcUrl}`);
    }

    const waitForConfirmation = async (sig: string): Promise<void> => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const res = (await solanaJsonRpc({ url: rpcUrl }, "getSignatureStatuses", [
          [sig],
          { searchTransactionHistory: true },
        ])) as { value: Array<{ err: unknown; confirmationStatus?: string } | null> };
        const st = res.value?.[0];
        if (st) {
          if (st.err) throw new Error(`Tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`);
          if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return;
        }
        await pauseTick("0.05");
      }
      throw new Error(`Timed out confirming tx ${sig}`);
    };

    const submitSignedWireTx = async (signedWireBase64: string, label = "tx"): Promise<string> => {
      const sendOnce = (skipPreflight: boolean) =>
        solanaJsonRpc({ url: rpcUrl }, "sendTransaction", [
          signedWireBase64,
          { encoding: "base64", skipPreflight, preflightCommitment: "confirmed", maxRetries: 0 },
        ]) as Promise<string>;

      const sig = await sendOnce(false);
      const deadline = Date.now() + 30_000;
      let lastSend = Date.now();
      while (Date.now() < deadline) {
        const res = (await solanaJsonRpc({ url: rpcUrl }, "getSignatureStatuses", [
          [sig],
          { searchTransactionHistory: true },
        ])) as { value: Array<{ err: unknown; confirmationStatus?: string } | null> };
        const st = res.value?.[0];
        if (st) {
          if (st.err) throw new Error(`Tx ${sig} (${label}) failed on-chain: ${JSON.stringify(st.err)}`);
          if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return sig;
        } else if (Date.now() - lastSend >= 250) {
          lastSend = Date.now();
          await sendOnce(true).catch(() => {});
        }
        await pauseTick("0.05");
      }
      throw new Error(`Timed out confirming tx ${sig} (${label})`);
    };

    const sendFixtureIxs = async (params: {
      instructions: readonly SolanaInstruction[];
      feePayerSeed: string;
      computeUnitLimit?: number;
      label: string;
    }): Promise<string> => {
      const feePayer = signersBySeed.get(params.feePayerSeed);
      if (!feePayer) throw new Error(`Unknown fixture feePayerSeed: ${params.feePayerSeed}`);
      const payload =
        params.computeUnitLimit !== undefined
          ? [buildComputeUnitLimitIx(params.computeUnitLimit), ...params.instructions]
          : [...params.instructions];
      const unsigned = await solana.build({
        node: { url: rpcUrl },
        account: {
          family: "solana",
          accountType: "keypair",
          address: feePayer.address as AccountRef["address"],
          providerRef: feePayer.address,
        },
        network: SOLANA_MAINNET,
        payload,
      });
      const { wireBase64 } = assembleSignedWireTx(unsigned.messageBytes, signersByAddress);
      return submitSignedWireTx(wireBase64, params.label);
    };

    const airdropSol = async (addr: string, amountLamports: bigint): Promise<string> => {
      const sig = (await solanaJsonRpc({ url: rpcUrl }, "requestAirdrop", [
        addr,
        Number(amountLamports),
        { commitment: "confirmed" },
      ])) as string;
      await waitForConfirmation(sig);
      return sig;
    };

    // 1. Fund fixture signers in parallel
    const unusedTakerSeeds = new Set([
      "taker-0000",
      "taker-0001",
      "stop-loss-taker-0000",
      "stop-loss-executor",
    ]);
    const fundedSigners = fixture.signers.filter(
      (s) => s.initialLamports > 0 && !unusedTakerSeeds.has(s.seed),
    );
    await Promise.all(
      fundedSigners.map((s) => airdropSol(s.pubkey, BigInt(s.initialLamports))),
    );

    const txByName = (name: string): FixtureTransaction => {
      const found = [...fixture.setupTransactions, ...fixture.actionTemplates].find(
        (t) => t.name === name,
      );
      if (!found) throw new Error(`Missing fixture transaction: ${name}`);
      return found;
    };

    const sendWave = (name: string, ixs: readonly SerializedInstruction[], feePayerSeed = "payer") =>
      sendFixtureIxs({
        instructions: ixs.map(decodeFixtureInstruction),
        feePayerSeed,
        computeUnitLimit: 1_400_000,
        label: name,
      });

    const createFakeUsdcMint = txByName("createFakeUsdcMint");
    const initExchange = txByName("initializeExchange");
    const initMarkets = txByName("initializeMarkets");
    const oracleSetup = txByName("oracleSetPrices");
    const seedOrderbook = txByName("seedOrderbookTraderCollateral");
    const seedSpline = txByName("seedSplineTraderCollateral");
    const registerSplines = txByName("registerSplines");
    const orderbookPlaceLevels = txByName("orderbookPlaceLevels");
    const splineUpdatePrices = txByName("splineUpdatePrices");

    // 2. Replay 8 compacted waves (9 txs)
    await sendWave("wave1:mint+ember+rebirth", [
      ...createFakeUsdcMint.instructions,
      ...initExchange.instructions.slice(0, 4),
    ]);
    await sendWave("wave2:exchangeParams+oraclePerm", [
      ...initExchange.instructions.slice(4),
      ...oracleSetup.instructions.slice(0, 2),
    ]);
    await sendWave("wave3:market-BTC", initMarkets.instructions.slice(0, 3));
    await sendWave("wave4:market-ETH", initMarkets.instructions.slice(3, 6));
    await sendWave("wave5:market-SOL+oraclePrices", [
      ...initMarkets.instructions.slice(6, 9),
      oracleSetup.instructions[2]!,
    ]);
    await Promise.all([
      sendWave("wave6a:seedOrderbookTrader", seedOrderbook.instructions),
      sendWave("wave6b:seedSplineTrader", seedSpline.instructions),
    ]);
    await sendWave("wave7:registerAndPriceSplines", [
      ...registerSplines.instructions,
      ...splineUpdatePrices.instructions,
    ]);
    await sendWave("wave8:orderbookPlaceLevels", orderbookPlaceLevels.instructions, "orderbook-trader");

    const quoteMint = fixture.mints.find((m) => m.name === "fakeUsdc")!.pubkey;
    const phoenixCollateralMint = fixture.mints.find((m) => m.name === "phoenixCollateral")!.pubkey;
    const solMarketIdx = fixture.markets.findIndex((m) => m.symbol === "SOL");
    const solAssetId = solMarketIdx >= 0 ? solMarketIdx : 2;

    let oracleTimestamp = 1_900_000_010n;
    const refreshOraclePrices = async (_solPriceUsd?: number): Promise<string> => {
      oracleTimestamp += 10n;
      const oracleTemplate = fixture.actionTemplates.find((t) => t.name === "oracleSetPrices");
      if (!oracleTemplate) throw new Error("Missing oracleSetPrices actionTemplate");
      const decoded = decodeFixtureInstruction(oracleTemplate.instructions[0]!);
      const data = new Uint8Array(decoded.data);
      new DataView(data.buffer).setBigUint64(8, oracleTimestamp, true);
      return sendFixtureIxs({
        instructions: [{ ...decoded, data }],
        feePayerSeed: "price-oracle",
        label: `refreshOraclePrices(${oracleTimestamp})`,
      });
    };

    const mintFakeUsdc = async (ownerAddress: string, usdcRaw: bigint): Promise<string> => {
      const payer = signersBySeed.get("payer")!;
      const ata = deriveAssociatedTokenAddress(ownerAddress, quoteMint);
      return sendFixtureIxs({
        instructions: [
          buildCreateAtaIdempotentIx(payer.address, ownerAddress, quoteMint),
          buildSplMintToIx(quoteMint, ata, payer.address, usdcRaw),
        ],
        feePayerSeed: "payer",
        label: `mintFakeUsdc(${ownerAddress})`,
      });
    };

    const buildParentDepositTxs: PhoenixLocalnet["buildParentDepositTxs"] = async ({
      orbAddress,
      usdcAmount,
      skipRegister = false,
    }) => {
      const parentTraderPda = derivePhoenixTraderPda(orbAddress, 0, 0, fixture.programs.phoenixEternal);
      const orbFakeUsdcAta = deriveAssociatedTokenAddress(orbAddress, quoteMint);
      const orbPhoenixAta = deriveAssociatedTokenAddress(orbAddress, phoenixCollateralMint);

      const payload: SolanaInstruction[] = [
        buildComputeUnitLimitIx(400_000),
        ...(skipRegister
          ? []
          : [
              buildRegisterTraderIx({
                fixture,
                payer: orbAddress,
                trader: orbAddress,
                traderAccount: parentTraderPda,
                maxPositions: 128,
                traderPdaIndex: 0,
                subaccountIndex: 0,
              }),
            ]),
        buildCreateAtaIdempotentIx(orbAddress, orbAddress, phoenixCollateralMint),
        buildEmberDepositIx({
          fixture,
          owner: orbAddress,
          inputMint: quoteMint,
          outputMint: phoenixCollateralMint,
          inputTokenAccount: orbFakeUsdcAta,
          outputTokenAccount: orbPhoenixAta,
          amount: usdcAmount,
        }),
        buildDepositFundsIx({
          fixture,
          trader: orbAddress,
          traderTokenAccount: orbPhoenixAta,
          traderAccount: parentTraderPda,
          amount: usdcAmount,
        }),
      ];

      const unsigned = await solana.build({
        node: { url: rpcUrl },
        account: {
          family: "solana",
          accountType: "keypair",
          address: orbAddress as AccountRef["address"],
          providerRef: orbAddress,
        },
        network: SOLANA_MAINNET,
        payload,
      });

      const wire = new Uint8Array(1 + 64 + unsigned.messageBytes.length);
      wire[0] = 1;
      wire.set(unsigned.messageBytes, 65);
      return {
        unsigned,
        messageBytes: unsigned.messageBytes,
        wireBase64: Buffer.from(wire).toString("base64"),
        parentTraderPda,
      };
    };

    const readTraderState = async (
      orbAddress: string,
      subaccountIndex: number,
    ): Promise<DecodedTraderState | null> => {
      const pda = derivePhoenixTraderPda(orbAddress, 0, subaccountIndex, fixture.programs.phoenixEternal);
      const res = (await solanaJsonRpc({ url: rpcUrl }, "getAccountInfo", [
        pda,
        { encoding: "base64", commitment: "confirmed" },
      ])) as { value: { data: [string, string] } | null };
      if (!res.value) return null;
      const raw = new Uint8Array(Buffer.from(res.value.data[0], "base64"));
      return decodeTraderAccountBytes(pda, raw);
    };

    return {
      rpcUrl,
      quoteMint,
      phoenixCollateralMint,
      solAssetId,
      fixture,
      refreshOraclePrices,
      airdropSol,
      mintFakeUsdc,
      buildParentDepositTxs,
      submitSignedWireTx,
      readTraderState,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
