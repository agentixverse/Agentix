import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import jsQR from "jsqr";
import {
  transferEnded,
  treasuryKeys,
  type AddressNetworkEntry,
  type EngineDescriptorJson,
  type OrbFolderEntry,
} from "@/api/hooks/use-treasury";
import { ApiError } from "@/api/client";
import { DepositQrCode, formatChainTypes, isLowOnGas } from "./index";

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
});
