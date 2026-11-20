/* Made by packages/spec/build.ts from schemas/composer.order.schema.json. Don't edit: run `bun run build` there. */

/**
 * The shape of a spot order block's fields once its formulas have resolved to values.
 */
export type ComposerOrder = Market | Limit | StopLoss | StopLossLimit | TakeProfit | TakeProfitLimit | Oco;

export interface Market {
  side: "buy" | "sell";
  type: "market";
  qty?: number;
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
  qty: number;
  price: number;
  time_in_force?: "gtc" | "ioc" | "fok";
  post_only?: boolean;
  stop_loss?: Bracket;
  take_profit?: Bracket;
}
export interface StopLoss {
  side: "buy" | "sell";
  type: "stop_loss";
  qty: number;
  trigger_price: number;
}
export interface StopLossLimit {
  side: "buy" | "sell";
  type: "stop_loss_limit";
  qty: number;
  trigger_price: number;
  price: number;
  time_in_force?: "gtc" | "ioc" | "fok";
}
export interface TakeProfit {
  side: "buy" | "sell";
  type: "take_profit";
  qty: number;
  trigger_price: number;
}
export interface TakeProfitLimit {
  side: "buy" | "sell";
  type: "take_profit_limit";
  qty: number;
  trigger_price: number;
  price: number;
  time_in_force?: "gtc" | "ioc" | "fok";
}
export interface Oco {
  side: "sell";
  type: "oco";
  qty: number;
  stop_loss: Bracket;
  take_profit: Bracket;
}
