/**
 * Real Unmocked End-to-End EIP-7702 + AgentixCheck + Treasury + Restart Recovery Test on Anvil Prague.
 *
 * ZERO mocked simulator, ZERO mocked wallet engine:
 * 1. Deploys real `AgentixCheck` (EIP-1153), `Minimal7821Delegate` (ERC-7821), 6-dec `TestStandardERC20` (USDT),
 *    18-dec `TestStandardERC20` (WHSK), and `TestDexRouter` on `anvil --hardfork prague`.
 * 2. Creates a real `local` Treasury wallet + Orb sub-wallet; funds the orb with `"50.5"` 6-dec USDT
 *    passing NO `decimals` and NO `tokenAddress` (proves auto-extraction + on-chain `decimals()` = 6 + human scaling).
 * 3. Proves real single-tx `eth_simulateV1` with EIP-7702 `stateOverrides`: bad slippage swap reverts inside
 *    `AgentixCheck.assertMinDelta` and is REFUSED before signing.
 * 4. Proves real EIP-7702 self-delegation (`auth.nonce = tx.nonce + 1`), atomic `[snapshot, approve, swap,
 *    approve(0), assertAllowanceZero, assertMinDelta]`, real `eth_sendRawTransaction`, real on-chain balance
 *    changes, zero lingering allowance, real `wallet_getCallsStatus` receipt/logs/fees, and `wallet.signed` journal.
 * 5. Proves risk-reducing close (`actions.kind = 'trade'`, `!isEntry`) SUCCEEDS under `reduce` kill switch
 *    (as an already-delegated EIP-1559 self-call) while a new entry buy is REFUSED.
 * 6. Proves crash/restart recovery before settlement (`evm_setAutomine(false)` -> submit -> fresh hostSign ->
 *    `evm_mine` -> `recoverPendingSends()`): no duplicate tx, nonce +1, `wallet.signed` journaled ONCE.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  AGENTIX_CHECK_BYTECODE,
  checksumAddress,
  eip7702DelegationCode,
  encodeErc20Approve,
  type Hex,
  type WalletSignedJournalEntry,
} from "@agentix/wallet";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { createInvocationRegistry } from "../../src/sandbox/wallet-provider";
import { createSector } from "../../src/tradespace/sectors";
import { createTreasuryService } from "../../src/wallet/treasury-service";
import { createHostSignHandler } from "../../src/wallet/sign-handler";
import { persistActionLimits } from "../../src/trading/chain-limits";
import { raiseKill } from "../../src/trading/kills";
import { accounts, balanceOf } from "../../src/trading/books";

const ANVIL_PORT = 18559;
const ANVIL_RPC = `http://127.0.0.1:${ANVIL_PORT}`;
const ANVIL_CHAIN = "eip155:31337" as const;
const DEPLOYER: Hex = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

const pad32 = (hexNoPrefix: string) => hexNoPrefix.toLowerCase().padStart(64, "0");
const padAddr = (addr: string) => pad32(addr.replace(/^0x/i, ""));
const padUint = (n: bigint) => pad32(n.toString(16));

const encodeMint = (to: Hex, amount: bigint): Hex =>
  `0x40c10f19${padAddr(to)}${padUint(amount)}`;
const encodeBalanceOf = (owner: Hex): Hex =>
  `0x70a08231${padAddr(owner)}`;
const encodeAllowance = (owner: Hex, spender: Hex): Hex =>
  `0xdd62ed3e${padAddr(owner)}${padAddr(spender)}`;
const encodeSwap = (tokenIn: Hex, amountIn: bigint, tokenOut: Hex, amountOut: bigint): Hex =>
  `0x8a0ccd56${padAddr(tokenIn)}${padUint(amountIn)}${padAddr(tokenOut)}${padUint(amountOut)}`;

async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(ANVIL_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: T; error?: { message?: string } };
  if (json.error) throw new Error(`Anvil ${method}: ${json.error.message}`);
  return json.result as T;
}

// Anvil mines each transaction as it arrives, a moment after the send returns: ask again until the receipt is
// there. Each ask is a round trip to Anvil, which is the wait (no timer).
async function waitForReceipt(txHash: Hex): Promise<{ contractAddress?: Hex; status: string }> {
  for (let i = 0; i < 500; i++) {
    const rec = await rpc<{ contractAddress?: Hex; status: string } | null>("eth_getTransactionReceipt", [txHash]);
    if (rec) return rec;
  }
  throw new Error(`anvil mined no receipt for ${txHash}`);
}

async function deployContract(bytecode: Hex, constructorArgsHex = ""): Promise<Hex> {
  const data = `${bytecode}${constructorArgsHex}` as Hex;
  const txHash = await rpc<Hex>("eth_sendTransaction", [
    { from: DEPLOYER, data, gas: "0x4c4b40" },
  ]);
  const rec = await waitForReceipt(txHash);
  if (rec.status !== "0x1" || !rec.contractAddress) {
    throw new Error(`deployment failed for ${txHash}`);
  }
  return rec.contractAddress;
}

async function callUint(to: Hex, data: Hex): Promise<bigint> {
  const res = await rpc<Hex>("eth_call", [{ to, data }, "latest"]);
  return res && res !== "0x" ? BigInt(res) : 0n;
}

async function loadForgeBytecode(contractName: string): Promise<Hex> {
  const path = join(
    import.meta.dir,
    `../../../packages/wallet/out/TestHelpers.sol/${contractName}.json`,
  );
  const artifact = await Bun.file(path).json();
  return artifact.bytecode.object as Hex;
}

// Anvil from PATH (foundryup installs it); without it the suite says so and is skipped.
const ANVIL = Bun.which("anvil");
let anvilProc: ReturnType<typeof Bun.spawn> | null = null;
let tmpDir = "";
let db: Database;

beforeAll(async () => {
  if (!ANVIL) return;
  const proc = Bun.spawn(
    [ANVIL, "--port", String(ANVIL_PORT), "--chain-id", "31337", "--hardfork", "prague"],
    { stdout: "pipe", stderr: "ignore" },
  );
  anvilProc = proc;
  // Ready when it says it is listening: read its output for that line, no polling.
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let said = "";
  while (!said.includes("Listening on")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`anvil exited before listening: ${said.slice(-200)}`);
    said += decoder.decode(value);
  }
  // Keep draining its log so a full pipe never stalls it.
  void (async () => { while (!(await reader.read()).done); })();
  tmpDir = mkdtempSync(join(tmpdir(), "agx-e2e-anvil-"));
  db = openDatabase(join(tmpDir, "host.sqlite"));
  migrate(db, MIGRATIONS);
});

afterAll(() => {
  db?.close();
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  anvilProc?.kill();
});

describe.skipIf(!ANVIL)("Real Unmocked EIP-7702 + AgentixCheck + 6-dec Token + Recovery E2E on Anvil Prague", () => {
  test("full funded lifecycle: 6-dec ERC-20 funding -> bad-slippage refusal -> EIP-7702 guarded swap -> reduce-mode close -> restart recovery", async () => {
    // 1. Deploy real contracts on Anvil Prague
    const checkContract = await deployContract(AGENTIX_CHECK_BYTECODE);
    const delegateContract = await deployContract(await loadForgeBytecode("Minimal7821Delegate"));
    const erc20Bytecode = await loadForgeBytecode("TestStandardERC20");
    const usdt = await deployContract(erc20Bytecode, padUint(6n)); // 6 decimals!
    const whsk = await deployContract(erc20Bytecode, padUint(18n)); // 18 decimals!
    const router = await deployContract(await loadForgeBytecode("TestDexRouter"));

    // Seed liquidity into the router: 1000 WHSK + 1000 USDT
    await waitForReceipt(
      await rpc<Hex>("eth_sendTransaction", [
        { from: DEPLOYER, to: whsk, data: encodeMint(router, 1000n * 10n ** 18n) },
      ]),
    );
    await waitForReceipt(
      await rpc<Hex>("eth_sendTransaction", [
        { from: DEPLOYER, to: usdt, data: encodeMint(router, 1000n * 10n ** 6n) },
      ]),
    );

    // 2. Create real TreasuryService + local engine + chain config with check & delegate contracts
    const masterKey = randomBytes(32);
    const systemSecrets = createSystemSecrets({
      db: () => db,
      masterKey: async () => masterKey,
    });
    const treasury = createTreasuryService({
      db: () => db,
      systemSecrets,
    });
    treasury.updateChain(ANVIL_CHAIN, {
      nodes: [ANVIL_RPC],
      native: "HSK",
      name: "Anvil Prague",
    });
    db.query("UPDATE chains SET check_contract = ?, delegate_contract = ? WHERE caip2 = ?").run(
      checkContract,
      delegateContract,
      ANVIL_CHAIN,
    );

    const wallet = await treasury.createWallet({
      name: "E2E Treasury",
      engine: "local",
      config: {},
    });
    const treasuryAddr = wallet.addresses[0]!.address as Hex;
    expect(wallet.addresses[0]!.id).toMatch(/^wa_/);

    // Create live sector, orb, and trusted thread release declaring eip155:31337 + contracts
    const now = Date.now();
    const { sector } = createSector(db, {
      command_id: "cmd-sec-e2e",
      name: "live-e2e",
      mode: "live",
    });
    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-orb-e2e', 'hash-orb-e2e', 'e2e-orb', 'hsk-e2e', 'connected', ?)`,
    ).run(sector.id, now);
    const orbId = Number((db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get())!.id);

    const releaseHash = "rel-e2e-prague";
    const manifest = {
      name: "hsk-e2e",
      version: "1.0.0",
      network: { id: "hsk-e2e", custody: "wallet" },
      capabilities: {
        trade: { spot: { order_types: ["market"] } },
        sign: {
          chains: [ANVIL_CHAIN],
          standards: ["eip7702", "eip1559"],
          contracts: [
            `${ANVIL_CHAIN}:${usdt}`,
            `${ANVIL_CHAIN}:${whsk}`,
            `${ANVIL_CHAIN}:${router}`,
          ],
        },
      },
    };
    db.query(
      `INSERT INTO thread_registry (hash, name, version, manifest, state, trusted_by, found_at)
       VALUES (?, 'hsk-e2e', '1.0.0', ?, 'installed', 'bundled', ?)`,
    ).run(releaseHash, JSON.stringify(manifest), now);
    db.query(
      `INSERT INTO threads (orb_id, release_hash, name, role, state, created_at)
       VALUES (?, ?, 'hsk-e2e', 'network', 'attached', ?)`,
    ).run(orbId, releaseHash, now);
    const threadId = Number((db.query<{ id: number }, []>("SELECT last_insert_rowid() AS id").get())!.id);

    const orbWallet = await treasury.provisionOrbWallet({
      treasuryAccountId: wallet.id,
      orbId: null,
      family: "eip155",
      provisioningId: "prov-e2e-1",
      label: "e2e-orb",
    });
    treasury.bindProvisionedAccount("prov-e2e-1", orbId);
    const orbAddr = orbWallet.address as Hex;

    // Fund treasury & orb with native gas ETH, and mint 1000 USDT (6 decimals) to treasury
    await rpc("anvil_setBalance", [treasuryAddr, "0x8ac7230489e80000"]); // 10 ETH
    await rpc("anvil_setBalance", [orbAddr, "0x8ac7230489e80000"]); // 10 ETH
    await waitForReceipt(
      await rpc<Hex>("eth_sendTransaction", [
        { from: DEPLOYER, to: usdt, data: encodeMint(treasuryAddr, 1000n * 10n ** 6n) },
      ]),
    );

    // 3. Fund orb with "50.5" USDT using ONLY asset = usdt address (no decimals, no tokenAddress!)
    const funded = await treasury.fundOrb({
      treasuryAccountId: wallet.id,
      orbId,
      asset: usdt,
      amount: "50.5",
      amountUnits: "human",
      chain: ANVIL_CHAIN,
    });
    expect(funded.decimals).toBe(6);
    expect(funded.amount).toBe("50500000");
    expect(await callUint(usdt, encodeBalanceOf(orbAddr))).toBe(50_500_000n);
    // Booked under the name the chain thread uses (transfers.ts resolveChainAsset).
    const usdtId = `erc20:${ANVIL_CHAIN}:${checksumAddress(usdt)}`;
    expect(balanceOf(db, accounts.asset(usdtId), usdtId, orbId)).toBe(50_500_000n);

    // 4. Create REAL HostSignHandler with ZERO mocked simulator and ZERO mocked engine
    const invocations = createInvocationRegistry();
    const journaled: WalletSignedJournalEntry[] = [];
    const hostSign = createHostSignHandler({
      db: () => db,
      getEngineForTreasury: treasury.getEngineForTreasury,
      invocations,
      onJournal: (entry) => journaled.push(entry),
    });
    const provider = hostSign.buildWalletProvider();
    const scope = { orb_id: orbId, release_hash: releaseHash, thread: "hsk-e2e" };

    // Verify eth_chainId resolves orb's thread manifest chain (31337 = 0x7a69), NOT testnet 133!
    const chainIdRes = await provider.handle(scope, { method: "eth_chainId" }, null);
    expect("result" in chainIdRes && chainIdRes.result).toBe("0x7a69");

    // Seed entry action: buy WHSK spending up to 50 USDT, expecting >= 24.75 WHSK
    const buyActionId = "act-e2e-buy-1";
    const buyTrade = {
      spot: {
        assets: [`erc20:${ANVIL_CHAIN}:${checksumAddress(whsk)}`, `erc20:${ANVIL_CHAIN}:${checksumAddress(usdt)}`],
        side: "buy",
        type: "market",
        quote_qty: { amount: "50000000", asset: `erc20:${ANVIL_CHAIN}:${checksumAddress(usdt)}`, decimals: 6 },
      },
    };
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade, trade_id, state, started_by, created_at)
       VALUES (?, ?, ?, ?, 'trade', ?, ?, 'sent', 'user', ?)`,
    ).run(buyActionId, sector.id, orbId, threadId, JSON.stringify(buyTrade), buyActionId, now);
    persistActionLimits(db, buyActionId, {
      chain: ANVIL_CHAIN,
      account: orbAddr,
      recipient: orbAddr,
      in_asset: usdt,
      max_in: "50000000",
      out_asset: whsk,
      min_out: (24_750_000_000_000_000_000n).toString(), // 24.75 WHSK
      expiry: Math.floor((Date.now() + 120_000) / 1000),
    });

    const inv1 = invocations.register(orbId, buyActionId, releaseHash);

    // 4a. Bad slippage swap (20 WHSK < 24.75 WHSK min_out): real eth_simulateV1 MUST revert at AgentixCheck.assertMinDelta!
    const badRes = await provider.handle(
      scope,
      {
        method: "wallet_sendCalls",
        params: [
          {
            version: "2.0.0",
            chainId: "0x7a69",
            from: orbAddr,
            calls: [
              { to: usdt, data: encodeErc20Approve(router, 50_000_000n), value: "0x0" },
              { to: router, data: encodeSwap(usdt, 50_000_000n, whsk, 20n * 10n ** 18n), value: "0x0" },
            ],
          },
        ],
      },
      inv1,
    );
    expect("error" in badRes).toBe(true);
    if ("error" in badRes) {
      expect(badRes.error.message.toLowerCase()).toContain("simulation");
    }
    expect(await callUint(usdt, encodeBalanceOf(orbAddr))).toBe(50_500_000n);
    expect(await callUint(whsk, encodeBalanceOf(orbAddr))).toBe(0n);

    // 4b. Good guarded swap (25 WHSK >= 24.75 WHSK min_out): real EIP-7702 type-4 self-delegation + atomic batch!
    const goodRes = await provider.handle(
      scope,
      {
        method: "wallet_sendCalls",
        params: [
          {
            version: "2.0.0",
            chainId: "0x7a69",
            from: orbAddr,
            calls: [
              { to: usdt, data: encodeErc20Approve(router, 50_000_000n), value: "0x0" },
              { to: router, data: encodeSwap(usdt, 50_000_000n, whsk, 25n * 10n ** 18n), value: "0x0" },
            ],
          },
        ],
      },
      inv1,
    );
    invocations.delete(orbId, inv1);
    expect("result" in goodRes).toBe(true);
    const batchId1 = ("result" in goodRes ? (goodRes.result as { id: string }).id : "") as Hex;
    expect(batchId1).toMatch(/^0x[0-9a-f]{64}$/i);

    // Verify EIP-7702 delegation is now live on-chain, balances moved atomically, and allowance reset to 0!
    const orbCode = await rpc<string>("eth_getCode", [orbAddr, "latest"]);
    expect(orbCode.toLowerCase()).toBe(eip7702DelegationCode(delegateContract));
    expect(await callUint(usdt, encodeBalanceOf(orbAddr))).toBe(500_000n); // 50.5 - 50 = 0.5 USDT
    expect(await callUint(whsk, encodeBalanceOf(orbAddr))).toBe(25n * 10n ** 18n);
    expect(await callUint(usdt, encodeAllowance(orbAddr, router))).toBe(0n);

    // Verify wallet_getCallsStatus returns real receipt with logs & gasUsed
    const status1 = await provider.handle(scope, { method: "wallet_getCallsStatus", params: [batchId1] }, null);
    expect("result" in status1).toBe(true);
    if ("result" in status1) {
      const s = status1.result as { status: number; receipts: Array<{ status: string; logs: unknown[]; gasUsed: string }> };
      expect(s.status).toBe(200);
      expect(s.receipts.length).toBe(1);
      expect(s.receipts[0]!.status).toBe("0x1");
      expect(s.receipts[0]!.logs.length).toBeGreaterThanOrEqual(2);
      expect(BigInt(s.receipts[0]!.gasUsed)).toBeGreaterThan(21_000n);
    }
    expect(journaled.length).toBe(1);
    expect(journaled[0]!.actionId).toBe(buyActionId);
    expect(journaled[0]!.status).toBe("confirmed");
    expect(journaled[0]!.feeWei).toBeGreaterThan(0n);

    // 5. Raise `reduce` kill switch: risk-increasing entry buy MUST be refused, while real `kind='trade'` sell close MUST succeed!
    raiseKill(
      db,
      sector.id,
      {
        reason: "pressed",
        scope: { kind: "sector", id: sector.id },
        level: "reduce",
        why: "e2e-reduce-test",
      },
      { kind: "user" },
    );

    const blockedBuyId = "act-e2e-buy-blocked";
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade, trade_id, state, started_by, created_at)
       VALUES (?, ?, ?, ?, 'trade', ?, ?, 'sent', 'user', ?)`,
    ).run(blockedBuyId, sector.id, orbId, threadId, JSON.stringify(buyTrade), blockedBuyId, now);
    persistActionLimits(db, blockedBuyId, {
      chain: ANVIL_CHAIN,
      account: orbAddr,
      recipient: orbAddr,
      in_asset: usdt,
      max_in: "500000",
      out_asset: whsk,
      min_out: "1",
      expiry: Math.floor((Date.now() + 120_000) / 1000),
    });
    const invBlocked = invocations.register(orbId, blockedBuyId, releaseHash);
    const blockedRes = await provider.handle(
      scope,
      {
        method: "wallet_sendCalls",
        params: [
          {
            version: "2.0.0",
            chainId: "0x7a69",
            calls: [
              { to: usdt, data: encodeErc20Approve(router, 500_000n), value: "0x0" },
              { to: router, data: encodeSwap(usdt, 500_000n, whsk, 10n ** 17n), value: "0x0" },
            ],
          },
        ],
      },
      invBlocked,
    );
    invocations.delete(orbId, invBlocked);
    expect("error" in blockedRes).toBe(true);
    if ("error" in blockedRes) {
      expect(blockedRes.error.message).toContain("reduce");
    }

    // Real Agentix close action: kind = 'trade', spot side = 'sell' (!isEntry -> riskReducing = true)
    const closeActionId = "act-e2e-close-1";
    const sellTrade = {
      spot: {
        assets: [`erc20:${ANVIL_CHAIN}:${checksumAddress(whsk)}`, `erc20:${ANVIL_CHAIN}:${checksumAddress(usdt)}`],
        side: "sell",
        type: "market",
        qty: { amount: (10n * 10n ** 18n).toString(), asset: `erc20:${ANVIL_CHAIN}:${checksumAddress(whsk)}`, decimals: 18 },
      },
    };
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade, trade_id, state, started_by, created_at)
       VALUES (?, ?, ?, ?, 'trade', ?, ?, 'sent', 'user', ?)`,
    ).run(closeActionId, sector.id, orbId, threadId, JSON.stringify(sellTrade), closeActionId, now);
    persistActionLimits(db, closeActionId, {
      chain: ANVIL_CHAIN,
      account: orbAddr,
      recipient: orbAddr,
      in_asset: whsk,
      max_in: (10n * 10n ** 18n).toString(),
      out_asset: usdt,
      min_out: "19800000", // >= 19.8 USDT for 10 WHSK
      expiry: Math.floor((Date.now() + 120_000) / 1000),
    });
    const invClose = invocations.register(orbId, closeActionId, releaseHash);
    const closeRes = await provider.handle(
      scope,
      {
        method: "wallet_sendCalls",
        params: [
          {
            version: "2.0.0",
            chainId: "0x7a69",
            calls: [
              { to: whsk, data: encodeErc20Approve(router, 10n * 10n ** 18n), value: "0x0" },
              { to: router, data: encodeSwap(whsk, 10n * 10n ** 18n, usdt, 20_000_000n), value: "0x0" },
            ],
          },
        ],
      },
      invClose,
    );
    invocations.delete(orbId, invClose);
    expect("result" in closeRes).toBe(true);
    expect(await callUint(whsk, encodeBalanceOf(orbAddr))).toBe(15n * 10n ** 18n);
    expect(await callUint(usdt, encodeBalanceOf(orbAddr))).toBe(20_500_000n);
    expect(await callUint(whsk, encodeAllowance(orbAddr, router))).toBe(0n);

    // 6. Crash/Restart recovery before settlement: disable automine, submit a close swap, simulate restart!
    const nonceBeforePending = Number.parseInt(
      await rpc<string>("eth_getTransactionCount", [orbAddr, "latest"]),
      16,
    );
    await rpc("evm_setAutomine", [false]);
    try {
      const pendingCloseId = "act-e2e-close-restart";
      const sellTrade2 = {
        spot: {
          assets: [`erc20:${ANVIL_CHAIN}:${checksumAddress(whsk)}`, `erc20:${ANVIL_CHAIN}:${checksumAddress(usdt)}`],
          side: "sell",
          type: "market",
          qty: { amount: (15n * 10n ** 18n).toString(), asset: `erc20:${ANVIL_CHAIN}:${checksumAddress(whsk)}`, decimals: 18 },
        },
      };
      db.query(
        `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade, trade_id, state, started_by, created_at)
         VALUES (?, ?, ?, ?, 'trade', ?, ?, 'sent', 'user', ?)`,
      ).run(pendingCloseId, sector.id, orbId, threadId, JSON.stringify(sellTrade2), pendingCloseId, now);
      persistActionLimits(db, pendingCloseId, {
        chain: ANVIL_CHAIN,
        account: orbAddr,
        recipient: orbAddr,
        in_asset: whsk,
        max_in: (15n * 10n ** 18n).toString(),
        out_asset: usdt,
        min_out: "29700000",
        expiry: Math.floor((Date.now() + 120_000) / 1000),
      });

      const invPending = invocations.register(orbId, pendingCloseId, releaseHash);
      const pendingRes = await provider.handle(
        scope,
        {
          method: "wallet_sendCalls",
          params: [
            {
              version: "2.0.0",
              chainId: "0x7a69",
              calls: [
                { to: whsk, data: encodeErc20Approve(router, 15n * 10n ** 18n), value: "0x0" },
                { to: router, data: encodeSwap(whsk, 15n * 10n ** 18n, usdt, 30_000_000n), value: "0x0" },
              ],
            },
          ],
        },
        invPending,
      );
      invocations.delete(orbId, invPending);
      expect("result" in pendingRes).toBe(true);

      // Before mining: intent is still 'submitted' and NOT yet journaled!
      const wsBefore = db
        .query<{ state: string }, [string]>("SELECT state FROM wallet_sends WHERE action_id = ?")
        .get(pendingCloseId);
      expect(wsBefore?.state).toBe("submitted");
      expect(journaled.filter((j) => j.actionId === pendingCloseId).length).toBe(0);

      // Mine the block, then boot a FRESH HostSignHandler (simulating process restart!) and run recoverPendingSends()
      await rpc("evm_mine", []);
      const recoveredJournal: WalletSignedJournalEntry[] = [];
      const freshSignHandler = createHostSignHandler({
        db: () => db,
        getEngineForTreasury: treasury.getEngineForTreasury,
        invocations: createInvocationRegistry(),
        onJournal: (entry) => recoveredJournal.push(entry),
      });
      const recoveredCount = await freshSignHandler.recoverPendingSends();
      expect(recoveredCount).toBe(1);

      // Calling recoverPendingSends() a second time must be a no-op (no double journaling, no duplicate tx!)
      const secondRecover = await freshSignHandler.recoverPendingSends();
      expect(secondRecover).toBe(0);

      const wsAfter = db
        .query<{ state: string; fee_wei: string | null }, [string]>(
          "SELECT state, fee_wei FROM wallet_sends WHERE action_id = ?",
        )
        .get(pendingCloseId);
      expect(wsAfter?.state).toBe("confirmed");
      expect(BigInt(wsAfter?.fee_wei ?? "0")).toBeGreaterThan(0n);

      expect(recoveredJournal.length).toBe(1);
      expect(recoveredJournal[0]!.actionId).toBe(pendingCloseId);
      expect(recoveredJournal[0]!.status).toBe("confirmed");
      expect(recoveredJournal[0]!.feeWei).toBeGreaterThan(0n);

      // Exact 1 nonce increment (proves zero duplicate tx) + exact final on-chain balances!
      const nonceAfter = Number.parseInt(
        await rpc<string>("eth_getTransactionCount", [orbAddr, "latest"]),
        16,
      );
      expect(nonceAfter).toBe(nonceBeforePending + 1);
      expect(await callUint(whsk, encodeBalanceOf(orbAddr))).toBe(0n);
      expect(await callUint(usdt, encodeBalanceOf(orbAddr))).toBe(50_500_000n);
    } finally {
      await rpc("evm_setAutomine", [true]);
    }
  });
});
