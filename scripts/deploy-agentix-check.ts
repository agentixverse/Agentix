#!/usr/bin/env bun
/**
 * Deploy `packages/wallet/contracts/AgentixCheck.sol` to an EVM RPC (live chain or Anvil fork)
 * and optionally record the deployed address in `chains.check_contract` in a SQLite DB.
 *
 * Library usage:
 *   import { deployAgentixCheck } from "../scripts/deploy-agentix-check";
 *   const address = await deployAgentixCheck({ rpcUrl, privateKey });
 *
 * CLI usage:
 *   bun run scripts/deploy-agentix-check.ts --rpc <url> --private-key <0x...> [--db <path> --chain <eip155:...>]
 */
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Address = `0x${string}`;
type Hex = `0x${string}`;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_ARTIFACT = join(REPO_ROOT, "packages", "wallet", "out", "AgentixCheck.sol", "AgentixCheck.json");
const CONTRACT_SOURCE = join(REPO_ROOT, "packages", "wallet", "contracts", "AgentixCheck.sol");

function loadAgentixCheckBytecode(): Hex {
  if (!existsSync(DEFAULT_ARTIFACT)) {
    const proc = Bun.spawnSync(
      ["forge", "build", "--evm-version", "cancun", "--out", join(REPO_ROOT, "packages", "wallet", "out"), CONTRACT_SOURCE],
      { cwd: join(REPO_ROOT, "packages", "wallet"), stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode !== 0) {
      throw new Error(`forge build failed: ${new TextDecoder().decode(proc.stderr)}`);
    }
  }
  const artifact = JSON.parse(readFileSync(DEFAULT_ARTIFACT, "utf8")) as {
    bytecode?: { object?: string };
  };
  const bytecode = artifact.bytecode?.object;
  if (!bytecode || !bytecode.startsWith("0x")) {
    throw new Error(`missing bytecode in ${DEFAULT_ARTIFACT}`);
  }
  return bytecode as Hex;
}

export async function deployAgentixCheck(opts: {
  rpcUrl: string;
  privateKey: Hex;
}): Promise<Address> {
  const bytecode = loadAgentixCheckBytecode();
  const proc = Bun.spawnSync(
    ["cast", "send", "--rpc-url", opts.rpcUrl, "--private-key", opts.privateKey, "--json", "--create", bytecode],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) {
    throw new Error(`cast send --create failed: ${new TextDecoder().decode(proc.stderr)}`);
  }
  const receipt = JSON.parse(new TextDecoder().decode(proc.stdout)) as {
    status?: string;
    contractAddress?: string;
    transactionHash?: string;
  };
  if ((receipt.status !== "0x1" && receipt.status !== "1") || !receipt.contractAddress) {
    throw new Error(`AgentixCheck deployment failed (tx ${receipt.transactionHash ?? "unknown"})`);
  }
  const chk = Bun.spawnSync(["cast", "to-check-sum-address", receipt.contractAddress], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const addr = chk.exitCode === 0 ? new TextDecoder().decode(chk.stdout).trim() : receipt.contractAddress;
  return addr as Address;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const idx = args.indexOf(name);
    return idx === -1 ? undefined : args[idx + 1];
  };
  const rpcUrl = flag("--rpc") ?? process.env.RPC_URL;
  const privateKey = (flag("--private-key") ?? process.env.DEPLOYER_PRIVATE_KEY) as Hex | undefined;
  const dbPath = flag("--db");
  const chain = flag("--chain");

  if (!rpcUrl || !privateKey) {
    console.error(
      "usage: bun run scripts/deploy-agentix-check.ts --rpc <url> --private-key <0x...> [--db <path> --chain <eip155:...>]",
    );
    process.exit(2);
  }

  const address = await deployAgentixCheck({ rpcUrl, privateKey });
  console.log(`AgentixCheck deployed at ${address}`);

  if (dbPath && chain) {
    const db = new Database(dbPath);
    try {
      db.query("UPDATE chains SET check_contract = ? WHERE caip2 = ?").run(address, chain);
      console.log(`Updated chains.check_contract = ${address} for ${chain} in ${dbPath}`);
    } finally {
      db.close();
    }
  }
}
