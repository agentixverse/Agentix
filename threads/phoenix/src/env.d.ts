declare module "agentix:thread" {
  export class Says extends Error {
    kind: "rate_limited" | "unauthorized" | "venue_down" | "refused";
    retry_after_ms?: number;
    constructor(
      message: string,
      opts?: { kind?: "rate_limited" | "unauthorized" | "venue_down" | "refused"; retry_after_ms?: number },
    );
  }
  export function thread(definition: Record<string, unknown>): unknown;
  export function publish(room: string, body: unknown[], opts?: { time?: number; visible_at?: number }): void;
  export function publishError(room: string, error: unknown): void;
  export function solana(wallet: unknown, network: string, signerAddress?: string): unknown;
  export function recorded(storage: unknown, empty?: unknown): Promise<unknown>;
  export function record(storage: unknown, change: (cur: any) => unknown, empty?: unknown): Promise<unknown>;
  export function msOf(interval: string): number;
  export function assetsOfWord(word: string): string[];
  export function barItem(t: number, ms: number, body: Record<string, unknown>): { time: number; visible_at: number; body: Record<string, unknown> };
  export function keptBars(store: unknown, opts: { source: string; assets: string[]; interval: string; from: number; to: number }, fetchVenue: (from: number, to: number) => Promise<Array<{ time: number; visible_at: number; body: Record<string, unknown> }>>, rest?: { keepFetched?: boolean; now?: number }): Promise<Array<{ time: number; visible_at: number; body: Record<string, unknown> }>>;
  export function keep(store: unknown, opts: { source: string; assets: string[]; interval: string }, items: Array<{ time: number; visible_at: number; body: Record<string, unknown> }>): Promise<void>;
  export function barList(items: Array<{ time: number; visible_at: number; body: Record<string, unknown> }>, last: number): [unknown[], { time?: number; visible_at?: number }];
}

declare const process: { env?: Record<string, string | undefined> } | undefined;
