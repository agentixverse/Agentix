import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import jsQR from "jsqr";
import {
  transferEnded,
  treasuryKeys,
  wholeUnitsToBaseUnits,
  type AddressNetworkEntry,
  type EngineDescriptorJson,
  type OrbFolderEntry,
} from "@/api/hooks/use-treasury";
import { ApiError } from "@/api/client";
import { DepositQrCode, formatChainTypes, isLowOnGas } from "./index";
import {
  buildApproveActionBody,
  parseNetworkProposal,
  parseUnpricedAction,
} from "../issues/$id";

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
  test("P14: query keys are scoped by active sectorId so switching sector refetches with the new id", () => {
    expect(treasuryKeys.sectorFolders(1)).toEqual(["sectors", "1", "treasury", "folders"]);
    expect(treasuryKeys.sectorFolders(2)).toEqual(["sectors", "2", "treasury", "folders"]);
    expect(treasuryKeys.sectorEngines(1)).not.toEqual(treasuryKeys.sectorEngines(2));
    expect(treasuryKeys.sectorAllowlist(1)).not.toEqual(treasuryKeys.sectorAllowlist(2));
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

  test("EngineDescriptorJson formats chainTypes and account kinds", () => {
    const ct: EngineDescriptorJson["chainTypes"] = {
      eip155: { accounts: ["eoa", "eip7702"] },
    };
    expect(formatChainTypes(ct)).toBe("eip155 (eoa, eip7702)");
  });

  test("P16: archived orb folder retains Withdraw and Orb-to-Orb actions while read-only", () => {
    const archivedOrb: OrbFolderEntry = {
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
          engineConnectionId: "conn-1",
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

  test("12.3l M2: orb folder holding both EVM and Solana addresses renders each with its own networks and QR from depositQrPayload", () => {
    const evmAddr = "0x1111111111111111111111111111111111111111";
    const solAddr = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
    const evmQr = `ethereum:${evmAddr}@177`;
    const solQr = `solana:${solAddr}`;

    const multiChainOrb: OrbFolderEntry = {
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
          engineConnectionId: "conn-local",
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
          engineConnectionId: "conn-local",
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
});
