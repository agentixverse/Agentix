#!/usr/bin/env bun
/**
 * Local Base Mainnet Prague Fork + Auto-Funder Watcher (`bun run dev:base-fork`).
 *
 * Run this in your own terminal alongside `bun run dev:host` and `bun run dev:app`:
 *   1. Starts a local Anvil Prague fork of Base mainnet (eip155:8453) on 127.0.0.1:8545
 *      backed by an automatic multi-RPC failover forwarder.
 *   2. Deploys `AgentixCheck.sol` onto the fork and verifies Uniswap's Calibur delegate.
 *   3. Points `eip155:8453` in `.data/agentix.db` at the local fork + deployed AgentixCheck,
 *      and sets `price_source = chain-prices` if the host is up.
 *   4. Polls `.data/agentix.db` (read-only, non-blocking) every second and automatically
 *      funds any active Uniswap / Base orb wallet (`orb_addresses`) with test ETH + Base USDC.
 *   5. On Ctrl+C (SIGINT/SIGTERM), stops Anvil and restores `eip155:8453` back to mainnet.
 *
 * Flags / env:
 *   --port <8545>         (BASE_FORK_PORT)   Anvil listen port
 *   --eth <5>             (BASE_FORK_ETH)    ETH to drop on each Base orb
 *   --usdc <10000>        (BASE_FORK_USDC)   Base USDC to drop on each Base orb
 *   --db <path>           (AGENTIX_DATA_DIR) SQLite DB path (default .data/agentix.db)
 *   --host-url <url>      (AGENTIX_HOST_URL) Running Agentix host (default http://127.0.0.1:4848)
 *   --poll-ms <1000>                         DB poll interval in ms
 *   --auto-accept                            Also call POST /orbs/:id/accept_balances after funding
 */
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CALIBUR = "0x000000005c84F8Fd50b21CAC312528A64437030e";
const ANVIL_0 = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const BASE_CAIP2 = "eip155:8453";
const BASE_CHAIN_HEX = "0x2105";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DEFAULT_BASE_NODES = JSON.stringify(["https://mainnet.base.org"]);

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

const PORT = Number(argValue("--port") ?? process.env.BASE_FORK_PORT ?? "8545");
const ETH_AMOUNT = Number(argValue("--eth") ?? process.env.BASE_FORK_ETH ?? "5");
const USDC_AMOUNT = Number(argValue("--usdc") ?? process.env.BASE_FORK_USDC ?? "10000");
const POLL_MS = Math.max(250, Number(argValue("--poll-ms") ?? "1000"));
const AUTO_ACCEPT = process.argv.includes("--auto-accept");
const DATA_DIR = process.env.AGENTIX_DATA_DIR
  ? resolve(process.env.AGENTIX_DATA_DIR)
  : resolve(REPO_ROOT, ".data");
const DB_PATH = argValue("--db") ? resolve(argValue("--db")!) : join(DATA_DIR, "agentix.db");
const HOST_URL = (argValue("--host-url") ?? process.env.AGENTIX_HOST_URL ?? "http://127.0.0.1:4848").replace(/\/+$/, "");
const LOCAL_RPC = `http://127.0.0.1:${PORT}`;

const UPSTREAM_RPCS = [
  process.env.BASE_FORK_RPC,
  "https://mainnet.base.org",
  "https://base.meowrpc.com",
  "https://base.drpc.org",
].filter((u): u is string => Boolean(u && u.trim()));

const ts = () => new Date().toLocaleTimeString();
const log = (msg: string) => console.log(`[${ts()}] [base-fork] ${msg}`);
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

async function rpcCall(url: string, method: string, params: unknown[] = []): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: unknown; error?: unknown };
  if (json.error) throw new Error(`${method} failed: ${JSON.stringify(json.error)}`);
  return json.result;
}

function loadAgentixCheckBytecode(): string {
  const outDir = join(REPO_ROOT, "packages", "wallet", "out");
  const artifactPath = join(outDir, "AgentixCheck.sol", "AgentixCheck.json");
  if (!existsSync(artifactPath)) {
    log("Compiling AgentixCheck.sol via forge…");
    const proc = Bun.spawnSync(
      ["forge", "build", "--evm-version", "cancun", "--out", outDir, join(REPO_ROOT, "packages", "wallet", "contracts", "AgentixCheck.sol")],
      { cwd: join(REPO_ROOT, "packages", "wallet"), stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode !== 0) {
      throw new Error(`forge build failed: ${new TextDecoder().decode(proc.stderr)}`);
    }
  }
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { bytecode?: { object?: string } };
  const bytecode = artifact.bytecode?.object;
  if (!bytecode || !bytecode.startsWith("0x")) {
    throw new Error(`Missing bytecode in ${artifactPath}`);
  }
  return bytecode;
}

async function deployAgentixCheck(rpcUrl: string): Promise<string> {
  const bytecode = loadAgentixCheckBytecode();
  await rpcCall(rpcUrl, "anvil_setBalance", [ANVIL_0, "0x56BC75E2D63100000"]);
  const txHash = (await rpcCall(rpcUrl, "eth_sendTransaction", [{ from: ANVIL_0, data: bytecode }])) as string;
  let rcpt = (await rpcCall(rpcUrl, "eth_getTransactionReceipt", [txHash])) as { contractAddress?: string } | null;
  if (!rcpt) {
    await rpcCall(rpcUrl, "evm_mine", []);
    rcpt = (await rpcCall(rpcUrl, "eth_getTransactionReceipt", [txHash])) as { contractAddress?: string } | null;
  }
  if (!rcpt?.contractAddress) throw new Error("AgentixCheck deployment returned no contractAddress");
  return rcpt.contractAddress;
}

function startRpcFailoverProxy(upstreams: readonly string[]) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = await req.text();
      let lastErr: unknown;
      for (const url of upstreams) {
        try {
          const up = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
            signal: AbortSignal.timeout(12_000),
          });
          if (up.status === 403 || up.status === 429 || up.status >= 500) continue;
          return new Response(await up.text(), {
            status: up.status,
            headers: { "content-type": "application/json" },
          });
        } catch (e) {
          lastErr = e;
        }
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: String(lastErr ?? "upstream Base RPCs failed") } }),
        { status: 502, headers: { "content-type": "application/json" } },
      );
    },
  });
}

async function fundAddress(rpcUrl: string, address: string, ethWhole: number, usdcWhole: number) {
  const ethWei = BigInt(Math.round(ethWhole * 1e6)) * 1_000_000_000_000n;
  const usdcRaw = BigInt(Math.round(usdcWhole * 1_000_000));

  await rpcCall(rpcUrl, "anvil_setBalance", [address, `0x${ethWei.toString(16)}`]);

  // Circle FiatTokenV2_2 USDC balance mapping is slot 9 on Base mainnet.
  const idx = Bun.spawnSync(["cast", "index", "address", address, "9"], { stdout: "pipe", stderr: "pipe" });
  if (idx.exitCode !== 0) {
    throw new Error(`cast index failed: ${new TextDecoder().decode(idx.stderr)}`);
  }
  const slot = new TextDecoder().decode(idx.stdout).trim();
  await rpcCall(rpcUrl, "anvil_setStorageAt", [BASE_USDC, slot, `0x${usdcRaw.toString(16).padStart(64, "0")}`]);
}

function readHostToken(): string | null {
  if (process.env.AGENTIX_API_TOKEN) return process.env.AGENTIX_API_TOKEN.trim();
  const tokenPath = join(DATA_DIR, "api.token");
  if (!existsSync(tokenPath)) return null;
  return readFileSync(tokenPath, "utf8").trim();
}

async function ensurePriceSource() {
  const token = readHostToken();
  if (!token) return;
  try {
    const res = await fetch(`${HOST_URL}/price_source`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ thread: "chain-prices" }),
      signal: AbortSignal.timeout(3_000),
    });
    if (res.ok) log("Host price_source verified: chain-prices");
  } catch {
    // Host may not be started yet; harmless.
  }
}

async function tryAutoAcceptBalances(orbId: number, orbName: string) {
  const token = readHostToken();
  if (!token) return;
  // Wait briefly for clock.5s statement.uniswap to land on the host
  await Bun.sleep(6_000);
  try {
    const res = await fetch(`${HOST_URL}/orbs/${orbId}/accept_balances`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      log(`Auto-accepted initial fork balances for orb #${orbId} "${orbName}"`);
    }
  } catch {
    // Best effort only
  }
}

interface OrbAddrRow {
  id: string;
  orb_id: number;
  orb_name: string;
  address: string;
}

function queryBaseOrbAddresses(dbPath: string): OrbAddrRow[] {
  if (!existsSync(dbPath)) return [];
  const db = new Database(dbPath, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout = 3000;");
    return db
      .query<OrbAddrRow, []>(
        `SELECT DISTINCT oa.id, oa.orb_id, o.name AS orb_name, oa.address
         FROM orb_addresses oa
         JOIN orbs o ON o.id = oa.orb_id
         LEFT JOIN address_networks an ON an.address_id = oa.id AND an.network = 'eip155:8453'
         WHERE oa.chain_type = 'eip155'
           AND oa.released_at IS NULL
           AND o.state != 'archived'
           AND (an.network = 'eip155:8453' OR o.network = 'uniswap')
         ORDER BY oa.created_at ASC`,
      )
      .all();
  } finally {
    db.close();
  }
}

interface SavedChainRow {
  nodes: string;
  check_contract: string | null;
  delegate_contract: string | null;
}

function saveAndWireChain(dbPath: string, rpcUrl: string, checkContract: string): SavedChainRow | null {
  if (!existsSync(dbPath)) {
    log(`Warning: DB not found at ${dbPath} yet — will keep watching once host creates it.`);
    return null;
  }
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const prev = db
      .query<SavedChainRow, [string]>("SELECT nodes, check_contract, delegate_contract FROM chains WHERE caip2 = ?")
      .get(BASE_CAIP2);

    // If a prior interrupted fork left localhost in chains, restore to mainnet Base on exit.
    const restore: SavedChainRow =
      prev && !prev.nodes.includes("127.0.0.1") && !prev.nodes.includes("localhost")
        ? prev
        : { nodes: DEFAULT_BASE_NODES, check_contract: null, delegate_contract: prev?.delegate_contract ?? CALIBUR };

    db.query("UPDATE chains SET nodes = ?, check_contract = ?, delegate_contract = ? WHERE caip2 = ?").run(
      JSON.stringify([rpcUrl]),
      checkContract,
      CALIBUR,
      BASE_CAIP2,
    );
    return restore;
  } finally {
    db.close();
  }
}

function restoreChain(dbPath: string, saved: SavedChainRow | null) {
  if (!saved || !existsSync(dbPath)) return;
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.query("UPDATE chains SET nodes = ?, check_contract = ?, delegate_contract = ? WHERE caip2 = ?").run(
      saved.nodes,
      saved.check_contract,
      saved.delegate_contract,
      BASE_CAIP2,
    );
    log(`Restored ${BASE_CAIP2} in ${dbPath} → ${saved.nodes}`);
  } catch (e) {
    log(`Could not restore ${BASE_CAIP2} in DB: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    db.close();
  }
}

async function main() {
  // Verify Foundry tools exist
  for (const bin of ["anvil", "cast"]) {
    if (!Bun.which(bin)) {
      console.error(`Missing required binary "${bin}". Install Foundry (https://book.getfoundry.sh).`);
      process.exit(1);
    }
  }

  // Ensure port is free
  try {
    const probe = await fetch(LOCAL_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(500),
    });
    if (probe.ok) {
      console.error(`Port ${PORT} is already serving JSON-RPC (${LOCAL_RPC}). Stop it or pass --port <other>.`);
      process.exit(1);
    }
  } catch {
    // Good — port is free.
  }

  const proxy = startRpcFailoverProxy(UPSTREAM_RPCS);
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  log(`Starting Base Mainnet Prague fork on ${LOCAL_RPC} (upstreams: ${UPSTREAM_RPCS.join(", ")})…`);

  const anvil = Bun.spawn(
    ["anvil", "--fork-url", proxyUrl, "--chain-id", "8453", "--hardfork", "prague", "--host", "127.0.0.1", "--port", String(PORT)],
    { stdout: "ignore", stderr: "pipe" },
  );

  let savedChain: SavedChainRow | null = null;
  let stopping = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const cleanup = (signal?: string) => {
    if (stopping) return;
    stopping = true;
    if (pollTimer) clearInterval(pollTimer);
    if (signal) log(`Received ${signal} — shutting down local Base fork…`);
    restoreChain(DB_PATH, savedChain);
    try {
      anvil.kill("SIGTERM");
    } catch {
      // already stopped
    }
    try {
      proxy.stop(true);
    } catch {
      // already stopped
    }
    process.exit(0);
  };

  process.on("SIGINT", () => cleanup("SIGINT"));
  process.on("SIGTERM", () => cleanup("SIGTERM"));

  // Wait for Anvil to respond
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (anvil.exitCode !== null) {
      const errText = await new Response(anvil.stderr).text();
      proxy.stop(true);
      throw new Error(`anvil exited early (${anvil.exitCode}): ${errText.trim()}`);
    }
    try {
      const cid = await rpcCall(LOCAL_RPC, "eth_chainId");
      if (cid === BASE_CHAIN_HEX) {
        ready = true;
        break;
      }
    } catch {
      // still booting
    }
    await Bun.sleep(250);
  }
  if (!ready) {
    cleanup();
    throw new Error(`Anvil did not become ready on ${LOCAL_RPC}`);
  }

  const blockHex = (await rpcCall(LOCAL_RPC, "eth_blockNumber")) as string;
  const calCode = (await rpcCall(LOCAL_RPC, "eth_getCode", [CALIBUR, "latest"])) as string;
  if (!calCode || calCode === "0x" || calCode.length < 20) {
    cleanup();
    throw new Error(`Uniswap Calibur delegate ${CALIBUR} has no bytecode on fork`);
  }

  const checkContract = await deployAgentixCheck(LOCAL_RPC);
  savedChain = saveAndWireChain(DB_PATH, LOCAL_RPC, checkContract);
  await ensurePriceSource();

  log(`Base Prague fork ready at block #${parseInt(blockHex, 16)} (${LOCAL_RPC})`);
  log(`  Calibur delegate: ${CALIBUR}`);
  log(`  AgentixCheck:     ${checkContract}`);
  log(`  Auto-fund amount: ${ETH_AMOUNT} ETH + ${USDC_AMOUNT.toLocaleString()} USDC per new Base orb`);
  log(`  Watching DB:      ${DB_PATH} (Ctrl+C restores Base mainnet cleanly)`);

  const funded = new Set<string>();
  let scanning = false;

  const scanAndFund = async () => {
    if (scanning || stopping) return;
    scanning = true;
    try {
      // If DB didn't exist at boot, wire chains as soon as it appears
      if (!savedChain && existsSync(DB_PATH)) {
        savedChain = saveAndWireChain(DB_PATH, LOCAL_RPC, checkContract);
        await ensurePriceSource();
      }
      const rows = queryBaseOrbAddresses(DB_PATH);
      for (const row of rows) {
        const key = row.address.toLowerCase();
        if (funded.has(key)) continue;
        funded.add(key);
        try {
          await fundAddress(LOCAL_RPC, row.address, ETH_AMOUNT, USDC_AMOUNT);
          log(
            `Funded orb #${row.orb_id} "${row.orb_name}" (${shortAddr(row.address)}) → ${ETH_AMOUNT} ETH + ${USDC_AMOUNT.toLocaleString()} USDC`,
          );
          if (AUTO_ACCEPT) {
            void tryAutoAcceptBalances(row.orb_id, row.orb_name);
          }
        } catch (e) {
          funded.delete(key);
          log(`Failed to fund ${shortAddr(row.address)}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } catch (e) {
      // Transient SQLite busy / schema boot — retry on next tick
      log(`Watch tick skipped: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      scanning = false;
    }
  };

  await scanAndFund();
  pollTimer = setInterval(() => void scanAndFund(), POLL_MS);

  // If anvil exits unexpectedly, restore chains and exit non-zero
  const code = await anvil.exited;
  if (!stopping) {
    log(`Anvil exited unexpectedly with code ${code}`);
    restoreChain(DB_PATH, savedChain);
    proxy.stop(true);
    process.exit(code || 1);
  }
}

main().catch((err) => {
  console.error(`[base-fork] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
