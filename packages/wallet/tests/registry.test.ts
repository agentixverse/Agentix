import { describe, expect, test } from "bun:test";
import {
  ProviderRegistry,
  descriptorToJson,
  type ProviderDescriptor,
  type ProviderPlugin,
} from "../src/index";

function makeStubPlugin(id: string): ProviderPlugin {
  const descriptor: ProviderDescriptor = {
    id,
    name: `Engine ${id}`,
    kinds: ["wallet"],
    chainTypes: { eip155: { accounts: ["eoa"] } },
    custody: "local",
    export: "passphrase",
    config: [
      {
        key: "label",
        label: "Label",
        required: true,
        kind: "text",
      },
    ],
    broadcastByChain: () => "host",
    capabilities: {
      atomicBatch: false,
      gasSponsorship: false,
      sessionKeys: false,
      signMessage: true,
      signTypedData: true,
    },
  };

  return {
    descriptor,
    connect: () => {
      throw new Error("not implemented in stub");
    },
  };
}

describe("ProviderRegistry", () => {
  test("registers, retrieves, and lists engines as serializable JSON", () => {
    const registry = new ProviderRegistry();
    const plugin = makeStubPlugin("stub-a");
    registry.register(plugin);

    expect(registry.get("stub-a")).toBe(plugin);
    expect(registry.get("missing")).toBeUndefined();
    expect(registry.list()).toHaveLength(1);

    const json = registry.listJson();
    expect(json).toHaveLength(1);
    expect(json[0]?.id).toBe("stub-a");
    expect(json[0]?.defaultBroadcast).toBe("host");
    // Must be JSON-serializable (no functions)
    const roundTrip = JSON.parse(JSON.stringify(json));
    expect(roundTrip[0].id).toBe("stub-a");
    expect(roundTrip[0].broadcastByChain).toBeUndefined();
  });

  test("descriptorToJson converts broadcastByChain into defaultBroadcast", () => {
    const plugin = makeStubPlugin("stub-b");
    const json = descriptorToJson(plugin.descriptor, "eip155:177");
    expect(json.defaultBroadcast).toBe("host");
    expect(json.capabilities.signMessage).toBe(true);
  });

  test("rejects duplicate engine registration", () => {
    const registry = new ProviderRegistry();
    registry.register(makeStubPlugin("dup"));
    expect(() => registry.register(makeStubPlugin("dup"))).toThrow(/already registered/i);
  });
});
