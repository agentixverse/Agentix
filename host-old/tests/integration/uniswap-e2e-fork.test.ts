/**
 * Step 12.8 — Part E: Full-Stack Base + Arbitrum Prague Fork E2E Integration Test.
 *
 * ZERO mocked trading door, ZERO manual action/limit inserts, ZERO manual liftKill workarounds:
 *   1. Real Base (`eip155:8453`) & Arbitrum One (`eip155:42161`) Anvil Prague forks + deployed `AgentixCheck` + Calibur v1.1.0.
 *   2. Real `createHost` + `workerd` (`threads/uniswap` + `threads/chain-prices`, 0 scan flags) + `PUT /price_source = chain-prices`.
 *   3. Real live sector (`auto_approve_usd`), local Treasury wallet, Base orb creation, fork funding, natural `clock.5s` `statement.uniswap`
 *      arrival (proving `no_statement` never fires), real `POST /orbs/:id/accept_balances` for external deposit, and `chain-prices` USD valuation.
 *   4. Multi-network `GET /threads/uniswap/assets?orb_id=...` filtering before & after enabling Arbitrum on the same orb.
 *   5. Real Composer strategy (`POST /templates` → `POST /deployments` → `POST /deployments/:id/approve`) → REAL Door (`trading.enter`) →
 *      live `chain-prices` pricing & Door-computed `min_out`/`max_in` → `sign-handler` Decision-74 strict `approve` + EIP-7702 Calibur +
 *      `AgentixCheck` → `SwapRouter02` on Base → verified Door `fill` + `fee` + `moved` journal & double-entry postings + post-swap
 *      `statement.uniswap` reconciliation (zero `unexplained_money` kills!) + zero residual ERC-20 allowance.
 *   6. Real kill-close (`POST /sectors/:id/kill` `level: "flatten"`) flattening Base WETH → USDC through the Door, recording the closing
 *      fill + fee, transitioning the mission to `closed`, returning on-chain Base WETH to 0, zeroing allowance, and reconciling cleanly.
 *   7. Real multi-network switch on the SAME orb: enable Arbitrum (`eip155:42161`), fund Arbitrum fork, accept deposit via REST,
 *      execute a real Composer + Door buy on Arbitrum, then close via `POST /missions/:id/close` with full reconciliation.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHost } from "../../src/composition/host";
import { openDatabase } from "../../src/infrastructure/database";
import { readActionLimits } from "../../src/trading/chain-limits";

type Address = `0x${string}`;
type Hex = `0x${string}`;

const padAddr = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const padUint = (n: bigint) => n.toString(16).padStart(64, "0");
const encodeErc20BalanceOf = (owner: Address): Hex => `0x70a08231${padAddr(owner)}`;
const encodeErc20Allowance = (owner: Address, spender: Address): Hex =>
  `0xdd62ed3e${padAddr(owner)}${padAddr(spender)}`;

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const THREADS_DIR = join(REPO_ROOT, "threads");
const CALIBUR: Address = "0x000000005c84F8Fd50b21CAC312528A64437030e";
const ANVIL_ACCOUNT_0: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

const BASE = {
  caip2: "eip155:8453" as const,
  chainId: 8453,
  upstreamRpc: "https://mainnet.base.org",
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481" as Address,
  weth: "0x4200000000000000000000000000000000000006" as Address,
  usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address,
  nativeAsset: "native:eip155:8453",
  wethAsset: "erc20:eip155:8453:0x4200000000000000000000000000000000000006",
  usdcAsset: "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
};

const ARB = {
  caip2: "eip155:42161" as const,
  chainId: 42161,
  upstreamRpc: "https://arb1.arbitrum.io/rpc",
  swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45" as Address,
  weth: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1" as Address,
  usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address,
  nativeAsset: "native:eip155:42161",
  wethAsset: "erc20:eip155:42161:0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  usdcAsset: "erc20:eip155:42161:0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
};

function loadAgentixCheckBytecode(): Hex {
  const outDir = join(REPO_ROOT, "packages", "wallet", "out");
  const artifactPath = join(outDir, "AgentixCheck.sol", "AgentixCheck.json");
  if (!existsSync(artifactPath)) {
    const proc = Bun.spawnSync(
      ["forge", "build", "--evm-version", "cancun", "--out", outDir, join(REPO_ROOT, "packages", "wallet", "contracts", "AgentixCheck.sol")],
      { cwd: join(REPO_ROOT, "packages", "wallet"), stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode !== 0) {
      throw new Error(`forge build failed: ${new TextDecoder().decode(proc.stderr)}`);
    }
  }
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as { bytecode?: { object?: string } };
  return artifact.bytecode!.object! as Hex;
}

async function rpcCall(url: string, method: string, params: unknown[]) {
  const res = (await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }).then((r) => r.json())) as { result?: unknown; error?: unknown };
  if (res.error) throw new Error(`${method} failed: ${JSON.stringify(res.error)}`);
  return res.result;
}

async function deployAgentixCheckOnFork(rpcUrl: string, bytecode: Hex): Promise<Address> {
  await rpcCall(rpcUrl, "anvil_setBalance", [ANVIL_ACCOUNT_0, "0x56BC75E2D63100000"]);
  const txHash = (await rpcCall(rpcUrl, "eth_sendTransaction", [{ from: ANVIL_ACCOUNT_0, data: bytecode }])) as string;
  let rcpt = (await rpcCall(rpcUrl, "eth_getTransactionReceipt", [txHash])) as { contractAddress?: string } | null;
  if (!rcpt) {
    await rpcCall(rpcUrl, "evm_mine", []);
    rcpt = (await rpcCall(rpcUrl, "eth_getTransactionReceipt", [txHash])) as { contractAddress?: string } | null;
  }
  if (!rcpt?.contractAddress) throw new Error(`AgentixCheck deploy failed on ${rpcUrl}`);
  return rcpt.contractAddress as Address;
}

async function erc20BalanceOf(rpcUrl: string, token: Address, owner: Address): Promise<bigint> {
  const res = (await rpcCall(rpcUrl, "eth_call", [{ to: token, data: encodeErc20BalanceOf(owner) }, "latest"])) as string;
  return BigInt(res === "0x" ? "0x0" : res);
}

async function erc20Allowance(rpcUrl: string, token: Address, owner: Address, spender: Address): Promise<bigint> {
  const res = (await rpcCall(rpcUrl, "eth_call", [{ to: token, data: encodeErc20Allowance(owner, spender) }, "latest"])) as string;
  return BigInt(res === "0x" ? "0x0" : res);
}

async function ethBalanceOf(rpcUrl: string, owner: Address): Promise<bigint> {
  const res = (await rpcCall(rpcUrl, "eth_getBalance", [owner, "latest"])) as string;
  return BigInt(res === "0x" ? "0x0" : res);
}

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch {
      // best-effort teardown
    }
  }
});

async function getFreePort(): Promise<number> {
  const srv = Bun.serve({ port: 0, fetch: () => new Response("ok") });
  const port = srv.port!;
  srv.stop(true);
  return port;
}

async function pauseTick(seconds = "0.25") {
  await Bun.spawn(["sleep", seconds], { stdout: "ignore", stderr: "ignore" }).exited;
}

async function waitFor<T>(check: () => Promise<T | null | undefined | false>, label: string, timeoutMs = 45_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await pauseTick("0.3");
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ` (last error: ${String(lastError)})` : ""}`);
}

async function startAnvilFork(upstreamRpcs: string[]): Promise<{ rpcUrl: string }> {
  const fwd = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.text();
      let lastErr: unknown;
      for (const url of upstreamRpcs) {
        try {
          const up = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
            signal: AbortSignal.timeout(10_000),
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
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: String(lastErr ?? "upstream failed") } }),
        { status: 502, headers: { "content-type": "application/json" } },
      );
    },
  });
  cleanups.push(() => fwd.stop(true));

  const port = await getFreePort();
  const proc = Bun.spawn(
    ["anvil", "--fork-url", `http://127.0.0.1:${fwd.port}`, "--hardfork", "prague", "--port", String(port)],
    { stdout: "ignore", stderr: "ignore" },
  );
  cleanups.push(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // already dead
    }
  });

  const rpcUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try {
      const id = await rpcCall(rpcUrl, "eth_chainId", []);
      if (typeof id === "string" && id.startsWith("0x")) return { rpcUrl };
    } catch {
      // still booting
    }
    await pauseTick("0.2");
  }
  throw new Error(`Anvil fork for ${upstreamRpcs[0]} did not become ready on ${rpcUrl}`);
}

async function fundOrbOnFork(rpcUrl: string, orbAddr: Address, usdcAddr: Address, usdcRaw: bigint) {
  // 1 ETH + set Circle FiatTokenV2_2 USDC balance mapping (slot 9) directly via anvil_setStorageAt.
  await rpcCall(rpcUrl, "anvil_setBalance", [orbAddr, "0xDE0B6B3A7640000"]);
  const idx = Bun.spawnSync(["cast", "index", "address", orbAddr, "9"], { stdout: "pipe", stderr: "pipe" });
  if (idx.exitCode !== 0) throw new Error(`cast index failed: ${new TextDecoder().decode(idx.stderr)}`);
  const slot = new TextDecoder().decode(idx.stdout).trim();
  await rpcCall(rpcUrl, "anvil_setStorageAt", [usdcAddr, slot, `0x${padUint(usdcRaw)}`]);
}

function buildSpotBuyStrategy(name: string, pair: [string, string], spendUsdc: number): string {
  return JSON.stringify({
    agentix: 2,
    name,
    directions: `Buy ${pair[0]} with ${spendUsdc} USDC on Uniswap and hold until closed.`,
    explore: { every: "1h" },
    uses: { main: { orb: "uniswap" } },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: pair },
      spend_usdc: { schema: { type: "number", exclusiveMinimum: 0 }, by: "fixed", default: spendUsdc },
    },
    tree: {
      id: "root",
      kind: "line",
      title: name,
      children: [
        {
          id: "entry_buy",
          kind: "call",
          title: "Buy at market",
          tags: ["entry"],
          tool: "main.trade",
          deadline: "1h",
          input: {
            spot: {
              assets: { cel: "pair" },
              side: "buy",
              type: "market",
              quote_qty: { cel: "spend_usdc" },
            },
          },
          as: "entry",
        },
        {
          id: "hold",
          kind: "wait",
          title: "Hold until closed",
          if: "false",
        },
        {
          id: "exit_sell",
          kind: "call",
          title: "Sell at market",
          tags: ["exit"],
          tool: "main.trade",
          deadline: "1h",
          input: {
            spot: {
              assets: { cel: "pair" },
              side: "sell",
              type: "market",
              qty: "held",
            },
          },
          as: "exit",
        },
      ],
    },
  });
}

describe("12.8 Part E: Uniswap Base + Arbitrum Full-Stack Door + Kill-Close E2E", () => {
  test(
    "full Door flow: chain-prices valuation, live statement reconciliation, Base buy, kill-close flatten, and Arbitrum multi-network switch on one orb",
    async () => {
      // 1) Boot both Base & Arbitrum Prague forks in parallel
      const [baseFork, arbFork] = await Promise.all([
        startAnvilFork([BASE.upstreamRpc, "https://base.meowrpc.com", "https://base.drpc.org"]),
        startAnvilFork([ARB.upstreamRpc, "https://arbitrum.drpc.org"]),
      ]);

      // 2) Deploy AgentixCheck.sol onto both forks
      const checkBytecode = loadAgentixCheckBytecode();
      const [baseCheck, arbCheck] = await Promise.all([
        deployAgentixCheckOnFork(baseFork.rpcUrl, checkBytecode),
        deployAgentixCheckOnFork(arbFork.rpcUrl, checkBytecode),
      ]);
      expect(baseCheck).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(arbCheck).toMatch(/^0x[0-9a-fA-F]{40}$/);

      // 3) Boot ONE real host against real threads/ + temp dataDir (zero manual sandboxes/actions/kills)
      const dataDir = mkdtempSync(join(tmpdir(), "agx-uniswap-e2e-"));
      cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
      const masterKey = randomBytes(32);

      const host = createHost(
        {
          dataDir,
          threadsDir: THREADS_DIR,
          port: 0,
          model: null,
          devMode: true,
          drainMs: 250,
          scoutMs: 60_000,
        },
        {
          masterKey: async () => masterKey,
          callTimeoutMs: 45_000,
          reflexMs: 500,
        },
      );
      await host.start();
      cleanups.push(() => host.stop("test-done"));

      const baseUrl = `http://127.0.0.1:${host.status().port}`;
      const token = readFileSync(join(dataDir, "api.token"), "utf8").trim();
      const api = async (path: string, init?: RequestInit) => {
        const res = await fetch(`${baseUrl}${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            ...(init?.headers ?? {}),
          },
        });
        const body = (await res.json()) as any;
        return { status: res.status, body };
      };

      const statementCount = async () => {
        const b = await api("/bus");
        return Number(b.body?.room_counts?.["statement.uniswap"] ?? 0);
      };
      const waitForFreshStatement = async (label: string) => {
        const before = await statementCount();
        // Wait for two increments so at least one full statement generated AFTER the swap has been applied by reconcile.ts
        await waitFor(async () => ((await statementCount()) >= before + 2 ? true : null), label, 25_000);
      };

      // 4) Point host chains table at local Base & Arbitrum Prague forks + deployed AgentixCheck + Calibur
      const db = openDatabase(join(dataDir, "agentix.db"));
      cleanups.push(() => db.close());
      db.query("UPDATE chains SET nodes = ?, check_contract = ?, delegate_contract = ? WHERE caip2 = ?").run(
        JSON.stringify([baseFork.rpcUrl]),
        baseCheck,
        CALIBUR,
        BASE.caip2,
      );
      db.query("UPDATE chains SET nodes = ?, check_contract = ?, delegate_contract = ? WHERE caip2 = ?").run(
        JSON.stringify([arbFork.rpcUrl]),
        arbCheck,
        CALIBUR,
        ARB.caip2,
      );

      // 5) Assert threads/uniswap & threads/chain-prices installed with 0 scan flags; set price_source = chain-prices
      const threadsRes = await api("/threads");
      expect(threadsRes.status).toBe(200);
      const uniswapRel = threadsRes.body.find((r: any) => r.name === "uniswap" && r.state === "installed");
      const chainPricesRel = threadsRes.body.find((r: any) => r.name === "chain-prices" && r.state === "installed");
      expect(uniswapRel).toBeDefined();
      expect(uniswapRel.scan?.flags ?? []).toEqual([]);
      expect(chainPricesRel).toBeDefined();
      expect(chainPricesRel.scan?.flags ?? []).toEqual([]);

      const psRes = await api("/price_source", {
        method: "PUT",
        body: JSON.stringify({ thread: "chain-prices" }),
      });
      expect(psRes.status).toBe(200);
      expect(psRes.body.thread).toBe("chain-prices");

      // 6) Create live sector with $100 auto-approve limit, connect local wallet provider, install uniswap, create orb on Base
      const secRes = await api("/sectors", {
        method: "POST",
        body: JSON.stringify({ command_id: "cmd-sec-uni-001", name: "Uniswap Live", mode: "live" }),
      });
      expect(secRes.status).toBe(201);
      const sectorId = secRes.body.id as number;

      const polRes = await api(`/sectors/${sectorId}/policy`, {
        method: "PUT",
        body: JSON.stringify({ auto_approve_usd: "10000000000" }), // $100 in 8-dec USD
      });
      expect(polRes.status).toBe(200);

      const provRes = await api(`/sectors/${sectorId}/treasury/providers`, {
        method: "POST",
        body: JSON.stringify({ name: "Local Keychain", provider: "local", config: {} }),
      });
      expect(provRes.status).toBe(201);
      const providerConnId = provRes.body.connection.id as string;

      const instRes = await api(`/sectors/${sectorId}/threads/uniswap/install`, { method: "POST", body: "{}" });
      expect(instRes.status).toBe(200);

      const orbRes = await api("/orbs", {
        method: "POST",
        body: JSON.stringify({
          command_id: "cmd-orb-uni-001",
          sector_id: sectorId,
          name: "Uni Orb",
          network: "uniswap",
          wallet: { provider_connection_id: providerConnId, gas_reserve: "0.01" },
        }),
      });
      expect(orbRes.status).toBe(201);
      const orbId = orbRes.body.id as number;

      const orbsTreas = await api(`/sectors/${sectorId}/treasury/orbs`);
      expect(orbsTreas.status).toBe(200);
      const orbWallet = orbsTreas.body.orbs.find((o: any) => o.orbId === orbId);
      const orbAddrEntry = orbWallet.addresses[0];
      const orbAddress = orbAddrEntry.address as Address;
      expect(orbAddrEntry.networks.map((n: any) => n.network)).toEqual([BASE.caip2]);

      // 7) Fund orb on Base fork (1 ETH + 50 USDC) and wait for natural clock.5s statement.uniswap arrival
      await fundOrbOnFork(baseFork.rpcUrl, orbAddress, BASE.usdc, 50_000_000n);

      await waitFor(async () => {
        const o = await api(`/orbs/${orbId}`);
        return o.status === 200 && o.body.state === "connected" ? o.body : null;
      }, "orb connected");

      const balanceAmountOf = (row: any): string | null =>
        typeof row?.amount === "string" ? row.amount : typeof row?.amount?.amount === "string" ? row.amount.amount : null;

      const baseBalances = await waitFor(async () => {
        const b = await api(`/orbs/${orbId}/balances`);
        if (b.status !== 200 || !Array.isArray(b.body)) return null;
        const usdc = b.body.find((r: any) => r.asset === BASE.usdcAsset && balanceAmountOf(r) === "50000000");
        return usdc ? (b.body as Array<any>) : null;
      }, "natural Base statement arrival via clock.5s");
      expect(baseBalances.some((r: any) => r.asset === BASE.nativeAsset && balanceAmountOf(r) === "1000000000000000000")).toBe(true);

      // Verify NO `no_statement` kill ever fired; if an opening 0-baseline beat funding, accept external deposit via real REST route
      const killsAfterBaseFund = await api(`/sectors/${sectorId}/kills`);
      expect(killsAfterBaseFund.status).toBe(200);
      expect(killsAfterBaseFund.body.some((k: any) => k.reason === "no_statement")).toBe(false);
      if (killsAfterBaseFund.body.some((k: any) => k.reason === "unexplained_money")) {
        const acc = await api(`/orbs/${orbId}/accept_balances`, { method: "POST", body: "{}" });
        expect(acc.status).toBe(200);
      }
      expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);

      // Prove `chain-prices` values Base ETH + USDC live via host valuation endpoint
      const valRes = await api(`/orbs/${orbId}/value`);
      expect(valRes.status).toBe(200);
      expect(BigInt(valRes.body.total?.amount ?? valRes.body.usd?.amount ?? "0")).toBeGreaterThan(50_00000000n);

      // 8) Multi-network assets filtering BEFORE enabling Arbitrum: Base only
      const exactFour = [BASE.wethAsset, BASE.usdcAsset, ARB.wethAsset, ARB.usdcAsset].join(",");
      const baseAssetsRes = await api(`/threads/uniswap/assets?orb_id=${orbId}&assets=${encodeURIComponent(exactFour)}`);
      expect(baseAssetsRes.status).toBe(200);
      const baseAssetIds = baseAssetsRes.body.items.map((i: any) => i.asset);
      expect(baseAssetIds).toContain(BASE.wethAsset);
      expect(baseAssetIds).toContain(BASE.usdcAsset);
      expect(baseAssetIds).not.toContain(ARB.wethAsset);
      expect(baseAssetIds).not.toContain(ARB.usdcAsset);

      // 9) Base Buy through REAL Composer + REAL Door + REAL chain-prices + SwapRouter02 + AgentixCheck
      const baseTplRes = await api("/templates", {
        method: "POST",
        body: JSON.stringify({
          command_id: "cmd-tpl-base-buy",
          name: "Uniswap Base Buy",
          file: buildSpotBuyStrategy("uniswap-base-buy", [BASE.wethAsset, BASE.usdcAsset], 10),
        }),
      });
      expect(baseTplRes.status).toBe(201);

      const baseDepRes = await api("/deployments", {
        method: "POST",
        body: JSON.stringify({
          command_id: "cmd-dep-base-buy",
          version_id: baseTplRes.body.version_id,
          sector_id: sectorId,
          orb_id: orbId,
          lanes: { main: orbId },
          explore: "once",
        }),
      });
      if (baseDepRes.status !== 201) {
        throw new Error(`POST /deployments (Base) failed (${baseDepRes.status}): ${JSON.stringify(baseDepRes.body)}`);
      }
      expect(baseDepRes.status).toBe(201);
      const baseDepId = baseDepRes.body.id as number;

      const baseApproveRes = await api(`/deployments/${baseDepId}/approve`, {
        method: "POST",
        body: JSON.stringify({ values_hash: baseDepRes.body.values_hash }),
      });
      expect(baseApproveRes.status).toBe(200);

      // Wait for Composer -> Door -> chain-prices -> SwapRouter02 buy fill -> mission live
      const dumpDiagnostics = async (label: string) => {
        const ms = db.query("SELECT id, deployment_id, state FROM missions WHERE sector_id = ?").all(sectorId);
        const acts = db.query("SELECT id, mission_id, kind, state, reason FROM actions WHERE sector_id = ?").all(sectorId);
        const iss = db.query("SELECT id, kind, state, summary FROM issues WHERE sector_id = ?").all(sectorId);
        const ks = (await api(`/sectors/${sectorId}/kills`)).body;
        const jr = db.query("SELECT seq, type, content FROM journal WHERE sector_id = ? ORDER BY seq DESC LIMIT 10").all(sectorId);
        return `${label} | missions=${JSON.stringify(ms)} actions=${JSON.stringify(acts)} issues=${JSON.stringify(iss)} kills=${JSON.stringify(ks)} journal=${JSON.stringify(jr)}`;
      };

      const baseMission = await waitFor(async () => {
        const ms = await api(`/sectors/${sectorId}/missions`);
        if (ms.status !== 200) return null;
        const live = (ms.body as Array<any>).find((m) => m.strategy_name === "uniswap-base-buy" && m.state === "live");
        if (live) return live;
        const failedAct = db
          .query("SELECT id, state, reason FROM actions WHERE sector_id = ? AND state IN ('failed', 'unknown')")
          .get(sectorId);
        if (failedAct) throw new Error(await dumpDiagnostics(`Base buy action failed/unknown: ${JSON.stringify(failedAct)}`));
        return null;
      }, "Base Door buy fill and mission live", 60_000).catch(async (err) => {
        throw new Error(`${err instanceof Error ? err.message : String(err)} :: ${await dumpDiagnostics("timeout")}`);
      });

      const baseMissionDetail = (await api(`/missions/${baseMission.id}`)).body;
      expect(baseMissionDetail.state).toBe("live");
      const baseBuyAction = (baseMissionDetail.actions as Array<any>).find((a) => a.kind === "trade" && a.state === "done");
      expect(baseBuyAction).toBeDefined();

      // Prove the Door (via chain-prices) computed and persisted real swap limits (not written by the test!)
      const baseBuyLimits = readActionLimits(db, baseBuyAction.id);
      expect(baseBuyLimits).not.toBeNull();
      expect(baseBuyLimits!.chain).toBe(BASE.caip2);
      expect(baseBuyLimits!.max_in).toBe("10000000");
      expect(BigInt(baseBuyLimits!.min_out)).toBeGreaterThan(0n);

      // Prove Door recorded the fill, fee, and moved legs in the mission journal
      const baseJournalAfterBuy = (await api(`/missions/${baseMission.id}/journal`)).body as Array<any>;
      const baseBuyFill = baseJournalAfterBuy.find((e) => e.type === "fill");
      expect(baseBuyFill).toBeDefined();
      expect(baseBuyFill.content.qty.asset).toBe(BASE.wethAsset);
      const baseWethFilled = BigInt(baseBuyFill.content.qty.amount);
      expect(baseWethFilled).toBeGreaterThan(0n);
      expect(baseBuyFill.content.fee?.asset).toBe(BASE.nativeAsset);
      expect(BigInt(baseBuyFill.content.fee?.amount ?? "0")).toBeGreaterThan(0n);
      expect(baseBuyFill.content.moved.some((m: any) => m.asset === BASE.nativeAsset && BigInt(m.amount) < 0n)).toBe(true);

      // On-chain Base WETH matches recorded fill, and residual USDC allowance is 0 (Decision 74)
      expect(await erc20BalanceOf(baseFork.rpcUrl, BASE.weth, orbAddress)).toBe(baseWethFilled);
      expect(await erc20Allowance(baseFork.rpcUrl, BASE.usdc, orbAddress, BASE.swapRouter02)).toBe(0n);

      // Wait for fresh clock.5s statement AFTER the buy and prove ZERO reconciliation kills (gas + fill reconcile to 1 wei!)
      const buyEthOnChain = await ethBalanceOf(baseFork.rpcUrl, orbAddress);
      await waitForFreshStatement("post-buy clock.5s statement reconciliation");
      const postBuyRows = (await api(`/orbs/${orbId}/balances`)).body as Array<any>;
      const postBuyEthRow = postBuyRows.find((r) => r.asset === BASE.nativeAsset);
      expect(postBuyEthRow).toBeDefined();
      expect(BigInt(balanceAmountOf(postBuyEthRow)!)).toBe(buyEthOnChain);
      expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);

      // 10) REAL Kill-Close (`POST /sectors/:id/kill`, level: "flatten") selling Base WETH back to USDC through the Door
      const baseUsdcBeforeKill = await erc20BalanceOf(baseFork.rpcUrl, BASE.usdc, orbAddress);
      const killRes = await api(`/sectors/${sectorId}/kill`, {
        method: "POST",
        body: JSON.stringify({
          scope: { kind: "mission", id: baseMission.id },
          level: "flatten",
          why: "Step 12.8 E2E kill-close proof",
        }),
      });
      expect(killRes.status).toBe(201);
      const killId = killRes.body.id as string;

      const closedBaseMission = await waitFor(async () => {
        const m = await api(`/missions/${baseMission.id}`);
        return m.status === 200 && m.body.state === "closed" ? m.body : null;
      }, "Base mission closed by kill-flatten", 60_000);
      expect(closedBaseMission.state).toBe("closed");

      // Prove closing fill + fee were recorded, Base WETH returned to 0, USDC returned, and WETH allowance is 0
      const baseJournalAfterKill = (await api(`/missions/${baseMission.id}/journal`)).body as Array<any>;
      const baseFills = baseJournalAfterKill.filter((e) => e.type === "fill");
      expect(baseFills.length).toBe(2);
      expect(baseFills[1].content.fee?.asset).toBe(BASE.nativeAsset);
      expect(BigInt(baseFills[1].content.fee?.amount ?? "0")).toBeGreaterThan(0n);
      expect(await erc20BalanceOf(baseFork.rpcUrl, BASE.weth, orbAddress)).toBe(0n);
      expect(await erc20BalanceOf(baseFork.rpcUrl, BASE.usdc, orbAddress)).toBeGreaterThan(baseUsdcBeforeKill);
      expect(await erc20Allowance(baseFork.rpcUrl, BASE.weth, orbAddress, BASE.swapRouter02)).toBe(0n);

      // Lift our user-pressed kill via real REST route, undeploy Base strategy, and verify zero reconciliation kills after post-kill statement
      const liftRes = await api(`/sectors/${sectorId}/lift`, {
        method: "POST",
        body: JSON.stringify({ id: killId }),
      });
      expect(liftRes.status).toBe(200);
      expect(liftRes.body).toEqual([]);

      const undepBaseRes = await api(`/deployments/${baseDepId}/undeploy`, {
        method: "POST",
        body: JSON.stringify({ close: false }),
      });
      expect(undepBaseRes.status).toBe(200);

      await waitForFreshStatement("post-kill-close clock.5s statement reconciliation");
      expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);

      // 11) Enable Arbitrum (eip155:42161) on the SAME orb via MetaMask-style thread EIP-3085 proposal (Decision 78)
      const beforeNetAssets = await api(`/threads/uniswap/assets?orb_id=${orbId}&assets=${encodeURIComponent(exactFour)}`);
      expect(beforeNetAssets.status).toBe(200);
      expect(beforeNetAssets.body.unapproved_networks?.some((n: any) => n.network === ARB.caip2)).toBe(true);

      const reqArbRes = await api(`/orbs/${orbId}/networks/request`, {
        method: "POST",
        body: JSON.stringify({ network: ARB.caip2 }),
      });
      expect(reqArbRes.status).toBe(202);
      expect(reqArbRes.body.status).toBe("proposed");
      expect(typeof reqArbRes.body.issue_id).toBe("number");
      expect(reqArbRes.body.proposal?.network).toBe(ARB.caip2);
      expect(reqArbRes.body.host_chain?.configured).toBe(true);
      expect(reqArbRes.body.host_chain?.nodes).toEqual([arbFork.rpcUrl]);

      const addNetRes = await api(`/sectors/${sectorId}/treasury/addresses/${orbAddrEntry.id}/networks`, {
        method: "POST",
        body: JSON.stringify({
          network: ARB.caip2,
          gasReserve: "10000000000000000",
          issueId: reqArbRes.body.issue_id,
        }),
      });
      expect(addNetRes.status).toBe(201);
      expect(addNetRes.body.network.addedBy).toBe("thread");

      // Approving MUST preserve the host's configured Arbitrum fork RPC & guard contract (never clobbered by proposal's public RPC)
      const arbChainAfter = db
        .query<{ nodes: string; check_contract: string | null }, [string]>("SELECT nodes, check_contract FROM chains WHERE caip2 = ?")
        .get(ARB.caip2);
      expect(JSON.parse(arbChainAfter?.nodes ?? "[]")).toEqual([arbFork.rpcUrl]);
      expect(arbChainAfter?.check_contract).toBeTruthy();

      // Re-requesting an already-approved network returns 200 { status: "approved" }
      const reqArbAgain = await api(`/orbs/${orbId}/networks/request`, {
        method: "POST",
        body: JSON.stringify({ network: ARB.caip2 }),
      });
      expect(reqArbAgain.status).toBe(200);
      expect(reqArbAgain.body.status).toBe("approved");

      // Multi-network assets filtering AFTER enabling Arbitrum: Base AND Arbitrum
      const bothAssetsRes = await api(`/threads/uniswap/assets?orb_id=${orbId}&assets=${encodeURIComponent(exactFour)}`);
      expect(bothAssetsRes.status).toBe(200);
      const bothAssetIds = bothAssetsRes.body.items.map((i: any) => i.asset);
      expect(bothAssetIds).toContain(BASE.wethAsset);
      expect(bothAssetIds).toContain(ARB.wethAsset);
      expect(bothAssetIds).toContain(ARB.usdcAsset);

      // Fund the SAME orb address on Arbitrum fork (1 ETH + 50 USDC), wait for statement, accept external deposit via REST
      await fundOrbOnFork(arbFork.rpcUrl, orbAddress, ARB.usdc, 50_000_000n);
      await waitFor(async () => {
        const b = await api(`/orbs/${orbId}/balances`);
        if (b.status !== 200 || !Array.isArray(b.body)) return null;
        return b.body.some((r: any) => r.asset === ARB.usdcAsset && balanceAmountOf(r) === "50000000") ? b.body : null;
      }, "Arbitrum balances reported via clock.5s statement", 25_000);

      const killsAfterArbFund = await api(`/sectors/${sectorId}/kills`);
      expect(killsAfterArbFund.body.some((k: any) => k.reason === "no_statement")).toBe(false);
      if (killsAfterArbFund.body.some((k: any) => k.reason === "unexplained_money")) {
        const accArb = await api(`/orbs/${orbId}/accept_balances`, { method: "POST", body: "{}" });
        expect(accArb.status).toBe(200);
      }
      expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);

      // 12) Arbitrum Buy + Close on the SAME orb through REAL Composer + REAL Door + chain-prices + SwapRouter02
      const arbTplRes = await api("/templates", {
        method: "POST",
        body: JSON.stringify({
          command_id: "cmd-tpl-arb-buy",
          name: "Uniswap Arbitrum Buy",
          file: buildSpotBuyStrategy("uniswap-arb-buy", [ARB.wethAsset, ARB.usdcAsset], 10),
        }),
      });
      expect(arbTplRes.status).toBe(201);

      const arbDepRes = await api("/deployments", {
        method: "POST",
        body: JSON.stringify({
          command_id: "cmd-dep-arb-buy",
          version_id: arbTplRes.body.version_id,
          sector_id: sectorId,
          orb_id: orbId,
          lanes: { main: orbId },
          explore: "once",
        }),
      });
      if (arbDepRes.status !== 201) {
        throw new Error(`POST /deployments (Arb) failed (${arbDepRes.status}): ${JSON.stringify(arbDepRes.body)}`);
      }
      expect(arbDepRes.status).toBe(201);
      const arbDepId = arbDepRes.body.id as number;

      const arbApproveRes = await api(`/deployments/${arbDepId}/approve`, {
        method: "POST",
        body: JSON.stringify({ values_hash: arbDepRes.body.values_hash }),
      });
      expect(arbApproveRes.status).toBe(200);

      const arbMission = await waitFor(async () => {
        const ms = await api(`/sectors/${sectorId}/missions`);
        if (ms.status !== 200) return null;
        return (ms.body as Array<any>).find((m) => m.strategy_name === "uniswap-arb-buy" && m.state === "live") ?? null;
      }, "Arbitrum Door buy fill and mission live", 60_000).catch(async (err) => {
        throw new Error(`${err instanceof Error ? err.message : String(err)} :: ${await dumpDiagnostics("arb timeout")}`);
      });

      const arbMissionDetail = (await api(`/missions/${arbMission.id}`)).body;
      const arbBuyAction = (arbMissionDetail.actions as Array<any>).find((a) => a.kind === "trade" && a.state === "done");
      expect(arbBuyAction).toBeDefined();
      const arbBuyLimits = readActionLimits(db, arbBuyAction.id);
      expect(arbBuyLimits).not.toBeNull();
      expect(arbBuyLimits!.chain).toBe(ARB.caip2);
      expect(arbBuyLimits!.max_in).toBe("10000000");
      expect(BigInt(arbBuyLimits!.min_out)).toBeGreaterThan(0n);

      const arbJournalBuy = (await api(`/missions/${arbMission.id}/journal`)).body as Array<any>;
      const arbFill = arbJournalBuy.find((e) => e.type === "fill");
      expect(arbFill).toBeDefined();
      expect(arbFill.content.qty.asset).toBe(ARB.wethAsset);
      expect(arbFill.content.fee?.asset).toBe(ARB.nativeAsset);
      expect(BigInt(arbFill.content.fee?.amount ?? "0")).toBeGreaterThan(0n);

      const arbWethAfterBuy = await erc20BalanceOf(arbFork.rpcUrl, ARB.weth, orbAddress);
      expect(arbWethAfterBuy).toBe(BigInt(arbFill.content.qty.amount));
      expect(arbWethAfterBuy).toBeGreaterThan(0n);
      expect(await erc20Allowance(arbFork.rpcUrl, ARB.usdc, orbAddress, ARB.swapRouter02)).toBe(0n);

      // Close Arbitrum mission cleanly via POST /missions/:id/close
      const arbUsdcBeforeClose = await erc20BalanceOf(arbFork.rpcUrl, ARB.usdc, orbAddress);
      const closeArbRes = await api(`/missions/${arbMission.id}/close`, {
        method: "POST",
        body: JSON.stringify({ part: 1 }),
      });
      expect(closeArbRes.status).toBe(200);

      await waitFor(async () => {
        const m = await api(`/missions/${arbMission.id}`);
        return m.status === 200 && m.body.state === "closed" ? m.body : null;
      }, "Arbitrum mission closed", 60_000);

      expect(await erc20BalanceOf(arbFork.rpcUrl, ARB.weth, orbAddress)).toBe(0n);
      expect(await erc20BalanceOf(arbFork.rpcUrl, ARB.usdc, orbAddress)).toBeGreaterThan(arbUsdcBeforeClose);
      expect(await erc20Allowance(arbFork.rpcUrl, ARB.weth, orbAddress, ARB.swapRouter02)).toBe(0n);

      // Final post-close statement reconciliation check across BOTH chains: zero kills!
      await waitForFreshStatement("final clock.5s statement reconciliation across Base + Arbitrum");
      expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
    },
    180_000,
  );
});
