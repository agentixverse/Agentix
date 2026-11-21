import { createFileRoute } from "@tanstack/react-router";

import { StudioEditor } from "@/components/studio/studio-editor";

export const Route = createFileRoute("/_main/observatory/strategies/new")({
  component: NewStrategyPage,
});

/**
 * A new strategy (9.2e M1), starting from the worked example: the strategy
 * file page's example on its surface, so the editor's check loop is real
 * from the first keystroke. The file is a draft until it is deployed;
 * drafts carry no instruments, so the snap helper asks for a deployed file.
 */
const STARTER = {
  agentix: 1,
  name: "Untitled strategy",
  directions: "Edit the blocks, watch the check.",
  mode: "exploring",
  explore: { every: "1m" },
  connections: {
    prices: { room: "market.binance.{assets}.bar.1h", assets: [["binance:ETH", "binance:USDT"]], last: 200, wake: "each" },
    venue: { trade: "binance", mode: "spot", assets: ["binance:ETH", "binance:USDT"] },
  },
  tree: {
    id: "t1",
    type: "line",
    title: "market lines",
    children: [
      { id: "t2", type: "logic", title: "sol bars arrived", pass: "prices.body.size() >= 1", notify: ["we are in", "the market."] },
      { id: "t3", type: "if", children: [] },
      { id: "t4", type: "order", title: "buy 1", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } } },
      { id: "t5", type: "order", title: "stop 0.8", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.8" }, trigger_price: { cel: "sma * 0.98" } } },
    ],
  },
};

function NewStrategyPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">New strategy</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Drafts live in this tab only. Deploy it and it joins the list, with its file.
        </p>
      </header>
      <StudioEditor initialText={JSON.stringify(STARTER, null, 2)} instruments={[]} name="Untitled strategy" />
    </div>
  );
}
