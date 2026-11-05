/**
 * The shapes of market data: a bar, a quote, the depth, a mark, funding, an instrument and data items.
 *
 * Owns:    —
 * Offers:  Bar, Quote, Depth, Mark, Funding, Instrument, DataItems, DECIMAL
 * Asks:    —
 * Today:   Bar in host-old/src/reflex/bars.ts
 * Today:   the rest in host-old/src/threads/market.ts
 * Spec:    docs/threads/spec.mdx#market-data
 * Spec:    docs/threads/spec.mdx#instruments
 * Status:  part built (1.4d): valuation reads Quote; the rest are held to real venue answers by tests, and read from 1.5
 */
export {};
