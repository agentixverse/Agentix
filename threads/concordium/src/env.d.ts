declare module "agentix:thread" {
  export class Says extends Error {
    readonly kind?: "rate_limited" | "unauthorized" | "venue_down" | "refused";
    readonly retry_after_ms?: number;
    constructor(
      message: string,
      opts?: { kind?: "rate_limited" | "unauthorized" | "venue_down" | "refused"; retry_after_ms?: number },
    );
  }

  export const KitObject: unknown;
  export function thread(def: Record<string, unknown>): unknown;
  export function publish(room: string, items: unknown[], opts?: { time?: number; visible_at?: number }): void;
  export function publishError(room: string, error: Says): void;
}
