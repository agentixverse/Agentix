import { describe, expect, test } from "bun:test";
import {
  getDataThreadCredentialFields,
  isDataThreadWithCredentials,
  instanceSecretsKey,
  instanceSecretsUrl,
  instanceSecretUrl,
} from "./use-thread-registry";

describe("instance secrets hooks & data-thread credential detection", () => {
  test("URL builders match host /instances/:id/secrets contract and URL-encode secret name", () => {
    expect(instanceSecretsUrl(42)).toBe("/instances/42/secrets");
    expect(instanceSecretUrl(42, "api_key")).toBe("/instances/42/secrets/api_key");
    expect(instanceSecretUrl(7, "key/with space")).toBe(
      "/instances/7/secrets/key%2Fwith%20space",
    );
  });

  test("query key scopes by instanceId", () => {
    expect(instanceSecretsKey(1)).toEqual(["instance-secrets", 1]);
    expect(instanceSecretsKey(2)).not.toEqual(instanceSecretsKey(1));
  });

  test("isDataThreadWithCredentials detects data threads with credentials or secrets permission and excludes network threads", () => {
    expect(
      isDataThreadWithCredentials({
        kind: "data",
        capabilities: { credentials: { fields: [{ name: "api_key", label: "API Key" }] } },
        permissions: [],
      }),
    ).toBe(true);

    expect(
      isDataThreadWithCredentials({
        kind: "data",
        capabilities: {},
        permissions: ["secrets", "network"],
      }),
    ).toBe(true);

    expect(
      isDataThreadWithCredentials({
        kind: "data",
        capabilities: {},
        permissions: ["network"],
      }),
    ).toBe(false);

    // Network threads keep their credentials on their Orb page
    expect(
      isDataThreadWithCredentials({
        kind: "network",
        capabilities: { credentials: { fields: [{ name: "api_key", label: "API Key" }] } },
        permissions: ["secrets"],
      }),
    ).toBe(false);

    expect(
      isDataThreadWithCredentials({
        kind: "data",
        network: { id: "binance" },
        capabilities: { credentials: {} },
        permissions: ["secrets"],
      }),
    ).toBe(false);
  });

  test("getDataThreadCredentialFields extracts valid fields and skips malformed entries", () => {
    expect(
      getDataThreadCredentialFields({
        capabilities: {
          credentials: {
            fields: [
              { name: "api_key", label: "API Key", placeholder: "Paste your key" },
              { name: "api_secret", label: "API Secret" },
              { name: "", label: "Invalid empty name" },
              { label: "Missing name" },
            ],
          },
        },
      }),
    ).toEqual([
      { name: "api_key", label: "API Key", placeholder: "Paste your key" },
      { name: "api_secret", label: "API Secret" },
    ]);

    expect(getDataThreadCredentialFields({ capabilities: {} })).toEqual([]);
  });
});
