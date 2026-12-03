import {
  descriptorToJson,
  type Caip2,
  type EngineDescriptorJson,
  type EnginePlugin,
} from "../engine";
import { localEnginePlugin } from "./local";
import { openfortEnginePlugin } from "./openfort";
import { zerodevEnginePlugin } from "./zerodev";

export { localEnginePlugin, LOCAL_ENGINE_DESCRIPTOR, encryptLocalPrivateKey, decryptLocalExportedKey } from "./local";
export { openfortEnginePlugin, OPENFORT_ENGINE_DESCRIPTOR, DEFAULT_OPENFORT_BASE_URL } from "./openfort";
export { zerodevEnginePlugin, ZERODEV_ENGINE_DESCRIPTOR, ENTRY_POINT_V07_ADDRESS } from "./zerodev";

export class EngineRegistry {
  private readonly plugins = new Map<string, EnginePlugin>();

  register(plugin: EnginePlugin): this {
    const id = plugin.descriptor.id;
    if (this.plugins.has(id)) {
      throw new Error(`Engine "${id}" is already registered`);
    }
    this.plugins.set(id, plugin);
    return this;
  }

  get(id: string): EnginePlugin | undefined {
    return this.plugins.get(id);
  }

  list(): EnginePlugin[] {
    return [...this.plugins.values()];
  }

  listJson(sampleChain: Caip2 = "eip155:177"): EngineDescriptorJson[] {
    return this.list().map((p) => descriptorToJson(p.descriptor, sampleChain));
  }
}

export const defaultEngineRegistry = new EngineRegistry()
  .register(openfortEnginePlugin)
  .register(localEnginePlugin)
  .register(zerodevEnginePlugin);
