# workerd boot test for the patched fiber.wasm (deploy/propstream/fiber-workerd.patch).
#   1. node-a boots fiber with a seed + derived ckbKey on an empty store, creates a real testnet invoice,
#      checks list_channels, verifies late import_snapshot is refused, and exports its snapshot.
#   2. node-b, a separate isolate, imports that snapshot and boots with the same seed + ckbKey.
#   3. The tester verifies: same node pubkey, node-b retrieves node-a's invoice via get_invoice,
#      node-b's store holds every key node-a wrote, and take_dirty captured node-a's writes.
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
    (name = "boot-node.mjs", esModule = embed "boot-node.mjs"),
    (name = "fiber_wasm.js", esModule = embed "../logic/fiber_wasm.js"),
    (name = "fiber_wasm_bg.wasm", wasm = embed "../logic/fiber_wasm_bg.wasm"),
    (name = "snippets/tentacle-1d60687d82f7833b/src/transports/websocket.js", esModule = embed "../logic/snippets/tentacle-1d60687d82f7833b/src/transports/websocket.js"),
  ],
  compatibilityDate = "2026-08-01",
  globalOutbound = "internet",
);

const tester :Workerd.Worker = (
  modules = [
    (name = "boot.mjs", esModule = embed "boot.mjs"),
  ],
  compatibilityDate = "2026-08-01",
  bindings = [
    (name = "A", service = "node-a"),
    (name = "B", service = "node-b"),
  ],
);
