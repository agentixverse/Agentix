#!/usr/bin/env bun
/**
 * `bun run agx test <folder> [--paper] [--orders] [--testnet <origin>] [--assets <id,id>] [--secrets <file>] [--json [<path>]]`.
 * The checks are `testThread`'s, so a screen can draw the same report. Exit 0 only with no failures.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { buildThread } from "./build";
import { testThread, type Check } from "./test";

const USAGE =
  "usage:\n" +
  "  agx build <folder>\n" +
  "  agx test <folder> [--paper] [--orders] [--testnet <origin>] [--assets <id,id>] [--secrets <file>] [--json [<path>]]";
const MARK: Record<Check["status"], string> = { pass: "pass", fail: "FAIL", warn: "warn", not_checked: "skip" };

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  if (command === "build") {
    const folder = rest[0];
    if (!folder || rest.length > 1) {
      console.error(USAGE);
      return 2;
    }
    const res = await buildThread(folder);
    console.log(
      `built ${res.outPath} (${(res.rawBytes / 1024).toFixed(1)} KB raw, ${(res.gzipBytes / 1024).toFixed(1)} KB gzip)`,
    );
    if (res.scan.flags.length === 0) {
      console.log("scan: 0 flags");
    } else {
      console.log(`scan: ${res.scan.flags.length} flag(s):`);
      for (const f of res.scan.flags) console.log(`  - ${f}`);
    }
    return res.blockingFlags.length === 0 ? 0 : 1;
  }
  if (command !== "test") {
    console.error(USAGE);
    return 2;
  }
  const flag = (name: string) => {
    const at = rest.indexOf(name);
    if (at === -1) return undefined;
    const value = rest[at + 1];
    rest.splice(at, 2);
    return value;
  };
  const bool = (name: string) => {
    const at = rest.indexOf(name);
    if (at === -1) return false;
    rest.splice(at, 1);
    return true;
  };
  const testnet = flag("--testnet");
  // A list as its ids, comma separated: `--assets binance:ETH,binance:USDT`.
  const assets = flag("--assets")?.split(",");
  const secretsFile = flag("--secrets");
  const [paper, orders] = [bool("--paper"), bool("--orders")];
  // `--json` alone prints; `--json <path>` writes the same report to the file too.
  const jsonAt = rest.indexOf("--json");
  const json = jsonAt !== -1;
  const jsonPath = json ? flag("--json") : undefined;
  const folder = rest[0];
  if (!folder || rest.length > 1) {
    console.error(USAGE);
    return 2;
  }
  const secrets = secretsFile ? z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(secretsFile, "utf8"))) : undefined;
  const report = await testThread(folder, { paper, orders, ...(testnet ? { testnet } : {}), ...(assets ? { assets } : {}), ...(secrets ? { secrets } : {}) });
  if (json) {
    const text = JSON.stringify(report, null, 2);
    if (jsonPath) writeFileSync(jsonPath, text + "\n");
    console.log(text);
  } else {
    console.log(`${report.thread}\n`);
    for (const c of report.checks) console.log(`  ${MARK[c.status]}  ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
    const count = (s: Check["status"]) => report.checks.filter((c) => c.status === s).length;
    console.log(`\n${count("pass")} passed, ${count("fail")} failed, ${count("warn")} warnings, ${count("not_checked")} not checked`);
  }
  return report.passed ? 0 : 1;
}

process.exit(await main(process.argv.slice(2)));
