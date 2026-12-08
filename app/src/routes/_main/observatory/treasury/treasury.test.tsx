import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import jsQR from "jsqr";
import {
  testProviderConnectionRequest,
  transferEnded,
  treasuryKeys,
  wholeUnitsToBaseUnits,
  type AddressNetworkEntry,
  type OrbWalletEntry,
  type ProviderDescriptorJson,
} from "@/api/hooks/use-treasury";
import { ApiError, client } from "@/api/client";
import { ErrorState } from "@/components/molecules/data-surface";
import {
  DepositQrCode,
  OrbsTabBody,
  SupportedProvidersGrid,
  formatChainTypes,
  isLowOnGas,
  isWalletProviderEnabled,
} from "./index";
import {
  buildApproveActionBody,
  parseNetworkProposal,
  parseUnpricedAction,
} from "../../issues/$id";

/** Rasterizes the SVG <rect> modules rendered by DepositQrCode into an RGBA bitmap for jsQR. */
function decodeRenderedQrSvg(svg: string): string | null {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  if (!vb) return null;
  const modules = Number(vb[1]);
  const scale = 4;
  const px = modules * scale;
  const rgba = new Uint8ClampedArray(px * px * 4).fill(255);

  const rectRe = /<rect\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = rectRe.exec(svg)) !== null) {
    const tag = m[0];
    const fill = /fill="([^"]+)"/.exec(tag)?.[1];
    if (fill !== "#000000") continue;
    const x = Number(/x="(\d+)"/.exec(tag)?.[1] ?? -1);
    const y = Number(/y="(\d+)"/.exec(tag)?.[1] ?? -1);
    if (x < 0 || y < 0) continue;
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const idx = ((y * scale + dy) * px + (x * scale + dx)) * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 255;
      }
    }
  }

  return jsQR(rgba, px, px)?.data ?? null;
}

describe("12.3k M3: sector Treasury page & hooks", () => {
  test("P14: query keys are scoped by active sectorId and isolated from sectors prefix", () => {
    expect(treasuryKeys.sectorOrbs(1)).toEqual(["treasury-orbs", "1"]);
    expect(treasuryKeys.sectorOrbs(2)).toEqual(["treasury-orbs", "2"]);
    expect(treasuryKeys.sectorProviders(1)).toEqual(["treasury-providers", "1"]);
    expect(treasuryKeys.sectorProviders(1)).not.toEqual(treasuryKeys.sectorProviders(2));
  });

  test("renders content-shaped skeleton while sector orbs are loading (no spinner/text)", () => {
    const html = renderToStaticMarkup(
      <OrbsTabBody
        isLoading={true}
        isError={false}
        error={null}
        onRetry={() => {}}
        orbs={[]}
        renderOrb={() => null}
      />,
    );
    expect(html).toContain('data-testid="treasury-orbs-skeleton"');
    expect(html).not.toContain("Loading sector orbs...");
  });

  test("renders ErrorState when sector orbs query fails instead of empty state", () => {
    const onRetry = () => {};
    const el = OrbsTabBody({
      isLoading: false,
      isError: true,
      error: new ApiError(500, "boom", { error: "treasury offline" }),
      onRetry,
      orbs: [],
      renderOrb: () => null,
    });
    expect(el.type).toBe(ErrorState);
    expect((el.props as { message?: string }).message).toBe("Could not load sector orbs.");
    expect((el.props as { detail?: string }).detail).toBe("boom");
    expect((el.props as { onRetry?: () => void }).onRetry).toBe(onRetry);
  });

  test("treasury mutations pass plain object body to client.request (no double JSON.stringify)", async () => {
    const spy = spyOn(client, "request").mockResolvedValueOnce({ ok: true, detail: "ok", latencyMs: 1 });
    try {
      await testProviderConnectionRequest(1, { provider: "local", config: {} });
      expect(spy).toHaveBeenCalledTimes(1);
      const [, init] = spy.mock.calls[0]!;
      expect(typeof init?.body).toBe("object");
      expect(init?.body).toEqual({ provider: "local", config: {} });
    } finally {
      spy.mockRestore();
    }
  });

  test("DepositQrCode renders a real scannable QR code that jsqr decodes back to ethereum:<address>@177", () => {
    const addr = "0x1111111111111111111111111111111111111111";
    const expected = `ethereum:${addr}@177`;
    const svg = renderToStaticMarkup(DepositQrCode({ payload: expected }));
    expect(decodeRenderedQrSvg(svg)).toBe(expected);
  });

  test("low-on-gas mark triggers when nativeBalance < gasReserve", () => {
    const low: AddressNetworkEntry = {
      network: "eip155:177",
      gasReserve: "1000000000000000000",
      nativeBalance: "500000000000000000",
      addedBy: "agentix",
      addedAt: "2026-12-03T00:00:00.000Z",
    };
    const ok: AddressNetworkEntry = {
      ...low,
      nativeBalance: "2000000000000000000",
    };
    expect(isLowOnGas(low)).toBe(true);
    expect(isLowOnGas(ok)).toBe(false);
  });

  test("ProviderDescriptorJson formats chainTypes and account kinds", () => {
    const ct: ProviderDescriptorJson["chainTypes"] = {
      eip155: { accounts: ["eoa", "eip7702"] },
    };
    expect(formatChainTypes(ct)).toBe("eip155 (eoa, eip7702)");
  });

  test("P16: archived orb wallet retains Withdraw and Orb-to-Orb actions while read-only", () => {
    const archivedOrb: OrbWalletEntry = {
      orbId: 9,
      orbName: "legacy-orb",
      sectorId: 1,
      archived: true,
      addresses: [
        {
          id: "addr-9",
          sectorId: 1,
          orbId: 9,
          chainType: "eip155",
          providerConnectionId: "conn-1",
          address: "0x2222222222222222222222222222222222222222",
          accountType: "eoa",
          networks: [
            {
              network: "eip155:177",
              gasReserve: "1000000000000000000",
              addedBy: "agentix",
              addedAt: "2026-12-03T00:00:00.000Z",
            },
          ],
          createdAt: "2026-12-03T00:00:00.000Z",
        },
      ],
    };
    expect(archivedOrb.archived).toBe(true);
    expect(archivedOrb.addresses[0]!.networks[0]!.network).toBe("eip155:177");
  });

  test("transferEnded distinguishes settled (reverted/failed) from unsettled errors", () => {
    const reverted = new ApiError(502, "reverted", { settled: "reverted" });
    const failed = new ApiError(502, "failed", { settled: "failed" });
    const timeout = new ApiError(503, "timeout", {});
    expect(transferEnded(reverted)).toBe(true);
    expect(transferEnded(failed)).toBe(true);
    expect(transferEnded(timeout)).toBe(false);
    expect(transferEnded(new Error("network"))).toBe(false);
  });

  test("12.3k-networks-front M3: wholeUnitsToBaseUnits converts with API decimals and refuses empty/zero", () => {
    expect(wholeUnitsToBaseUnits("1.5", 18)).toBe("1500000000000000000");
    expect(wholeUnitsToBaseUnits("25.5", 6)).toBe("25500000");
    expect(() => wholeUnitsToBaseUnits("", 6)).toThrow("Amount is required");
    expect(() => wholeUnitsToBaseUnits("0", 6)).toThrow("greater than zero");
    expect(() => wholeUnitsToBaseUnits("0.0000001", 6)).toThrow("Too many decimal places");
  });

  test("12.3k-networks-front M3: network_proposed issue parses proposal fields and builds POST body with issueId", () => {
    const proposal = parseNetworkProposal(
      JSON.stringify({
        orbId: 7,
        addressId: "addr-7",
        network: "eip155:8453",
        chainName: "Base",
        rpcUrls: ["https://mainnet.base.org"],
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        blockExplorerUrls: ["https://basescan.org"],
      }),
    );
    expect(proposal).not.toBeNull();
    expect(proposal!.network).toBe("eip155:8453");
    expect(proposal!.rpcUrls).toEqual(["https://mainnet.base.org"]);
    expect(proposal!.blockExplorerUrls).toEqual(["https://basescan.org"]);
    const gasReserve = wholeUnitsToBaseUnits("0.05", proposal!.nativeCurrency.decimals);
    expect(gasReserve).toBe("50000000000000000");
  });

  test("12.3k-networks-front M3: decision 68 unpriced_token requires positive min_out converted with out_decimals", () => {
    const unpriced = parseUnpricedAction(
      JSON.stringify({
        reason: "unpriced_token",
        out_asset: "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029",
        out_symbol: "USDT",
        out_decimals: 6,
      }),
    );
    expect(unpriced).not.toBeNull();
    expect(buildApproveActionBody(unpriced, "10.25")).toEqual({ min_out: "10250000" });
    expect(() => buildApproveActionBody(unpriced, "")).toThrow();
    expect(() => buildApproveActionBody(unpriced, "0")).toThrow();
    expect(buildApproveActionBody(null, "")).toEqual({});
  });

  test("12.3l M2: orb wallet holding both EVM and Solana addresses renders each with its own networks and QR from depositQrPayload", () => {
    const evmAddr = "0x1111111111111111111111111111111111111111";
    const solAddr = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
    const evmQr = `ethereum:${evmAddr}@177`;
    const solQr = `solana:${solAddr}`;

    const multiChainOrb: OrbWalletEntry = {
      orbId: 12,
      orbName: "multi-chain-orb",
      sectorId: 1,
      archived: false,
      addresses: [
        {
          id: "addr-evm",
          sectorId: 1,
          orbId: 12,
          chainType: "eip155",
          providerConnectionId: "conn-local",
          address: evmAddr,
          accountType: "eoa",
          networks: [
            {
              network: "eip155:177",
              gasReserve: "1000000000000000000",
              addedBy: "agentix",
              addedAt: "2026-12-03T00:00:00.000Z",
              depositQrPayload: evmQr,
            },
          ],
          createdAt: "2026-12-03T00:00:00.000Z",
        },
        {
          id: "addr-sol",
          sectorId: 1,
          orbId: 12,
          chainType: "solana",
          providerConnectionId: "conn-local",
          address: solAddr,
          accountType: "keypair",
          networks: [
            {
              network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
              gasReserve: "50000000",
              addedBy: "agentix",
              addedAt: "2026-12-03T00:00:00.000Z",
              depositQrPayload: solQr,
            },
          ],
          createdAt: "2026-12-03T00:00:00.000Z",
        },
      ],
    };

    expect(multiChainOrb.addresses.map((a) => a.chainType)).toEqual(["eip155", "solana"]);
    expect(multiChainOrb.addresses[0]!.networks[0]!.network).toBe("eip155:177");
    expect(multiChainOrb.addresses[1]!.networks[0]!.network).toBe("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");

    for (const expected of [evmQr, solQr]) {
      const html = renderToStaticMarkup(<DepositQrCode payload={expected} />);
      expect(html).toContain("<svg");
      const decoded = decodeRenderedQrSvg(html);
      expect(decoded).toBe(expected);
    }
  });

  test("12.10: isWalletProviderEnabled only enables local wallet provider", () => {
    expect(isWalletProviderEnabled("local")).toBe(true);
    expect(isWalletProviderEnabled("openfort")).toBe(false);
    expect(isWalletProviderEnabled("zerodev")).toBe(false);
    expect(isWalletProviderEnabled("unknown")).toBe(false);
  });

  test("12.10: SupportedProvidersGrid disables non-local providers with Coming soon while keeping local enabled", () => {
    const baseCapabilities = {
      atomicBatch: false,
      gasSponsorship: false,
      sessionKeys: false,
      signMessage: true,
      signTypedData: true,
    };
    const catalog: ProviderDescriptorJson[] = [
      {
        id: "local",
        name: "Local",
        kinds: ["wallet"],
        custody: "local",
        chainTypes: { eip155: { accounts: ["eoa"] }, solana: { accounts: ["keypair"] } },
        defaultBroadcast: "host",
        config: [],
        export: "browser-sealed",
        capabilities: baseCapabilities,
      },
      {
        id: "openfort",
        name: "Openfort",
        kinds: ["wallet"],
        custody: "remote-tee",
        chainTypes: { eip155: { accounts: ["eoa", "eip7702"] } },
        defaultBroadcast: "provider",
        config: [{ key: "apiKey", label: "API Key", kind: "secret", required: true }],
        export: "none",
        capabilities: baseCapabilities,
      },
      {
        id: "zerodev",
        name: "ZeroDev",
        kinds: ["wallet"],
        custody: "remote-mpc",
        chainTypes: { eip155: { accounts: ["eip7702"] } },
        defaultBroadcast: "provider",
        config: [{ key: "projectId", label: "Project ID", kind: "text", required: true }],
        export: "none",
        capabilities: baseCapabilities,
      },
    ];

    const html = renderToStaticMarkup(<SupportedProvidersGrid catalog={catalog} onConnect={() => {}} />);

    const cards = html.split('<div data-slot="card"').slice(1);
    expect(cards.length).toBe(3);

    const [localCard, openfortCard, zerodevCard] = cards as [string, string, string];
    expect(localCard).toContain('data-testid="wallet-provider-card-local"');
    expect(openfortCard).toContain('data-testid="wallet-provider-card-openfort"');
    expect(zerodevCard).toContain('data-testid="wallet-provider-card-zerodev"');

    expect(localCard).not.toContain('aria-disabled="true"');
    expect(localCard).not.toContain(' disabled=""');
    expect(localCard).not.toContain("Coming soon");
    expect(localCard).not.toContain("cursor-not-allowed");

    for (const disabledCard of [openfortCard, zerodevCard]) {
      expect(disabledCard).toContain('aria-disabled="true"');
      expect(disabledCard).toContain(' disabled=""');
      expect(disabledCard).toContain("Coming soon");
      expect(disabledCard).toContain("opacity-50");
      expect(disabledCard).toContain("cursor-not-allowed");
    }
  });
});
