export interface DemoAsset {
  symbol: string;
}

export interface DemoThread {
  name: string;
  type: "DEX" | "Bridge" | "Lending" | "Yield" | "Network";
}

export interface DemoOrb {
  name: string;
  chain: string;
  assets: DemoAsset[];
  threads: DemoThread[];
}

export interface DemoSector {
  name: string;
  /** The two kinds that exist. Mirrors `SectorType` in prose form. */
  type: "Live Trading" | "Paper Trading";
  description: string;
  orbs: DemoOrb[];
}

export const TRADESPACE_DEMO_DATA: DemoSector[] = [
  {
    name: "Live Trading Sector",
    type: "Live Trading",
    description: "Real money, conservative strategies",
    orbs: [
      {
        name: "Ethereum DeFi Orb",
        chain: "Ethereum",
        assets: [
          { symbol: "ETH" },
          { symbol: "USDC" },
          { symbol: "DAI" },
          { symbol: "WBTC" },
          { symbol: "UNI" },
          { symbol: "AAVE" },
        ],
        threads: [
          { name: "Uniswap V3", type: "DEX" },
          { name: "1inch", type: "DEX" },
          { name: "Across Bridge", type: "Bridge" },
          { name: "Aave Lending", type: "Lending" },
        ],
      },
      {
        name: "Solana Jupiter Orb",
        chain: "Solana",
        assets: [
          { symbol: "SOL" },
          { symbol: "USDC" },
          { symbol: "JUP" },
          { symbol: "BONK" },
          { symbol: "WIF" },
          { symbol: "JTO" },
        ],
        threads: [
          { name: "Jupiter Aggregator", type: "DEX" },
          { name: "Raydium", type: "DEX" },
          { name: "Wormhole", type: "Bridge" },
          { name: "Marinade", type: "Yield" },
        ],
      },
    ],
  },
  {
    name: "Paper Trading Sector",
    type: "Paper Trading",
    description: "Test strategies risk-free",
    orbs: [
      {
        name: "Polygon Gaming Orb",
        chain: "Polygon",
        assets: [
          { symbol: "MATIC" },
          { symbol: "USDC" },
          { symbol: "SAND" },
          { symbol: "MANA" },
          { symbol: "IMX" },
          { symbol: "GALA" },
        ],
        threads: [
          { name: "QuickSwap", type: "DEX" },
          { name: "SushiSwap", type: "DEX" },
          { name: "Polygon Bridge", type: "Bridge" },
        ],
      },
      {
        name: "Arbitrum L2 Orb",
        chain: "Arbitrum",
        assets: [
          { symbol: "ETH" },
          { symbol: "ARB" },
          { symbol: "USDC" },
          { symbol: "GMX" },
          { symbol: "MAGIC" },
          { symbol: "GNS" },
        ],
        threads: [
          { name: "GMX", type: "DEX" },
          { name: "Camelot", type: "DEX" },
          { name: "Arbitrum Bridge", type: "Bridge" },
          { name: "GMX Yield", type: "Yield" },
        ],
      },
    ],
  },
  /*
    A third "Experimental Sector" used to sit here — `type: "Experimental"`,
    "High-risk, high-reward strategies", one Avalanche orb.

    This data drives the diagram on an ONBOARDING SLIDE, so it was teaching a
    three-kind taxonomy to people in their first minutes with the product,
    before they had anything to check it against. Sectors are `live |
    simulated`; the third kind has never existed on the wire, and the operator
    has now ruled it out of the docs too. Demo data is still a claim about the
    system — arguably the most load-bearing kind, because a new user has no way
    to know it is decorative.
  */
];
