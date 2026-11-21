// The price-source screen's functions (9.3 C6): which releases can be the
// source, the PUT body, and the null-source line. Prices come from your price
// source (docs/reference/laws/valuation.mdx:34 rule 4); setting one writes no
// journal (valuation.ts:47-51).
export type ReleaseChoice = {
  name: string;
  capabilities?: { market_data?: { quotes?: boolean } };
};

/**
 * The choices are releases whose capabilities include quotes
 * (`market_data.quotes === true`, manifest.ts:130 `servesQuotes`) — anything
 * else is refused 409 "X doesn't serve quotes" (valuation.ts:47-51), so the
 * screen shows no dead choice.
 */
export function isChoice(r: ReleaseChoice): boolean {
  return r.capabilities?.market_data?.quotes === true;
}

/** The PUT posts the thread's workspace name (server.ts:375). */
export function putBody(thread: string): { thread: string } {
  return { thread };
}

/** A null source shows the docs' line (valuation.ts:61). */
export function noneText(): string {
  return "No price source is chosen.";
}
