# cel_wasm

Google's CEL (cel-go) and the indicators, written in Go and compiled to WebAssembly. The reflex
beside it (`../../reflex.ts`) runs every strategy's blocks through it: a strategy is the blocks,
handed in as data. It is the one folder in Go, because only cel-go has CEL's type checker.

- **Spec:** `docs/concepts/strategies.mdx` (the reflex, a block, indicators)
- **Why cel-go, and how fast:** build plan step S1 in `context/build-plan.md`
- **Status:** built (2.3). It checks a block against its kind and evaluates it on the bar that has
  just closed, for every kind. It runs in its own workerd sandbox: `host-old/src/reflex/blocks.ts`.

| File | Holds |
|---|---|
| `checker.go` | what each kind must return; the check (types, look-ahead, fixed offsets, warm-up, inputs, size, cost); one evaluation |
| `indicators.go` | the functions a block can call, and the environment that declares them |
| `main.go` | the module's face to JS: `celCheck`, `celEvaluate`, `celReady` |
| `native.go` | built for this machine instead of WebAssembly, so `go test` can run |
| `checker_test.go` | the S1 cases and their verdicts |
| `load.ts` | the typed way in from TypeScript: `load()` gives `check` and `evaluate` |
| `make.sh` | `build` and `test`, run by the Bun scripts |

## Build and test

From the repo root:

```sh
bun run build:cel   # dist/cel_wasm.wasm and dist/wasm_exec.js, not committed
bun run test:cel    # go vet and go test: the checker and the indicators, natively
```

`bun run build` builds it too, with everything else. Both run `make.sh`, which needs Go 1.27 or later, only to build: `GO` in the repo's `.env` (see `.env.example`), or `go` on PATH. On this machine Go lives in `/Users/kelvx/Dev/external`, with its caches, so deleting that folder removes it.

From TypeScript, in Bun:

```ts
import { load, wasmFile } from "./load";
const cel = await load(await Bun.file(wasmFile).arrayBuffer());
cel.check("probe", "close(0) > highest(high, 20, 1)");
// { ok: true, returns: "bool", warm_up: 21, inputs: ["close", "high"], nodes: 7, cost: [4, 4] }
```

In workerd, import the module (`import mod from "./cel_wasm.wasm"`) and pass it to `load(mod)`.
