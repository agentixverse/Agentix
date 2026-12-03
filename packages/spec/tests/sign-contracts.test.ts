// proves: threads/capabilities/sign.5
import { describe, expect, test } from "bun:test";
import { Capabilities } from "../index";

function validateSignContracts(cap: { sign?: { chains: string[]; standards: string[]; contracts?: string[] } }): string[] {
  const parsed = Capabilities.safeParse(cap);
  if (!parsed.success) return parsed.error.issues.map((i) => i.message);
  const sign = parsed.data.sign;
  if (!sign?.contracts?.length) return [];
  const chains = new Set(sign.chains);
  const errors: string[] = [];
  for (const contract of sign.contracts) {
    const parts = contract.split(":");
    const chain = `${parts[0]}:${parts[1]}`;
    if (!chains.has(chain)) {
      errors.push(`sign.contracts entry ${contract} names chain ${chain}, which is not in sign.chains`);
    }
  }
  return errors;
}

describe("sign.contracts schema and chain-prefix rule", () => {
  test("accepts valid CAIP-10 contracts on declared sign.chains", () => {
    const cap = {
      sign: {
        chains: ["eip155:177", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
        standards: ["eip1559", "solana"],
        contracts: [
          "eip155:177:0x1111111111111111111111111111111111111111",
          "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
        ],
      },
    };
    const parsed = Capabilities.safeParse(cap);
    expect(parsed.success).toBe(true);
    expect(validateSignContracts(cap)).toEqual([]);
  });

  test("refuses malformed CAIP-10 contract strings at schema level", () => {
    const bad = {
      sign: {
        chains: ["eip155:177"],
        standards: ["eip1559"],
        contracts: ["0x1111111111111111111111111111111111111111"],
      },
    };
    expect(Capabilities.safeParse(bad).success).toBe(false);
  });

  test("refuses a sign.contracts entry whose chain prefix is not in sign.chains", () => {
    const cap = {
      sign: {
        chains: ["eip155:177"],
        standards: ["eip1559"],
        contracts: ["eip155:1:0x1111111111111111111111111111111111111111"],
      },
    };
    const errors = validateSignContracts(cap);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("eip155:1");
  });
});
