#!/usr/bin/env bash
set -euo pipefail

export AGENTIX_MASTER_KEY="$(cat "${CREDENTIALS_DIRECTORY}/master_key")"
BUN_BIN="${BUN_BIN:-$(command -v bun || echo /usr/local/bin/bun)}"
exec "${BUN_BIN}" run /opt/agentix/host-old/src/main.ts
