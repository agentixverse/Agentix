/**
 * Step 12.9 First Milestone — Full-Stack Phoenix Eternal Localnet E2E Integration Test.
 *
 * Proves every acceptance criterion from `context/build-plan.md` (Step 12.9 First Milestone):
 * 1. Real `solana-test-validator` with mainnet-dumped `phoenix_eternal.so` + `phoenix_ember_program.so`
 *    and replayed `default-localnet.json` (via `phoenix-localnet.ts` fixture).
 * 2. Real `createHost` + `workerd` running `threads/phoenix` (0 scan flags).
 * 3. Live sector + local Treasury Solana orb (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`),
 *    funded with 5 SOL + $5,000 `fakeUsdc` deposited into parent `Trader` (`subaccountIndex = 0`).
 * 4. Dynamic instrument discovery (`phoenix:SOL`, `spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:<quoteMint>`).
 * 5. Open 1.00 SOL isolated long via normal Agentix Door (`perp::isolated`, 5x):
 *    - Confirmed Solana signature in `wallet_sends` + verified on local validator.
 *    - On-chain decoded child `Trader` PDA (`subaccountIndex = 1`) has `baseLotPosition === 100n`.
 *    - Statement reconciliation with ZERO standing kills and ZERO suspense.
 * 6. `freeze` kill blocks any new signature (refused, `wallet_sends` count unchanged), then lifted.
 * 7. Close via normal Agentix Door (`POST /missions/:id/close`):
 *    - 2nd confirmed Solana signature in `wallet_sends` + verified on local validator.
 *    - On-chain child `Trader` PDA has `baseLotPosition === 0n` and collateral returned to parent.
 *    - Journal has both open & close `fill` rows with `fee`, `pnl`, `moved`.
 *    - Final statement reconciles `parent + child` collateral to 1 micro-USDC with ZERO kills & ZERO suspense.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  localProviderPlugin,
  solanaJsonRpc,
  type AccountRef,
  type Caip2,
  type SecretStore,
} from "@agentix/wallet";
import { createHost } from "../../src/composition/host";
import { openDatabase } from "../../src/infrastructure/database";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { suspenseOf } from "../../src/reflex/reconcile";
import { hasSolanaTestValidator, startPhoenixLocalnet } from "../fixtures/phoenix-localnet";

const SOLANA_MAINNET: Caip2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const REPO_ROOT = resolve(import.meta.dir, "../../..");
const THREADS_DIR = join(REPO_ROOT, "threads");
const PHOENIX_WORKER_PATH = join(THREADS_DIR, "phoenix", "logic", "worker.js");
const CAN_RUN_E2E = hasSolanaTestValidator() && existsSync(PHOENIX_WORKER_PATH);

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

async function pauseTick(seconds = "0.25") {
  await Bun.spawn(["sleep", seconds], { stdout: "ignore", stderr: "ignore" }).exited;
}

async function waitFor<T>(
  check: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 45_000,
): Promise<T> {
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
  throw new Error(
    `Timed out waiting for ${label}${lastError ? ` (last error: ${String(lastError)})` : ""}`,
  );
}

describe.skipIf(!CAN_RUN_E2E)(
  "12.9 First Milestone: Phoenix Eternal Localnet Full-Stack Door E2E",
  () => {
    test(
      "isolated 1.00 SOL long open -> reconcile -> freeze blocks sign -> close -> reconcile to 1 micro-USDC",
      async () => {
        // 1) Boot local Solana validator with Phoenix Eternal + Ember + default-localnet.json
        const localnet = await startPhoenixLocalnet();
        cleanups.push(() => localnet.stop());

        const prevSolanaRpcEnv = process.env.AGENTIX_SOLANA_RPC_URL;
        process.env.AGENTIX_SOLANA_RPC_URL = localnet.rpcUrl;
        cleanups.push(() => {
          if (prevSolanaRpcEnv === undefined) delete process.env.AGENTIX_SOLANA_RPC_URL;
          else process.env.AGENTIX_SOLANA_RPC_URL = prevSolanaRpcEnv;
        });

        const solAsset = "phoenix:SOL";
        const usdcAsset = `spl:${SOLANA_MAINNET}:${localnet.phoenixCollateralMint}`;

        // 2) Boot real Host + workerd against threads/ + temp dataDir
        const dataDir = mkdtempSync(join(tmpdir(), "agx-phoenix-e2e-"));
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

        const db = openDatabase(join(dataDir, "agentix.db"));
        cleanups.push(() => db.close());

        // Point Solana mainnet chain row at local validator RPC
        db.query(
          "INSERT OR REPLACE INTO chains (caip2, name, nodes, native, explorer, native_decimals) VALUES (?, 'Solana', ?, 'SOL', 'https://solscan.io', 9)",
        ).run(SOLANA_MAINNET, JSON.stringify([localnet.rpcUrl]));

        // 3) Verify phoenix thread release is installed with 0 scan flags
        const threadsRes = await api("/threads");
        expect(threadsRes.status).toBe(200);
        const phoenixRel = threadsRes.body.find(
          (r: any) => r.name === "phoenix" && r.state === "installed",
        );
        expect(phoenixRel).toBeDefined();
        expect(phoenixRel.scan?.flags ?? []).toEqual([]);

        // 4) Create live sector, local Treasury provider, install phoenix, create orb
        const secRes = await api("/sectors", {
          method: "POST",
          body: JSON.stringify({
            command_id: "cmd-sec-phx-001",
            name: "Phoenix Live",
            mode: "live",
          }),
        });
        expect(secRes.status).toBe(201);
        const sectorId = secRes.body.id as number;

        const polRes = await api(`/sectors/${sectorId}/policy`, {
          method: "PUT",
          body: JSON.stringify({ auto_approve_usd: "10000000000000" }), // $100,000 in 8-dec USD
        });
        expect(polRes.status).toBe(200);

        const provRes = await api(`/sectors/${sectorId}/treasury/providers`, {
          method: "POST",
          body: JSON.stringify({ name: "Local Keychain", provider: "local", config: {} }),
        });
        expect(provRes.status).toBe(201);
        const providerConnId = provRes.body.connection.id as string;

        const instRes = await api(`/sectors/${sectorId}/threads/phoenix/install`, {
          method: "POST",
          body: "{}",
        });
        expect(instRes.status).toBe(200);

        const orbRes = await api("/orbs", {
          method: "POST",
          body: JSON.stringify({
            command_id: "cmd-orb-phx-001",
            sector_id: sectorId,
            name: "Phoenix Orb",
            network: "phoenix",
            wallet: { provider_connection_id: providerConnId },
          }),
        });
        expect(orbRes.status).toBe(201);
        const orbId = orbRes.body.id as number;

        const orbsTreas = await api(`/sectors/${sectorId}/treasury/orbs`);
        expect(orbsTreas.status).toBe(200);
        const orbWallet = orbsTreas.body.orbs.find((o: any) => o.orbId === orbId);
        const orbAddrEntry = orbWallet.addresses.find((a: any) => a.chainType === "solana");
        expect(orbAddrEntry).toBeDefined();
        const orbAddress = orbAddrEntry.address as string;
        const orbAddrRow = db
          .query<{ provider_ref: string }, [number]>(
            "SELECT provider_ref FROM orb_addresses WHERE orb_id = ? AND chain_type = 'solana'",
          )
          .get(orbId);
        expect(orbAddrRow?.provider_ref).toBeDefined();
        const orbProviderRef = orbAddrRow!.provider_ref;

        // 5) Fund orb with 5 SOL + $25,000 fakeUsdc deposited into Phoenix parent Trader (subaccount=0)
        const depositRaw = 25_000_000_000n;
        await localnet.airdropSol(orbAddress, 5_000_000_000n);
        await localnet.mintFakeUsdc(orbAddress, depositRaw);

        // Sign parent RegisterTrader + EmberDeposit + DepositFunds using the orb's local Treasury key
        const sysSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
        const sysOwner = { scope: "sys:treasury", owner_id: providerConnId };
        const secretStore: SecretStore = {
          get: async (k) => (await sysSecrets.get(sysOwner, k)) ?? undefined,
          set: async (k, v) => {
            await sysSecrets.put(sysOwner, k, v);
          },
          delete: async (k) => {
            sysSecrets.delete(sysOwner, k);
          },
        };
        const localSession = localProviderPlugin.connect({ config: {}, secrets: secretStore });
        const { unsigned } = await localnet.buildParentDepositTxs({
          orbAddress,
          usdcAmount: depositRaw,
        });
        const signedDeposit = await localSession.sign!("solana", {
          ...unsigned,
          account: {
            family: "solana",
            accountType: "keypair",
            address: orbAddress as AccountRef["address"],
            providerRef: orbProviderRef,
          },
        });
        const depositWireB64 = Buffer.from(
          signedDeposit.signedBytes.replace(/^0x/i, ""),
          "hex",
        ).toString("base64");
        await localnet.submitSignedWireTx(depositWireB64, "orb:parentDeposit");

        const parentBefore = await localnet.readTraderState(orbAddress, 0);
        expect(parentBefore).not.toBeNull();
        expect(parentBefore!.quoteLotCollateral).toBe(depositRaw);
        expect(parentBefore!.positions).toEqual([]);

        // Wait for orb connected + opening statement arrival
        await waitFor(async () => {
          const o = await api(`/orbs/${orbId}`);
          return o.status === 200 && o.body.state === "connected" ? o.body : null;
        }, "phoenix orb connected");

        const statementCount = async () => {
          const b = await api("/bus");
          return Number(b.body?.room_counts?.["statement.phoenix"] ?? 0);
        };
        const waitForFreshStatement = async (label: string) => {
          const before = await statementCount();
          await waitFor(
            async () => ((await statementCount()) >= before + 2 ? true : null),
            label,
            25_000,
          );
        };

        await waitFor(async () => {
          const b = await api(`/orbs/${orbId}/balances`);
          if (b.status !== 200 || !Array.isArray(b.body)) return null;
          const usdc = b.body.find((r: any) => r.asset === usdcAsset);
          const amt = typeof usdc?.amount === "string" ? usdc.amount : usdc?.amount?.amount;
          return amt === depositRaw.toString() ? b.body : null;
        }, "opening Phoenix statement arrival");

        const killsAfterOpenBaseline = await api(`/sectors/${sectorId}/kills`);
        if (killsAfterOpenBaseline.body.some((k: any) => k.reason === "unexplained_money")) {
          const acc = await api(`/orbs/${orbId}/accept_balances`, { method: "POST", body: "{}" });
          expect(acc.status).toBe(200);
        }
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);

        // 6) Dynamic instrument discovery check
        const assetsRes = await api(`/threads/phoenix/assets?orb_id=${orbId}`);
        expect(assetsRes.status).toBe(200);
        const discoveredAssets = (assetsRes.body.items ?? []).map((i: any) => i.asset as string);
        expect(discoveredAssets).toContain(solAsset);
        expect(discoveredAssets.some((a: string) => a.startsWith(`spl:${SOLANA_MAINNET}:`))).toBe(true);

        // 7) Open 1.00 SOL isolated long via normal Agentix Composer -> Door -> Phoenix worker
        await localnet.refreshOraclePrices();
        const buildPerpLongStrategy = (
          name: string,
          opts: { qty?: number; leverage?: number; subaccount?: number } = {},
        ) => {
          const qty = opts.qty ?? 1;
          const leverage = opts.leverage ?? 5;
          const subaccountField = opts.subaccount !== undefined ? { subaccount: opts.subaccount } : {};
          return JSON.stringify({
            agentix: 2,
            name,
            directions: `Open ${qty} SOL isolated long on Phoenix at ${leverage}x and hold until closed.`,
            explore: { every: "1h" },
            uses: { main: { orb: "phoenix" } },
            inputs: {
              pair: {
                schema: { type: "assets", mode: "perp::isolated" },
                by: "fixed",
                default: [solAsset, usdcAsset],
              },
            },
            tree: {
              id: "root",
              kind: "line",
              title: name,
              children: [
                {
                  id: "entry_long",
                  kind: "call",
                  title: `Open ${qty} SOL isolated long`,
                  tags: ["entry"],
                  tool: "main.trade",
                  deadline: "1h",
                  input: {
                    "perp::isolated": {
                      assets: { cel: "pair" },
                      side: "long",
                      type: "market",
                      qty,
                      leverage,
                      ...subaccountField,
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
                  id: "exit_short",
                  kind: "call",
                  title: "Close isolated long",
                  tags: ["exit"],
                  tool: "main.trade",
                  deadline: "1h",
                  input: {
                    "perp::isolated": {
                      assets: { cel: "pair" },
                      side: "short",
                      type: "market",
                      qty: "held",
                      reduce_only: true,
                      ...subaccountField,
                    },
                  },
                  as: "exit",
                },
              ],
            },
          });
        };

        const tplRes = await api("/templates", {
          method: "POST",
          body: JSON.stringify({
            command_id: "cmd-tpl-phx-long-1",
            name: "Phoenix Isolated SOL Long",
            file: buildPerpLongStrategy("phoenix-isolated-sol-long"),
          }),
        });
        expect(tplRes.status).toBe(201);

        const depRes = await api("/deployments", {
          method: "POST",
          body: JSON.stringify({
            command_id: "cmd-dep-phx-long-1",
            version_id: tplRes.body.version_id,
            sector_id: sectorId,
            orb_id: orbId,
            lanes: { main: orbId },
            explore: "once",
          }),
        });
        if (depRes.status !== 201) {
          throw new Error(`POST /deployments failed (${depRes.status}): ${JSON.stringify(depRes.body)}`);
        }
        expect(depRes.status).toBe(201);
        const depId = depRes.body.id as number;

        const approveRes = await api(`/deployments/${depId}/approve`, {
          method: "POST",
          body: JSON.stringify({ values_hash: depRes.body.values_hash }),
        });
        expect(approveRes.status).toBe(200);

        const dumpDiag = async (label: string) => {
          const ms = db.query("SELECT id, deployment_id, state FROM missions WHERE sector_id = ?").all(sectorId);
          const acts = db.query("SELECT id, mission_id, kind, state, reason FROM actions WHERE sector_id = ?").all(sectorId);
          const ks = (await api(`/sectors/${sectorId}/kills`)).body;
          return `${label} | missions=${JSON.stringify(ms)} actions=${JSON.stringify(acts)} kills=${JSON.stringify(ks)}`;
        };

        const liveMission = await waitFor(async () => {
          const ms = await api(`/sectors/${sectorId}/missions`);
          if (ms.status !== 200) return null;
          const live = (ms.body as Array<any>).find(
            (m) => m.strategy_name === "phoenix-isolated-sol-long" && m.state === "live",
          );
          if (live) return live;
          const failedAct = db
            .query("SELECT id, state, reason FROM actions WHERE sector_id = ? AND state IN ('failed', 'unknown')")
            .get(sectorId);
          if (failedAct) {
            throw new Error(await dumpDiag(`Open action failed: ${JSON.stringify(failedAct)}`));
          }
          return null;
        }, "open 1.00 SOL isolated long live", 45_000).catch(async (err) => {
          throw new Error(`${err instanceof Error ? err.message : String(err)} :: ${await dumpDiag("timeout")}`);
        });
        expect(liveMission.state).toBe("live");
        const missionId = liveMission.id as number;

        // Verify wallet_sends has 1 confirmed Solana signature verified on local validator
        const sendsAfterOpen = db
          .query<{ handle_id: string; signed_bytes: string; state: string }, []>(
            "SELECT handle_id, signed_bytes, state FROM wallet_sends ORDER BY rowid ASC",
          )
          .all();
        expect(sendsAfterOpen.length).toBe(1);
        const openSig = sendsAfterOpen[0]!.handle_id;
        expect(openSig.length).toBeGreaterThan(30);
        expect(sendsAfterOpen[0]!.signed_bytes.length).toBeGreaterThan(10);
        const openSigStatus = (await solanaJsonRpc({ url: localnet.rpcUrl }, "getSignatureStatuses", [
          [openSig],
          { searchTransactionHistory: true },
        ])) as { value: Array<{ err: unknown; confirmationStatus?: string } | null> };
        expect(openSigStatus.value[0]?.err).toBeNull();
        expect(["confirmed", "finalized"]).toContain(openSigStatus.value[0]?.confirmationStatus ?? "");

        // Verify on-chain child Trader PDA (subaccountIndex = 1) has 1.00 SOL long (100 base lots)
        const childAfterOpen = await localnet.readTraderState(orbAddress, 1);
        expect(childAfterOpen).not.toBeNull();
        expect(childAfterOpen!.quoteLotCollateral).toBeGreaterThan(0n);
        const solPosAfterOpen = childAfterOpen!.positions.find(
          (p) => p.assetId === localnet.solAssetId,
        );
        expect(solPosAfterOpen?.baseLotPosition).toBe(100n);

        // Post-open statement reconciliation: zero kills & zero suspense
        await waitForFreshStatement("post-open Phoenix statement reconciliation");
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
        expect(suspenseOf(db, orbId)).toEqual([]);

        // 8) Prove `freeze` blocks a new signature
        const freezeRes = await api(`/sectors/${sectorId}/kill`, {
          method: "POST",
          body: JSON.stringify({
            scope: { kind: "orb", id: orbId },
            level: "freeze",
            why: "Step 12.9 freeze proof",
          }),
        });
        expect(freezeRes.status).toBe(201);
        const freezeKillId = freezeRes.body.id as string;

        const blockedCloseRes = await api(`/missions/${missionId}/close`, {
          method: "POST",
          body: JSON.stringify({ part: 1 }),
        });
        expect(blockedCloseRes.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(blockedCloseRes.body)).toMatch(/freeze|frozen|kill/i);
        const sendsUnderFreeze = db
          .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM wallet_sends")
          .get()!.c;
        expect(sendsUnderFreeze).toBe(1);

        const liftRes = await api(`/sectors/${sectorId}/lift`, {
          method: "POST",
          body: JSON.stringify({ id: freezeKillId }),
        });
        expect(liftRes.status).toBe(200);

        // 9) Close the isolated position via normal Agentix Door
        await localnet.refreshOraclePrices();
        const closeRes = await api(`/missions/${missionId}/close`, {
          method: "POST",
          body: JSON.stringify({ part: 1 }),
        });
        if (closeRes.status !== 200) {
          throw new Error(`POST /missions/${missionId}/close failed (${closeRes.status}): ${JSON.stringify(closeRes.body)}`);
        }
        expect(closeRes.status).toBe(200);

        const closedMission = await waitFor(async () => {
          const m = await api(`/missions/${missionId}`);
          return m.status === 200 && m.body.state === "closed" ? m.body : null;
        }, "close 1.00 SOL isolated long", 45_000);
        expect(closedMission.state).toBe("closed");

        // Verify 2nd confirmed Solana signature in wallet_sends + on local validator
        const sendsAfterClose = db
          .query<{ handle_id: string; signed_bytes: string; state: string }, []>(
            "SELECT handle_id, signed_bytes, state FROM wallet_sends ORDER BY rowid ASC",
          )
          .all();
        expect(sendsAfterClose.length).toBe(2);
        const closeSig = sendsAfterClose[1]!.handle_id;
        const closeSigStatus = (await solanaJsonRpc({ url: localnet.rpcUrl }, "getSignatureStatuses", [
          [closeSig],
          { searchTransactionHistory: true },
        ])) as { value: Array<{ err: unknown; confirmationStatus?: string } | null> };
        expect(closeSigStatus.value[0]?.err).toBeNull();
        expect(["confirmed", "finalized"]).toContain(closeSigStatus.value[0]?.confirmationStatus ?? "");

        // Verify on-chain child Trader PDA has 0 open position and collateral returned to parent
        const childAfterClose = await localnet.readTraderState(orbAddress, 1);
        const parentAfterClose = await localnet.readTraderState(orbAddress, 0);
        expect(parentAfterClose).not.toBeNull();
        const solPosAfterClose = childAfterClose?.positions.find(
          (p) => p.assetId === localnet.solAssetId,
        );
        expect(solPosAfterClose?.baseLotPosition ?? 0n).toBe(0n);
        expect(childAfterClose?.quoteLotCollateral ?? 0n).toBe(0n);

        // Verify journal has both open & close fill rows with exact fee, pnl, moved
        const journalRows = (await api(`/missions/${missionId}/journal`)).body as Array<any>;
        const fills = journalRows.filter((e) => e.type === "fill");
        expect(fills.length).toBe(2);
        const openFee = BigInt(fills[0].content.fee?.amount ?? "0");
        const closeFee = BigInt(fills[1].content.fee?.amount ?? "0");
        const realizedPnl = BigInt(fills[1].content.pnl?.amount ?? "0");
        expect(openFee).toBeGreaterThan(0n);
        expect(closeFee).toBeGreaterThan(0n);
        expect(fills[0].content.moved.length).toBeGreaterThan(0);
        expect(fills[1].content.moved.length).toBeGreaterThan(0);

        const expectedFinalBalance = depositRaw - openFee + realizedPnl - closeFee;
        const onChainTotal =
          parentAfterClose!.quoteLotCollateral + (childAfterClose?.quoteLotCollateral ?? 0n);
        expect(onChainTotal).toBe(expectedFinalBalance);

        // Final statement reconciliation: zero kills & zero suspense
        await waitForFreshStatement("post-close Phoenix statement reconciliation");
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
        expect(suspenseOf(db, orbId)).toEqual([]);

        // Verify balances endpoint also agrees with final on-chain collateral to 1 micro-USDC
        const finalBalances = await api(`/orbs/${orbId}/balances`);
        expect(finalBalances.status).toBe(200);
        const finalUsdcRow = finalBalances.body.find((r: any) => r.asset === usdcAsset);
        const finalUsdcAmt =
          typeof finalUsdcRow?.amount === "string"
            ? finalUsdcRow.amount
            : finalUsdcRow?.amount?.amount;
        expect(finalUsdcAmt).toBe(expectedFinalBalance.toString());

        const deployAndApprove = async (params: {
          cmdSuffix: string;
          strategyName: string;
          qty: number;
          leverage?: number;
          subaccount?: number;
        }) => {
          const tpl = await api("/templates", {
            method: "POST",
            body: JSON.stringify({
              command_id: `cmd-tpl-${params.cmdSuffix}`,
              name: params.strategyName,
              file: buildPerpLongStrategy(params.strategyName, {
                qty: params.qty,
                leverage: params.leverage ?? 5,
                ...(params.subaccount !== undefined ? { subaccount: params.subaccount } : {}),
              }),
            }),
          });
          expect(tpl.status).toBe(201);
          const dep = await api("/deployments", {
            method: "POST",
            body: JSON.stringify({
              command_id: `cmd-dep-${params.cmdSuffix}`,
              version_id: tpl.body.version_id,
              sector_id: sectorId,
              orb_id: orbId,
              lanes: { main: orbId },
              explore: "once",
            }),
          });
          expect(dep.status).toBe(201);
          const appr = await api(`/deployments/${dep.body.id}/approve`, {
            method: "POST",
            body: JSON.stringify({ values_hash: dep.body.values_hash }),
          });
          expect(appr.status).toBe(200);
          return dep.body.id as number;
        };

        // -------------------------------------------------------------------
        // Proof A — Finding #4: Subaccount > 8 refused by Phoenix thread
        // -------------------------------------------------------------------
        const sendsBeforeSub9 = db
          .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM wallet_sends")
          .get()!.c;
        await localnet.refreshOraclePrices();
        const sub9DepId = await deployAndApprove({
          cmdSuffix: "sub9",
          strategyName: "phoenix-subaccount-9-refused",
          qty: 1,
          leverage: 5,
          subaccount: 9,
        });

        const sub9FailedAction = await waitFor(async () => {
          const row = db
            .query<{ id: string; state: string; reason: string | null }, [number]>(
              `SELECT a.id, a.state, a.reason
               FROM actions a
               JOIN missions m ON m.id = a.mission_id
               WHERE m.deployment_id = ? AND a.state = 'failed'`,
            )
            .get(sub9DepId);
          return row ?? null;
        }, "subaccount 9 refusal action", 30_000);
        expect(sub9FailedAction.reason ?? "").toMatch(/subaccount|1\.\.8|1 to 8|exceed/i);
        const sendsAfterSub9 = db
          .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM wallet_sends")
          .get()!.c;
        expect(sendsAfterSub9).toBe(sendsBeforeSub9);

        // -------------------------------------------------------------------
        // Proof B1 — Finding #3: Real On-Chain Two-Price-Level Sweep (50 SOL)
        // Remaining SOL asks: 39 SOL @ $150.50 + 50 SOL @ $151.00
        // Remaining SOL bids: 39 SOL @ $149.50 + 50 SOL @ $149.00
        // -------------------------------------------------------------------
        const preSweepBestAsk = 150.5;
        const preSweepBestBid = 149.5;
        const collateralBeforeSweep =
          (await localnet.readTraderState(orbAddress, 0))!.quoteLotCollateral;

        await localnet.refreshOraclePrices();
        await deployAndApprove({
          cmdSuffix: "sweep-50",
          strategyName: "phoenix-sweep-50-sol",
          qty: 50,
          leverage: 5,
          subaccount: 2,
        });

        const sweepMission = await waitFor(async () => {
          const ms = await api(`/sectors/${sectorId}/missions`);
          if (ms.status !== 200) return null;
          return (
            (ms.body as Array<any>).find(
              (m) => m.strategy_name === "phoenix-sweep-50-sol" && m.state === "live",
            ) ?? null
          );
        }, "open 50.00 SOL two-level sweep live", 45_000);
        const sweepMissionId = sweepMission.id as number;

        const child2AfterOpen = await localnet.readTraderState(orbAddress, 2);
        expect(child2AfterOpen).not.toBeNull();
        expect(
          child2AfterOpen!.positions.find((p) => p.assetId === localnet.solAssetId)
            ?.baseLotPosition,
        ).toBe(5000n);

        const sweepOpenJournal = (await api(`/missions/${sweepMissionId}/journal`))
          .body as Array<any>;
        const sweepOpenFill = sweepOpenJournal.find((e) => e.type === "fill");
        expect(sweepOpenFill).toBeDefined();
        const sweepOpenPrice = Number(sweepOpenFill.content.price);
        const sweepOpenFee = BigInt(sweepOpenFill.content.fee?.amount ?? "0");
        // 39 SOL @ $150.50 + 11 SOL @ $151.00 -> VWAP = $150.61 > $150.50 best ask
        expect(sweepOpenPrice).toBeGreaterThan(preSweepBestAsk);
        expect(sweepOpenPrice).toBeCloseTo(150.61, 2);
        const collateralAfterSweepOpen =
          (await localnet.readTraderState(orbAddress, 0))!.quoteLotCollateral +
          child2AfterOpen!.quoteLotCollateral;
        expect(collateralBeforeSweep - collateralAfterSweepOpen).toBe(sweepOpenFee);

        await waitForFreshStatement("post-sweep-open Phoenix statement reconciliation");
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
        expect(suspenseOf(db, orbId)).toEqual([]);

        // Close 50.00 SOL across 2 bid levels (39 SOL @ $149.50 + 11 SOL @ $149.00 -> VWAP $149.39)
        await localnet.refreshOraclePrices();
        const sweepCloseRes = await api(`/missions/${sweepMissionId}/close`, {
          method: "POST",
          body: JSON.stringify({ part: 1 }),
        });
        expect(sweepCloseRes.status).toBe(200);
        await waitFor(async () => {
          const m = await api(`/missions/${sweepMissionId}`);
          return m.status === 200 && m.body.state === "closed" ? m.body : null;
        }, "close 50.00 SOL two-level sweep", 45_000);

        const sweepJournal = (await api(`/missions/${sweepMissionId}/journal`))
          .body as Array<any>;
        const sweepFills = sweepJournal.filter((e) => e.type === "fill");
        expect(sweepFills.length).toBe(2);
        const sweepCloseFill = sweepFills[1];
        const sweepClosePrice = Number(sweepCloseFill.content.price);
        const sweepCloseFee = BigInt(sweepCloseFill.content.fee?.amount ?? "0");
        const sweepPnl = BigInt(sweepCloseFill.content.pnl?.amount ?? "0");
        const sweepCloseMoved = BigInt(sweepCloseFill.content.moved?.[0]?.amount ?? "0");
        expect(sweepClosePrice).toBeLessThan(preSweepBestBid);
        expect(sweepClosePrice).toBeCloseTo(149.39, 2);
        expect(sweepPnl).toBeLessThan(0n);
        // Independent VWAP spread check: (149.39 - 150.61) * 50 SOL = -$61.00 = -61_000_000 micro-USDC
        const expectedSpreadPnlMicro = Math.round((sweepClosePrice - sweepOpenPrice) * 50 * 1e6);
        expect(Math.abs(Number(sweepPnl) - expectedSpreadPnlMicro)).toBeLessThanOrEqual(5_000);
        expect(sweepPnl - sweepCloseFee).toBe(sweepCloseMoved);

        const child2AfterClose = await localnet.readTraderState(orbAddress, 2);
        const parentAfterSweepClose = await localnet.readTraderState(orbAddress, 0);
        expect(
          child2AfterClose?.positions.find((p) => p.assetId === localnet.solAssetId)
            ?.baseLotPosition ?? 0n,
        ).toBe(0n);
        const expectedAfterSweep = collateralBeforeSweep - sweepOpenFee + sweepPnl - sweepCloseFee;
        expect(
          parentAfterSweepClose!.quoteLotCollateral + (child2AfterClose?.quoteLotCollateral ?? 0n),
        ).toBe(expectedAfterSweep);

        await waitForFreshStatement("post-sweep-close Phoenix statement reconciliation");
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
        expect(suspenseOf(db, orbId)).toEqual([]);

        // -------------------------------------------------------------------
        // Proof B2 — Finding #3: Real On-Chain Book-Exhausted Partial Fill
        // Remaining SOL asks: 39 SOL @ $151.00. Request 50 SOL -> fills 39 SOL!
        // -------------------------------------------------------------------
        const collateralBeforePartial = parentAfterSweepClose!.quoteLotCollateral;
        await localnet.refreshOraclePrices();
        await deployAndApprove({
          cmdSuffix: "partial-50",
          strategyName: "phoenix-partial-fill-sol",
          qty: 50,
          leverage: 5,
          subaccount: 3,
        });

        const partialMission = await waitFor(async () => {
          const ms = await api(`/sectors/${sectorId}/missions`);
          if (ms.status !== 200) return null;
          return (
            (ms.body as Array<any>).find(
              (m) => m.strategy_name === "phoenix-partial-fill-sol" && m.state === "live",
            ) ?? null
          );
        }, "open 50.00 SOL partial fill (39.00 SOL filled) live", 45_000);
        const partialMissionId = partialMission.id as number;

        const child3AfterOpen = await localnet.readTraderState(orbAddress, 3);
        expect(child3AfterOpen).not.toBeNull();
        const partialFilledLots =
          child3AfterOpen!.positions.find((p) => p.assetId === localnet.solAssetId)
            ?.baseLotPosition ?? 0n;
        expect(partialFilledLots).toBe(3900n);
        expect(partialFilledLots).toBeGreaterThan(0n);
        expect(partialFilledLots).toBeLessThan(5000n);

        const partialOpenJournal = (await api(`/missions/${partialMissionId}/journal`))
          .body as Array<any>;
        const partialOpenFill = partialOpenJournal.find((e) => e.type === "fill");
        expect(partialOpenFill).toBeDefined();
        expect(
          String(
            partialOpenFill.content.filled?.amount ??
              partialOpenFill.content.qty?.amount ??
              partialOpenFill.content.qty,
          ),
        ).toBe("3900");

        await waitForFreshStatement("post-partial-open Phoenix statement reconciliation");
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
        expect(suspenseOf(db, orbId)).toEqual([]);

        // Close the 39.00 SOL partial position against the remaining 39.00 SOL @ $149.00 bid
        await localnet.refreshOraclePrices();
        const partialCloseRes = await api(`/missions/${partialMissionId}/close`, {
          method: "POST",
          body: JSON.stringify({ part: 1 }),
        });
        expect(partialCloseRes.status).toBe(200);
        await waitFor(async () => {
          const m = await api(`/missions/${partialMissionId}`);
          return m.status === 200 && m.body.state === "closed" ? m.body : null;
        }, "close 39.00 SOL partial position", 45_000);

        const partialJournal = (await api(`/missions/${partialMissionId}/journal`))
          .body as Array<any>;
        const partialFills = partialJournal.filter((e) => e.type === "fill");
        expect(partialFills.length).toBe(2);
        const partialOpenFee = BigInt(partialFills[0].content.fee?.amount ?? "0");
        const partialCloseFee = BigInt(partialFills[1].content.fee?.amount ?? "0");
        const partialPnl = BigInt(partialFills[1].content.pnl?.amount ?? "0");
        const child3AfterClose = await localnet.readTraderState(orbAddress, 3);
        const parentAfterPartialClose = await localnet.readTraderState(orbAddress, 0);
        expect(
          child3AfterClose?.positions.find((p) => p.assetId === localnet.solAssetId)
            ?.baseLotPosition ?? 0n,
        ).toBe(0n);
        expect(
          parentAfterPartialClose!.quoteLotCollateral +
            (child3AfterClose?.quoteLotCollateral ?? 0n),
        ).toBe(collateralBeforePartial - partialOpenFee + partialPnl - partialCloseFee);

        await waitForFreshStatement("post-partial-close Phoenix statement reconciliation");
        expect((await api(`/sectors/${sectorId}/kills`)).body).toEqual([]);
        expect(suspenseOf(db, orbId)).toEqual([]);

        // -------------------------------------------------------------------
        // Proof C — Finding #2: Real Restart Recovery (C1: "sent", C2: "claimed")
        // -------------------------------------------------------------------
        const storageRow = db
          .query<{ instance_id: number; data: string }, [number]>(
            `SELECT s.instance_id, s.data
             FROM instance_storage s
             JOIN orbs o ON o.instance_id = s.instance_id
             WHERE o.id = ? AND s.kind = 'thread'`,
          )
          .get(orbId);
        expect(storageRow).toBeDefined();
        const phoenixInstanceId = storageRow!.instance_id;
        const parsedStorage = JSON.parse(storageRow!.data) as {
          orders: Record<string, any>;
          burned: Record<string, boolean>;
        };
        const orderKeys = Object.keys(parsedStorage.orders);
        const targetActionId = orderKeys[orderKeys.length - 1]!;
        expect(targetActionId).toBeDefined();
        const origOrder = structuredClone(parsedStorage.orders[targetActionId]);
        expect(origOrder.status).toBe("settled");
        expect(origOrder.signature).toBeTruthy();
        expect(origOrder.report?.state).toBe("filled");

        const walletSendsBeforeRecovery = db
          .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM wallet_sends")
          .get()!.c;

        const origActionRow = db
          .query<Record<string, unknown>, [string]>("SELECT * FROM actions WHERE id = ?")
          .get(targetActionId);
        expect(origActionRow).not.toBeNull();
        const insertUnknownAction = (newId: string) => {
          const cols = Object.keys(origActionRow!);
          const vals = cols.map((c) =>
            c === "id" || c === "trade_id" ? newId : c === "state" ? "unknown" : origActionRow![c],
          );
          db.query(
            `INSERT INTO actions (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
          ).run(...(vals as any[]));
        };

        // C1: Simulate crash after "sent" (signature persisted) before "settled",
        //     WITH an intervening +$1,000 parent collateral deposit on-chain before recovery runs
        //     (proves delayed recovery books exact original close PnL & moved from immutable tx events).
        await host.stop("restart-recovery-c1");
        const interveningDepositRaw = 1_000_000_000n;
        const parentBeforeIntervening = (await localnet.readTraderState(orbAddress, 0))!.quoteLotCollateral;
        await localnet.mintFakeUsdc(orbAddress, interveningDepositRaw);
        const { unsigned: extraDepositUnsigned } = await localnet.buildParentDepositTxs({
          orbAddress,
          usdcAmount: interveningDepositRaw,
          skipRegister: true,
        });
        const signedExtraDeposit = await localSession.sign!("solana", {
          ...extraDepositUnsigned,
          account: {
            family: "solana",
            accountType: "keypair",
            address: orbAddress as AccountRef["address"],
            providerRef: orbProviderRef,
          },
        });
        const extraDepositWireB64 = Buffer.from(
          signedExtraDeposit.signedBytes.replace(/^0x/i, ""),
          "hex",
        ).toString("base64");
        await localnet.submitSignedWireTx(extraDepositWireB64, "orb:interveningDeposit");
        const parentAfterIntervening = (await localnet.readTraderState(orbAddress, 0))!.quoteLotCollateral;
        expect(parentAfterIntervening).toBe(parentBeforeIntervening + interveningDepositRaw);

        const c1ActionId = `${targetActionId}-c1`;
        const c1Storage = structuredClone(parsedStorage);
        c1Storage.orders[c1ActionId] = {
          ...origOrder,
          actionId: c1ActionId,
          status: "sent",
          report: null,
        };
        db.query(
          "UPDATE instance_storage SET data = ?, version = version + 1 WHERE instance_id = ? AND kind = 'thread'",
        ).run(JSON.stringify(c1Storage), phoenixInstanceId);
        insertUnknownAction(c1ActionId);

        const host2 = createHost(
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
        await host2.start();
        cleanups.push(() => host2.stop("test-done-host2"));

        const recoveredC1 = await waitFor(async () => {
          const row = db
            .query<{ data: string }, [number]>(
              "SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'",
            )
            .get(phoenixInstanceId);
          if (!row) return null;
          const st = JSON.parse(row.data) as { orders: Record<string, any> };
          const ord = st.orders[c1ActionId];
          return ord?.status === "settled" && ord?.report ? ord : null;
        }, "C1 recovery from sent -> settled", 30_000);
        expect(recoveredC1.report.state).toBe("filled");
        expect(recoveredC1.report.filled).toEqual(origOrder.report.filled);
        expect(recoveredC1.report.price).toBe(origOrder.report.price);
        expect(recoveredC1.report.fee).toEqual(origOrder.report.fee);
        expect(recoveredC1.report.pnl).toEqual(origOrder.report.pnl);
        expect(recoveredC1.report.moved).toEqual(origOrder.report.moved);
        expect(
          db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM wallet_sends").get()!.c,
        ).toBe(walletSendsBeforeRecovery);

        // C2: Simulate crash after "claimed" (before signature persisted)
        await host2.stop("restart-recovery-c2");
        const c2ActionId = `${targetActionId}-c2`;
        const c2Storage = structuredClone(parsedStorage);
        c2Storage.orders[c2ActionId] = {
          ...origOrder,
          actionId: c2ActionId,
          status: "claimed",
          signature: null,
          report: null,
        };
        db.query(
          "UPDATE instance_storage SET data = ?, version = version + 1 WHERE instance_id = ? AND kind = 'thread'",
        ).run(JSON.stringify(c2Storage), phoenixInstanceId);
        insertUnknownAction(c2ActionId);

        const host3 = createHost(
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
        await host3.start();
        cleanups.push(() => host3.stop("test-done-host3"));

        const recoveredC2 = await waitFor(async () => {
          const row = db
            .query<{ data: string }, [number]>(
              "SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'",
            )
            .get(phoenixInstanceId);
          if (!row) return null;
          const st = JSON.parse(row.data) as { orders: Record<string, any> };
          const ord = st.orders[c2ActionId];
          return ord?.status === "settled" && ord?.report ? ord : null;
        }, "C2 recovery from claimed -> settled via getSignaturesForAddress", 30_000);
        expect(recoveredC2.signature).toBe(origOrder.signature);
        expect(recoveredC2.report.state).toBe("filled");
        expect(recoveredC2.report.filled).toEqual(origOrder.report.filled);
        expect(recoveredC2.report.price).toBe(origOrder.report.price);
        expect(recoveredC2.report.fee).toEqual(origOrder.report.fee);
        expect(recoveredC2.report.pnl).toEqual(origOrder.report.pnl);
        expect(recoveredC2.report.moved).toEqual(origOrder.report.moved);
        expect(
          db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM wallet_sends").get()!.c,
        ).toBe(walletSendsBeforeRecovery);

        console.log(
          JSON.stringify({
            proofA_subaccount9_refused: sub9FailedAction.reason,
            proofB1_sweep50: {
              preOpenBestAsk: preSweepBestAsk,
              openVwapPrice: sweepOpenPrice,
              openFee: sweepOpenFee.toString(),
              preCloseBestBid: preSweepBestBid,
              closeVwapPrice: sweepClosePrice,
              closeFee: sweepCloseFee.toString(),
              realizedPnl: sweepPnl.toString(),
            },
            proofB2_partialFill: {
              requestedLots: 5000,
              filledLots: Number(partialFilledLots),
              openFee: partialOpenFee.toString(),
              closeFee: partialCloseFee.toString(),
              realizedPnl: partialPnl.toString(),
            },
            proofC_recovery: {
              actionId: targetActionId,
              originalSig: origOrder.signature,
              c1RecoveredState: recoveredC1.report.state,
              c2RecoveredSig: recoveredC2.signature,
              c2RecoveredState: recoveredC2.report.state,
              walletSendsUnchanged: walletSendsBeforeRecovery,
            },
          }),
        );
      },
      180_000,
    );
  },
);
