# Reflex

The one program that runs every strategy's blocks: Google's CEL (cel-go) and the indicators,
written in Go and compiled to WebAssembly. A strategy is the blocks handed to it as data. It is the
only package not written in TypeScript, because only cel-go has CEL's type checker.

- **Spec:** `docs/concepts/strategies.mdx` (the reflex, a block, indicators)
- **Why cel-go, and how fast:** build plan step S1 in `context/build-plan.md`
- **Status:** the seed from S1. It checks a block against its kind and evaluates it on the bar that
  has just closed. Build plan 2.3 builds it out: every kind, the run loop, `agentix:trade`.

| File | Holds |
|---|---|
| `checker.go` | what each kind must return; the check (types, look-ahead, fixed offsets, warm-up, inputs, size, cost); one evaluation |
| `indicators.go` | the functions a block can call, and the environment that declares them |
| `main.go` | the module's face to JS: `reflexCheck`, `reflexEvaluate`, `reflexReady` |
| `native.go` | built for this machine instead of WebAssembly, so `go test` can run |
| `checker_test.go` | the S1 cases and their verdicts |

## Build and test

Needs Go 1.27 or later, only to build. On this machine it lives in `/Users/kelvx/Dev/external/go`.

```sh
./build.sh      # dist/reflex.wasm and dist/wasm_exec.js, not committed
go test ./...   # the checker and the indicators, natively
```

From JS:

```js
import "./dist/wasm_exec.js";
const go = new Go();
const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);
go.run(instance);
while (!globalThis.reflexReady) await new Promise((r) => setTimeout(r, 0));
JSON.parse(reflexCheck("probe", "close(0) > highest(high, 20, 1)"));
// { ok: true, returns: "bool", warm_up: 21, inputs: ["close", "high"], nodes: 7, cost: [4, 4] }
```
