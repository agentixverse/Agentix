// The composer's module imports nothing: workerd gives it no imports, and none may be stubbed (build plan
// 6.3c). Run after each build by `build:composer`, so a dependency bump that brings one in fails the build.
import { readFileSync } from "node:fs";
const path = process.argv[2] ?? "dist/composer.wasm";
const imports = WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(path)));
if (imports.length > 0) {
  console.error(`${path} imports ${imports.length}: ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`);
  process.exit(1);
}
console.log(`${path} imports nothing`);
