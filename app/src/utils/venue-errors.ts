/** One owner for turning a venue or host failure into plain words (strategy Test panel, charts). */
/** A host or venue failure, in plain words. The raw reason stays visible underneath. */
export function friendlyVenueError(reason: string, venue: string): string {
  const status = /said (\d{3})\b/.exec(reason)?.[1];
  if (status && status.startsWith("5")) return `${venue || "The venue"} isn't responding right now (error ${status}). Try again in a minute.`;
  if (/didn't answer within|timed out/i.test(reason)) return `${venue || "The venue"} took too long to answer. Try again, or test a shorter period.`;
  if (/can't be reached|ENOTFOUND|DNS/i.test(reason)) return `${venue || "The venue"} can't be reached from this machine. Check the network and try again.`;
  if (/has no .* bars|no \w+ bars/i.test(reason)) return `${venue || "The venue"} has no price history for this pair at this interval.`;
  return reason;
}

