// Programmable in-process Sandboxes double for Tier 2a tests (strictly in tests/fixtures/, never in src/).
export type FakeVenueOptions = {
  quote?: { bid: string; ask: string; as_of?: number; simulated?: boolean };
  instrument?: Record<string, unknown>;
  onCall?: (scope: unknown, tool: string, input: any) => Promise<any> | any;
  onAsk?: (scope: unknown, tool: string, input: any) => Promise<any> | any;
  statement?: () => Record<string, unknown>;
};

export const DEFAULT_ETH_INSTRUMENT = {
  assets: ["paper:eth", "paper:usdc"],
  display: "ETH/USDC",
  kind: "spot",
  base: "paper:eth",
  quote: "paper:usdc",
  qty_asset: "paper:eth",
  qty_decimals: 8,
  quote_decimals: 6,
  settle: "paper:usdc",
  price_asset: "paper:usdc",
  contract_size: "1",
  contract_asset: "paper:eth",
  lot_step: "0.0001",
  min_qty: "0.0001",
  tick_size: "0.01",
};

export function createFakeVenue(opts: FakeVenueOptions = {}) {
  const sent: { scope: unknown; tool: string; input: any }[] = [];
  const instrument = opts.instrument ?? DEFAULT_ETH_INSTRUMENT;

  const sandboxes: any = {
    sent,
    gateOf: () => null,
    list: () => [],
    roomsChanged: () => {},
    listening: async () => {},
    stopFor: async () => {},
    stopRelease: async () => {},
    stopAll: async () => {},
    statementSaid: () => {},
    instrument: async () => instrument,
    statementOf: async () =>
      opts.statement?.() ?? {
        as_of: Date.now(),
        balances: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
        positions: [],
        simulated: true,
      },
    ask: async (scope: unknown, tool: string, input: any) => {
      if (opts.onAsk) return opts.onAsk(scope, tool, input);
      if (tool === "quote") {
        return { bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: true, ...opts.quote };
      }
      return {};
    },
    call: async (scope: unknown, tool: string, input: any) => {
      sent.push({ scope, tool, input });
      if (opts.onCall) return opts.onCall(scope, tool, input);
      if (tool === "trade") {
        return {
          action_id: input.action_id,
          state: "filled",
          filled: input.spot.qty,
          price: "2000.00",
          moved: [input.spot.qty, { amount: "-2000000000", asset: "paper:usdc", decimals: 6 }],
          at: Date.now(),
          simulated: true,
        };
      }
      if (tool === "cancel") {
        return { action_id: input.action_id, state: "cancelled", at: Date.now(), simulated: true };
      }
      return {};
    },
  };
  return sandboxes;
}
