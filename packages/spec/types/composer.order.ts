/* Made by packages/spec/build.ts from schemas/composer.order.schema.json. Don't edit: run `bun run build` there. */

/**
 * The shape of a spot order block's fields once its formulas have resolved to values.
 */
export type ComposerOrder = Market | Limit | StopLoss | StopLossLimit | TakeProfit | TakeProfitLimit | Oco | Close;
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held1 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held2 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held3 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held4 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held5 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held6 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step.
 */
export type Held7 = "held";

export interface Market {
  side: "buy" | "sell";
  type: "market";
  qty?: number | Held;
  quote_qty?: number;
  stop_loss?: Bracket;
  take_profit?: Bracket;
}
export interface Bracket {
  trigger_price: number;
  price?: number;
}
export interface Limit {
  side: "buy" | "sell";
  type: "limit";
  qty: number | Held1;
  price: number;
  time_in_force?: "gtc" | "ioc" | "fok";
  post_only?: boolean;
  stop_loss?: Bracket;
  take_profit?: Bracket;
}
export interface StopLoss {
  side: "buy" | "sell";
  type: "stop_loss";
  qty: number | Held2;
  trigger_price: number;
}
export interface StopLossLimit {
  side: "buy" | "sell";
  type: "stop_loss_limit";
  qty: number | Held3;
  trigger_price: number;
  price: number;
  time_in_force?: "gtc" | "ioc" | "fok";
}
export interface TakeProfit {
  side: "buy" | "sell";
  type: "take_profit";
  qty: number | Held4;
  trigger_price: number;
}
export interface TakeProfitLimit {
  side: "buy" | "sell";
  type: "take_profit_limit";
  qty: number | Held5;
  trigger_price: number;
  price: number;
  time_in_force?: "gtc" | "ioc" | "fok";
}
export interface Oco {
  side: "sell";
  type: "oco";
  qty: number | Held6;
  stop_loss: Bracket;
  take_profit: Bracket;
}
export interface Close {
  type: "close";
  qty: number | Held7;
}
