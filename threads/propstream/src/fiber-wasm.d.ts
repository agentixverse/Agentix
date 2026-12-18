// Ambient declarations for the sibling modules embedded in logic/ by deploy/modal/build_fiber.py
// and kept external by host/src/agx/build.ts (FIBER_MODULES).
declare module "*fiber_wasm.js" {
  export function initSync(opts: { module: unknown }): unknown;
  export function fiber(
    config: string,
    logLevel: string,
    spec?: string,
    fiberKeyPair?: Uint8Array,
    ckbSecretKey?: Uint8Array,
    databasePrefix?: string,
  ): Promise<void>;
  export function stop(): Promise<void>;
  export function node_info(): Promise<unknown>;
  export function new_invoice(params: unknown): Promise<unknown>;
  export function send_payment(params: unknown): Promise<unknown>;
  export function get_payment(params: unknown): Promise<unknown>;
  export function list_channels(params: unknown): Promise<unknown>;
  export function import_snapshot(bytes: Uint8Array): void;
  export function export_snapshot(): Uint8Array;
  export function take_dirty(): Uint8Array;
}

declare module "*.wasm" {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}
