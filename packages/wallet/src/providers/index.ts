import {
  descriptorToJson,
  type Caip2,
  type ProviderDescriptorJson,
  type ProviderPlugin,
} from "../provider";
import { localProviderPlugin } from "./local";
import { openfortProviderPlugin } from "./openfort";
import { zerodevProviderPlugin } from "./zerodev";

export { localProviderPlugin, LOCAL_PROVIDER_DESCRIPTOR, encryptLocalPrivateKey, decryptLocalExportedKey } from "./local";
export { openfortProviderPlugin, OPENFORT_PROVIDER_DESCRIPTOR, DEFAULT_OPENFORT_BASE_URL } from "./openfort";
export { zerodevProviderPlugin, ZERODEV_PROVIDER_DESCRIPTOR, ENTRY_POINT_V07_ADDRESS } from "./zerodev";

export class ProviderRegistry {
  private readonly plugins = new Map<string, ProviderPlugin>();

  register(plugin: ProviderPlugin): this {
    const id = plugin.descriptor.id;
    if (this.plugins.has(id)) {
      throw new Error(`Provider "${id}" is already registered`);
    }
    this.plugins.set(id, plugin);
    return this;
  }

  get(id: string): ProviderPlugin | undefined {
    return this.plugins.get(id);
  }

  list(): ProviderPlugin[] {
    return [...this.plugins.values()];
  }

  listJson(sampleChain: Caip2 = "eip155:177"): ProviderDescriptorJson[] {
    return this.list().map((p) => descriptorToJson(p.descriptor, sampleChain));
  }
}

export const defaultProviderRegistry = new ProviderRegistry()
  .register(openfortProviderPlugin)
  .register(localProviderPlugin)
  .register(zerodevProviderPlugin);
