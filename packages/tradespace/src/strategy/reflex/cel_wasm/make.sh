#!/bin/sh
# Builds or tests cel_wasm. Run through Bun from the repo root: bun run build:cel, bun run test:cel.
#   make.sh build   dist/cel_wasm.wasm, and the wasm_exec.js of the same Go that built it
#   make.sh test    go vet and go test, natively
# Go is needed only here, never at run time. It is $GO, from the environment or the repo's .env,
# else go on PATH.
set -eu
cd "$(dirname "$0")"
# Bun loads .env only from the folder a script runs in, so read the repo's own .env here.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "${GO:-}" ] && [ -n "$ROOT" ] && [ -f "$ROOT/.env" ]; then
  set -a
  . "$ROOT/.env"
  set +a
fi
GO="${GO:-$(command -v go || true)}"
if [ -z "$GO" ]; then
  echo "cel_wasm needs Go 1.27 or later to build: set GO to its binary in the repo's .env (see .env.example)" >&2
  exit 1
fi
case "${1:-build}" in
  build)
    mkdir -p dist
    GOOS=js GOARCH=wasm "$GO" build -ldflags '-s -w' -o dist/cel_wasm.wasm .
    cp "$("$GO" env GOROOT)/lib/wasm/wasm_exec.js" dist/wasm_exec.js
    ls -l dist/cel_wasm.wasm
    ;;
  test)
    "$GO" vet ./...
    "$GO" test ./...
    ;;
  *)
    echo "make.sh build | test" >&2
    exit 1
    ;;
esac
