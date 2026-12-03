import { describe, expect, test } from "bun:test";
import type { Call, Hex } from "../src/engine";
import {
  chainTypeOf,
  encodeAssertAllowanceZeroCall,
  encodeAssertMinDeltaCall,
  encodeErc20Approve,
  encodeSnapshotCall,
  evm,
  WalletSignRefused,
  type SwapLimits,
} from "../src/chain-types";

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const CHECK: Hex = "0x4444444444444444444444444444444444444444";
const EVIL: Hex = "0x9999999999999999999999999999999999999999";

const LIMITS: SwapLimits = {
  inAsset: TOKEN_IN,
  outAsset: TOKEN_OUT,
  maxIn: 1_000n,
  minOut: 500n,
};

const ALLOWED: readonly Hex[] = [ROUTER, TOKEN_IN, TOKEN_OUT];

function expectRefused(fn: () => void, code: string) {
  let caught: unknown = null;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(WalletSignRefused);
  expect((caught as WalletSignRefused).code).toBe(code);
}

describe("chain-types/evm", () => {
  test("parseAddress & formatAddress: rejects bad hex and EIP-55 checksums lowercase input", () => {
    expect(() => evm.parseAddress("not-an-address")).toThrow();
    expect(() => evm.parseAddress("0x1234")).toThrow();
    expect(() => evm.parseAddress("0x" + "g".repeat(40))).toThrow();

    const lower = "0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029";
    const checksummed = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    expect(evm.parseAddress(lower)).toBe(checksummed);
    expect(evm.formatAddress(lower)).toBe(checksummed);
  });

  test("assetOf & assetName: round-trip native and erc20 in host spelling", () => {
    const native = evm.assetOf("native:eip155:177");
    expect(native).toEqual({ network: "eip155:177", kind: "native" });
    expect(evm.assetName(native!)).toBe("native:eip155:177");

    // Case-insensitive prefix
    expect(evm.assetOf("NATIVE:eip155:177")).toEqual({ network: "eip155:177", kind: "native" });

    // Lowercase ERC-20 address normalizes to EIP-55 checksum
    const lowerUsdt = "0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029";
    const checksumUsdt = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const token = evm.assetOf(`erc20:eip155:177:${lowerUsdt}`);
    expect(token).toEqual({ network: "eip155:177", kind: "token", address: checksumUsdt });
    expect(evm.assetName(token!)).toBe(`erc20:eip155:177:${checksumUsdt}`);

    // Zero address resolves to native
    expect(evm.assetOf("erc20:eip155:177:0x0000000000000000000000000000000000000000")).toEqual({
      network: "eip155:177",
      kind: "native",
    });

    // Non-eip155 namespace returns null
    expect(evm.assetOf("native:solana:mainnet")).toBeNull();
    expect(evm.assetOf("spl:solana:mainnet:So11111111111111111111111111111111111111112")).toBeNull();
  });

  test("check() enforces sign.contracts, batch-only approvals, and max_in", () => {
    const swapCall: Call = { to: ROUTER, data: "0xdeadbeef", value: 0n };
    const approveCall: Call = { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000n), value: 0n };

    // Valid batch
    const checked = evm.check({ payload: [approveCall, swapCall], limits: LIMITS, allowedContracts: ALLOWED });
    expect(checked.payload).toHaveLength(2);

    // Unallowed target
    expectRefused(
      () => evm.check({ payload: [{ to: EVIL, data: "0x", value: 0n }], limits: LIMITS, allowedContracts: ALLOWED }),
      "contract_not_allowed",
    );

    // Unallowed approval spender
    expectRefused(
      () =>
        evm.check({
          payload: [{ to: TOKEN_IN, data: encodeErc20Approve(EVIL, 100n), value: 0n }, swapCall],
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "spender_not_allowed",
    );

    // Standalone approve
    expectRefused(
      () => evm.check({ payload: [approveCall], limits: LIMITS, allowedContracts: ALLOWED }),
      "standalone_approve",
    );

    // Approval exceeds max_in
    expectRefused(
      () =>
        evm.check({
          payload: [{ to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_001n), value: 0n }, swapCall],
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "approval_exceeds_max_in",
    );
  });

  test("guard() wraps calls with snapshot, approve(0), assertAllowanceZero, and assertMinDelta", () => {
    const approveCall: Call = { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000n), value: 0n };
    const swapCall: Call = { to: ROUTER, data: "0xdeadbeef", value: 0n };
    const checked = evm.check({ payload: [approveCall, swapCall], limits: LIMITS, allowedContracts: ALLOWED });

    const wrapped = evm.guard({
      payload: [approveCall, swapCall],
      limits: LIMITS,
      checked,
      settings: { checkContract: CHECK },
    });

    expect(wrapped).toEqual([
      { to: CHECK, data: encodeSnapshotCall(TOKEN_OUT), value: 0n },
      approveCall,
      swapCall,
      { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 0n), value: 0n },
      { to: CHECK, data: encodeAssertAllowanceZeroCall(TOKEN_IN, ROUTER), value: 0n },
      { to: CHECK, data: encodeAssertMinDeltaCall(TOKEN_OUT, 500n), value: 0n },
    ]);
  });

  test("verify() enforces outflows, inflows, and approval events", () => {
    // Valid simulation
    evm.verify({
      sim: {
        ok: true,
        outflows: { [TOKEN_IN]: 1_000n },
        inflows: { [TOKEN_OUT]: 500n },
        approvals: [{ token: TOKEN_IN, spender: ROUTER, amount: 1_000n, kind: "Approval" }],
      },
      limits: LIMITS,
      allowedContracts: ALLOWED,
    });

    // Unexpected outflow
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [EVIL]: 1n }, inflows: { [TOKEN_OUT]: 500n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "unexpected_outflow",
    );

    // Outflow exceeds max_in
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [TOKEN_IN]: 1_001n }, inflows: { [TOKEN_OUT]: 500n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "outflow_exceeds_max_in",
    );

    // Unexpected inflow
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [TOKEN_IN]: 1_000n }, inflows: { [EVIL]: 1n, [TOKEN_OUT]: 500n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "unexpected_inflow",
    );

    // Inflow below min_out
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [TOKEN_IN]: 1_000n }, inflows: { [TOKEN_OUT]: 499n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "inflow_below_min_out",
    );

    // Unallowed approval event
    expectRefused(
      () =>
        evm.verify({
          sim: {
            ok: true,
            outflows: { [TOKEN_IN]: 1_000n },
            inflows: { [TOKEN_OUT]: 500n },
            approvals: [{ token: TOKEN_IN, spender: EVIL, amount: 100n, kind: "Approval" }],
          },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "approval_event_unallowed",
    );

    // Approval event exceeds max_in
    expectRefused(
      () =>
        evm.verify({
          sim: {
            ok: true,
            outflows: { [TOKEN_IN]: 1_000n },
            inflows: { [TOKEN_OUT]: 500n },
            approvals: [{ token: TOKEN_IN, spender: ROUTER, amount: 1_001n, kind: "Approval" }],
          },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "approval_event_exceeds_max_in",
    );

    expect(chainTypeOf("eip155:177")).toBe(evm);
  });
});
