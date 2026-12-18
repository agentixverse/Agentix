// Propstream release entrypoint: binds the patched fiber.wasm embedded alongside logic/worker.js.
import * as fiberWasm from "./fiber_wasm.js";
import fiberModule from "./fiber_wasm_bg.wasm";
import { createPropstream } from "./core";
import { fiberFromWasm } from "./fiber-adapter";

export * from "./core";
export default createPropstream({ fiber: () => fiberFromWasm(fiberWasm, fiberModule) });
