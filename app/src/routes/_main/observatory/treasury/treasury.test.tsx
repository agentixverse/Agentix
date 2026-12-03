import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  decryptBrowserSealedPayload,
  generateBrowserSealKeypair,
  type AllowlistEntry,
  type EngineDescriptorJson,
  type TreasuryOrbAccount,
  type TreasuryWalletDetail,
} from "@/api/hooks/use-treasury";
import {
  AddressQrSvg,
  AllowedAddressesSection,
  formatAllowlistCoolingOff,
  isAllowlistEntryMature,
  OrbRow,
  resolveBackupAccountOptions,
  WithdrawForm,
} from "./$walletId";
import { computeFormatBitsM, computeReedSolomonEc, encodeQrMatrix } from "@/utils/qr";
import {
  buildConfigPayload,
  CreateWalletForm,
  DynamicEngineConfigFields,
} from "./index";

const MOCK_ZERODEV_ENGINE: EngineDescriptorJson = {
  id: "zerodev",
  name: "ZeroDev Kernel",
  kinds: ["wallet"],
  families: ["eip155"],
  chains: ["eip155:177", "eip155:133"],
  custody: "remote-mpc",
  account: "smart-4337",
  export: "browser-sealed",
  defaultBroadcast: "engine",
  config: [
    {
      key: "projectId",
      label: "ZeroDev Project ID",
      help: "Found in your ZeroDev dashboard",
      required: true,
      kind: "text",
      placeholder: "proj_123",
    },
    {
      key: "bundlerApiKey",
      label: "Bundler Secret Key",
      required: true,
      kind: "secret",
      placeholder: "zd_live_...",
    },
    {
      key: "paymasterUrl",
      label: "Paymaster URL",
      required: false,
      kind: "url",
      placeholder: "https://rpc.zerodev.app/paymaster",
    },
    {
      key: "kernelVersion",
      label: "Kernel Version",
      required: true,
      kind: "select",
      options: [
        { value: "v3.1", label: "Kernel v3.1" },
        { value: "v3.2", label: "Kernel v3.2" },
      ],
    },
    {
      key: "enabledChains",
      label: "Enabled Chains",
      required: true,
      kind: "chains",
      placeholder: "eip155:177, eip155:133",
    },
  ],
  capabilities: {
    atomicBatch: true,
    gasSponsorship: true,
    sessionKeys: true,
    signMessage: true,
    signTypedData: true,
  },
};

describe("Treasury CreateWalletForm dynamic engine fields", () => {
  test("renders 100% of fields from an arbitrary mock zerodev EngineDescriptorJson.config", () => {
    const html = renderToStaticMarkup(
      <CreateWalletForm
        engines={[MOCK_ZERODEV_ENGINE]}
        onTest={() => {}}
        onSubmit={() => {}}
        isTesting={false}
        isSaving={false}
        testResult={null}
        errorMessage={null}
        onCancel={() => {}}
      />
    );

    // Engine selector shows the mock engine
    expect(html).toContain("ZeroDev Kernel");
    expect(html).toContain("Remote MPC");

    // Every config field label, name, and input type is rendered dynamically
    expect(html).toContain("ZeroDev Project ID");
    expect(html).toContain('name="projectId"');
    expect(html).toContain("Bundler Secret Key");
    expect(html).toContain('type="password"');
    expect(html).toContain('name="bundlerApiKey"');
    expect(html).toContain("Paymaster URL");
    expect(html).toContain('type="url"');
    expect(html).toContain("Kernel Version");
    expect(html).toContain("Kernel v3.1");
    expect(html).toContain("Kernel v3.2");
    expect(html).toContain("Enabled Chains");
    expect(html).toContain('name="enabledChains"');

    // Test connection button is present
    expect(html).toContain("Test connection");
  });

  test("renders empty-config message when an engine needs no config fields", () => {
    const html = renderToStaticMarkup(
      <DynamicEngineConfigFields fields={[]} values={{}} onChange={() => {}} />
    );
    expect(html).toContain("requires no additional configuration");
  });

  test("buildConfigPayload parses chains into string[] and preserves text/secret/url/select", () => {
    const payload = buildConfigPayload(MOCK_ZERODEV_ENGINE.config, {
      projectId: "proj_abc",
      bundlerApiKey: "zd_secret_1",
      paymasterUrl: "https://rpc.zerodev.app/paymaster",
      kernelVersion: "v3.2",
      enabledChains: "eip155:177, eip155:133",
    });

    expect(payload).toEqual({
      projectId: "proj_abc",
      bundlerApiKey: "zd_secret_1",
      paymasterUrl: "https://rpc.zerodev.app/paymaster",
      kernelVersion: "v3.2",
      enabledChains: ["eip155:177", "eip155:133"],
    });
  });
});

describe("Treasury 12.3h transfers & 24h allowlist UI", () => {
  const NOW = 1_700_000_000_000;
  const HOUR_MS = 3_600_000;

  const COOLING_OFF_ENTRY: AllowlistEntry = {
    chain: "eip155:177",
    address: "0x1111111111111111111111111111111111111111",
    label: "Fresh Ledger",
    addedAt: NOW - 2 * HOUR_MS,
    matureAt: NOW + 22 * HOUR_MS,
    mature: false,
  };

  const MATURE_ENTRY: AllowlistEntry = {
    chain: "eip155:177",
    address: "0x2222222222222222222222222222222222222222",
    label: "Cold Vault",
    addedAt: NOW - 30 * HOUR_MS,
    matureAt: NOW - 6 * HOUR_MS,
    mature: true,
  };

  test("allowlist entry added < 24h ago shows cooling-off status and cannot be selected for immediate withdrawal, while mature entry is selectable", () => {
    expect(isAllowlistEntryMature(COOLING_OFF_ENTRY, NOW)).toBe(false);
    expect(formatAllowlistCoolingOff(COOLING_OFF_ENTRY, NOW)).toBe("Cooling off — ready in 22h 0m");
    expect(isAllowlistEntryMature(MATURE_ENTRY, NOW)).toBe(true);
    expect(formatAllowlistCoolingOff(MATURE_ENTRY, NOW)).toBe("Ready");

    const sectionHtml = renderToStaticMarkup(
      <AllowedAddressesSection
        entries={[COOLING_OFF_ENTRY, MATURE_ENTRY]}
        chains={["eip155:177"]}
        now={NOW}
        onAdd={() => {}}
        onRemove={() => {}}
        isAdding={false}
        isRemoving={false}
        errorMessage={null}
      />
    );

    expect(sectionHtml).toContain("Fresh Ledger");
    expect(sectionHtml).toContain("Cooling off — ready in 22h 0m");
    expect(sectionHtml).toContain("Cold Vault");
    expect(sectionHtml).toContain("Ready");

    const withdrawHtml = renderToStaticMarkup(
      <WithdrawForm
        entries={[COOLING_OFF_ENTRY, MATURE_ENTRY]}
        chains={["eip155:177"]}
        orbs={[]}
        now={NOW}
        onSubmit={() => {}}
        onCancel={() => {}}
        isPending={false}
        errorMessage={null}
        result={null}
      />
    );

    // Cooling-off entry option must be disabled in the withdrawal selector
    expect(withdrawHtml).toContain(
      `<option value="${COOLING_OFF_ENTRY.address}" disabled="">Fresh Ledger (${COOLING_OFF_ENTRY.address}) — Cooling off — ready in 22h 0m</option>`
    );
    // Mature entry option must be selectable (not disabled)
    expect(withdrawHtml).toContain(
      `<option value="${MATURE_ENTRY.address}" selected="">Cold Vault (${MATURE_ENTRY.address}) — Ready</option>`
    );
  });

  test("archived orb row keeps its Sweep action enabled while hiding Fund", () => {
    const archivedOrb: TreasuryOrbAccount = {
      id: "acc-archived-1",
      orbId: "42",
      orbName: "Retired HSK Orb",
      sectorName: "DeFi",
      family: "eip155",
      address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      accountType: "eoa",
      gasReserve: "0.05 HSK",
      balance: "12.5 HSK",
      archived: true,
    };

    const html = renderToStaticMarkup(
      <OrbRow orb={archivedOrb} onFund={() => {}} onSweep={() => {}} />
    );

    expect(html).toContain("Retired HSK Orb");
    expect(html).toContain("Archived");
    expect(html).toContain("Sweep");
    expect(html).not.toContain(">Fund<");
    // Sweep button must NOT be disabled on archived orbs
    expect(html).not.toContain('disabled=""');
  });

  test("AddressQrSvg renders a real ISO/IEC 18004 QR code with valid Reed-Solomon EC and 4-module quiet zone", () => {
    // ISO/IEC 18004 Annex I EC check
    const isoData = new Uint8Array([0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11]);
    expect([...computeReedSolomonEc(isoData, 10)]).toEqual([165, 36, 212, 193, 237, 54, 199, 135, 44, 85]);
    expect(computeFormatBitsM(0)).toBe(0x5412);

    const addr = "0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B";
    const qr = encodeQrMatrix(addr);
    expect(qr.version).toBe(3);
    expect(qr.size).toBe(29);
    // 7x7 finder corners are dark at (0,0), (0,size-1), (size-1,0) and fixed dark module at (4*v+9, 8)
    expect(qr.modules[0]![0]).toBe(true);
    expect(qr.modules[0]![qr.size - 1]).toBe(true);
    expect(qr.modules[qr.size - 1]![0]).toBe(true);
    expect(qr.modules[4 * qr.version + 9]![8]).toBe(true);

    const svg = renderToStaticMarkup(<AddressQrSvg address={addr} />);
    expect(svg).toContain('viewBox="0 0 37 37"'); // 29 + 4*2 quiet zone
    expect(svg).toContain('data-qr-version="3"');
    expect(svg).toContain('shape-rendering="crispEdges"');
  });

  test("4096-bit RSA-OAEP browser seal decrypts raw 32-byte Openfort key to 0x<hex> and backup uses internal accountId", async () => {
    const { publicKeySpkiBase64, privateKey } = await generateBrowserSealKeypair();
    // Verify 4096-bit modulus length (SPKI DER for RSA-4096 is ~550 bytes -> >700 base64 chars, vs ~392 for 2048-bit)
    expect(publicKeySpkiBase64.length).toBeGreaterThan(700);
    const spkiBytes = Uint8Array.from(atob(publicKeySpkiBase64), (c) => c.charCodeAt(0));
    const pubKey = await crypto.subtle.importKey(
      "spki",
      spkiBytes,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    // Encrypt a raw 32-byte EVM private key (exact format Openfort TEE produces)
    const rawKey = new Uint8Array(32);
    for (let i = 0; i < 32; i++) rawKey[i] = i + 1;
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pubKey, rawKey));
    let bin = "";
    for (let i = 0; i < encrypted.length; i++) bin += String.fromCharCode(encrypted[i]!);
    const decrypted = await decryptBrowserSealedPayload(btoa(bin), privateKey);
    expect(decrypted).toBe("0x" + Array.from(rawKey, (b) => b.toString(16).padStart(2, "0")).join(""));

    // Verify backup account options always emit internal wallet_accounts.id (`wa_...`), never raw 0x addresses!
    const wallet: TreasuryWalletDetail = {
      id: "tw_1",
      kind: "wallet",
      name: "Main",
      engine: "openfort",
      custody: "remote-tee",
      export: "browser-sealed",
      health: { ok: true, detail: "ok" },
      totalUsd: null,
      chains: ["eip155:177"],
      addresses: [{ id: "wa_treasury_1", family: "eip155", address: "0x1111111111111111111111111111111111111111" }],
      orbCount: 1,
      createdAt: new Date().toISOString(),
      orbs: [
        {
          id: "wa_orb_1",
          orbId: "7",
          orbName: "HSK Orb",
          family: "eip155",
          address: "0x2222222222222222222222222222222222222222",
          accountType: "eip7702",
          gasReserve: "1000000000000000000",
          archived: false,
        },
      ],
    };
    const opts = resolveBackupAccountOptions(wallet);
    expect(opts.map((o) => o.accountId)).toEqual(["wa_treasury_1", "wa_orb_1"]);
  });
});

describe("Treasury transfer retries", () => {
  test("only a transfer the server says ended starts a new transferId on retry", async () => {
    const { transferEnded } = await import("@/api/hooks/use-treasury");
    const { ApiError } = await import("@/api/client");
    expect(transferEnded(new ApiError(503, "on-chain transfer reverted (0x…)", { error: "…", settled: "reverted" }))).toBe(true);
    expect(transferEnded(new ApiError(503, "on-chain transfer can't be sent", { error: "…", settled: "failed" }))).toBe(true);
    // A timeout or no answer may still land: keep the same transferId.
    expect(transferEnded(new ApiError(503, "timed out waiting for transaction receipt", { error: "…" }))).toBe(false);
    expect(transferEnded(new TypeError("Failed to fetch"))).toBe(false);
    expect(transferEnded(new ApiError(503, "x", { settled: "confirmed" }))).toBe(false);
  });
});
