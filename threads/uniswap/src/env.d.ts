declare module "agentix:thread" {
  export class Says extends Error {
    readonly kind?: "rate_limited" | "unauthorized" | "venue_down" | "refused";
    readonly retry_after_ms?: number;
    constructor(
      message: string,
      opts?: { kind?: "rate_limited" | "unauthorized" | "venue_down" | "refused"; retry_after_ms?: number },
    );
  }

  export function thread(def: Record<string, unknown>): unknown;
  export function publish(room: string, items: unknown[], opts?: { time?: number; visible_at?: number }): void;
  export function publishError(room: string, error: Says): void;
  export function evm(
    wallet: unknown,
    chain: string,
  ): {
    request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  };
  export function record<T>(
    storage: unknown,
    fn: (cur: T) => unknown,
    initial: T,
  ): Promise<unknown>;
  export function recorded<T>(storage: unknown, initial: T): Promise<T>;

  export interface KitBarItem {
    time: number;
    visible_at?: number;
    body: {
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    };
  }

  export function msOf(interval: string): number;
  export function keptBars(
    store: unknown,
    spec: { source: string; assets: readonly string[]; interval: string; from: number; to: number },
    fetchVenue: (lo: number, hi: number) => Promise<KitBarItem[]>,
    opts?: { keepFetched?: boolean; now?: number },
  ): Promise<KitBarItem[]>;
  export function keep(
    store: unknown,
    spec: { source: string; assets: readonly string[]; interval: string },
    items: readonly KitBarItem[],
  ): Promise<void>;
  export function barList(
    items: readonly KitBarItem[],
    last: number,
  ): [Array<Record<string, unknown>>, { time: number; visible_at?: number }];
}
