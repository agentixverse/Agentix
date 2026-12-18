#!/usr/bin/env bun
/** `bun host/src/agx/cli.ts build <thread-dir>`. Exit 0 only with no blocking scan flags. */
import { buildThread } from "./build";

const USAGE = "usage:\n  agx build <thread-dir>";

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== "build" || rest.length !== 1 || !rest[0]) {
    console.error(USAGE);
    return 2;
  }
  const res = await buildThread(rest[0]);
  console.log(`built ${res.outPath} (${(res.rawBytes / 1024).toFixed(1)} KB raw, ${(res.gzipBytes / 1024).toFixed(1)} KB gzip)`);
  if (res.scan.flags.length === 0) console.log("scan: 0 flags");
  else {
    console.log(`scan: ${res.scan.flags.length} flag(s), ${res.blockingFlags.length} blocking:`);
    for (const f of res.scan.flags) console.log(`  - ${f}`);
  }
  return res.blockingFlags.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
