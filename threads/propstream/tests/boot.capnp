# workerd boot test for the patched fiber.wasm (deploy/propstream/fiber-workerd.patch).
#   1. node-a boots fiber with a seed and an empty store, then exports its snapshot.
#   2. node-b, a separate isolate, imports that snapshot and boots with the same seed.
#   3. The tester checks: same node pubkey, B's store holds every key A wrote, dirty
#      tracking saw A's writes, and importing after start is refused.
# Run after `uvx modal run deploy/modal/build_fiber.py` has filled ../logic/:
#   packages/sandbox/node_modules/.bin/workerd test threads/propstream/tests/boot.capnp
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "tester", worker = .tester),
    (name = "node-a", worker = .node),
    (name = "node-b", worker = .node),
    # fiber reaches the CKB testnet RPC (https://testnet.ckbapp.dev/) at boot.
    (name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true))),
  ],
);

# One definition, two services: each service is its own isolate, with its own wasm memory.
const node :Workerd.Worker = (
  modules = [
    (name = "boot.mjs", esModule = embed "boot.mjs"),
    (name = "fiber_wasm.js", esModule = embed "../logic/fiber_wasm.js"),
    (name = "fiber_wasm_bg.wasm", wasm = embed "../logic/fiber_wasm_bg.wasm"),
  ],
  compatibilityDate = "2026-08-01",
  globalOutbound = "internet",
);

const tester :Workerd.Worker = (
  modules = [
    (name = "boot.mjs", esModule = embed "boot.mjs"),
    (name = "fiber_wasm.js", esModule = embed "../logic/fiber_wasm.js"),
    (name = "fiber_wasm_bg.wasm", wasm = embed "../logic/fiber_wasm_bg.wasm"),
  ],
  compatibilityDate = "2026-08-01",
  bindings = [
    (name = "A", service = "node-a"),
    (name = "B", service = "node-b"),
  ],
);
