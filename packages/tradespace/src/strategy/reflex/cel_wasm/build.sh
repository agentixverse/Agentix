#!/bin/sh
# Builds cel_wasm into dist/: cel_wasm.wasm, and the wasm_exec.js of the same Go that built it.
# Needs Go 1.27 or later on PATH. Nothing here runs Go at run time.
set -eu
cd "$(dirname "$0")"
mkdir -p dist
GOOS=js GOARCH=wasm go build -ldflags '-s -w' -o dist/cel_wasm.wasm .
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" dist/wasm_exec.js
ls -l dist/cel_wasm.wasm
