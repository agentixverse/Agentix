import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
const OUT_DIR = join(HERE, ".build");
const OUT_FILE = join(OUT_DIR, "agentix-runtime.tar.gz");

function requirePath(rel: string, hint: string) {
  const full = join(REPO_ROOT, rel);
  if (!existsSync(full)) {
    console.error(`Missing required build artifact: ${rel}\nHint: ${hint}`);
    process.exit(1);
  }
}

requirePath("app/dist/index.html", "Run `bun run build:app` first.");
requirePath("packages/composer/dist", "Run `bun run build:composer` first.");

mkdirSync(OUT_DIR, { recursive: true });

const entries = [
  "package.json",
  "bun.lock",
  "host-old",
  "packages/kernel",
  "packages/spec",
  "packages/harness",
  "packages/wallet",
  "packages/sandbox",
  "packages/tradespace",
  "packages/indicators",
  "packages/composer/package.json",
  "packages/composer/dist",
  "threads",
  "app/package.json",
  "app/dist",
];

if (existsSync(join(REPO_ROOT, "packages/demo-provisioner/package.json"))) {
  entries.push("packages/demo-provisioner/package.json");
}

const excludes = [
  "--exclude=node_modules",
  "--exclude=*/node_modules",
  "--exclude=tests",
  "--exclude=*/tests",
  "--exclude=.DS_Store",
  "--exclude=*.log",
];

const tarFlags =
  process.platform === "darwin" ? ["--no-xattrs", "--no-mac-metadata"] : [];

const proc = Bun.spawnSync(["tar", ...tarFlags, "-czf", OUT_FILE, ...excludes, ...entries], {
  cwd: REPO_ROOT,
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});

if (proc.exitCode !== 0) {
  console.error(`tar failed with exit code ${proc.exitCode}`);
  process.exit(proc.exitCode ?? 1);
}

if (!existsSync(OUT_FILE)) {
  console.error(`Expected output archive not found at ${OUT_FILE}`);
  process.exit(1);
}

const sizeBytes = statSync(OUT_FILE).size;
const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(2);
console.log(`Built ${OUT_FILE} (${sizeMb} MB, ${sizeBytes} bytes)`);
