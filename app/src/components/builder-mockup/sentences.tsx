import { ATR, DIP_LOW, SPOT_ORDER_TYPES, isQualifyingStop, stopPrice, targetPrice, type BlockId } from "./data";
import { useBuilder } from "./state";
import { InlineSelect, SourceChip, Stepper } from "./ui";

const usd = (v: number) => `$${v.toFixed(2)}`;

/** Each card reads as a sentence, with its controls inside it. */
export function Sentence({ id }: { id: BlockId }) {
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const asset = p.eachEnabled ? p.selectedAsset.split("/")[0] : "SOL";
  const orderLabel = SPOT_ORDER_TYPES.find((o) => o.id === p.stopOrderType)?.label.toLowerCase() ?? "stop loss";

  switch (id) {
    case "trend":
      return (
        <p>
          {asset} closes <b>above</b> its <SourceChip id="ema50" /> average, on <SourceChip id="bars" />
        </p>
      );
    case "dip":
      return (
        <p>
          <SourceChip id="rsi14" /> falls below{" "}
          <InlineSelect testId="ctl-rsi" value={p.rsi} options={[25, 30, 35, 40, 45]} format={(v) => String(v)} onChange={(v) => set("rsi", v)} />
          . Keep the dip's low and its ATR.
        </p>
      );
    case "size":
      return (
        <p>
          Ask the scout to pick a size between <b>0.5</b> and <b>5 {asset}</b> (20s deadline)
        </p>
      );
    case "buy":
      return <p>Buy once. Full size when it's calm, half when it's wild.</p>;
    case "buy_full":
      return (
        <p>
          Buy <b>{p.entrySizeMode === "quote_qty" ? "full quote spend" : "full size"}</b> at{" "}
          <b>
            {p.entryOrderType}
            {p.entryOrderType === "limit" && p.postOnly ? " (post-only)" : ""}
          </b>{" "}
          on <SourceChip id="venue" />
        </p>
      );
    case "buy_half":
      return (
        <p>
          Buy <b>{p.entrySizeMode === "quote_qty" ? "half quote spend" : "half size"}</b> at <b>{p.entryOrderType}</b>. Less at risk when it swings
        </p>
      );
    case "manage":
      return <p>Four exits race. The first to pass sells, and sets .exits active = false.</p>;
    case "stop":
      return p.stopOrderType === "oco" ? (
        <p>
          <b>OCO</b>: stop{" "}
          <Stepper testId="ctl-stop" value={p.stopAtr} step={0.1} min={0.5} max={5} format={(v) => `${v.toFixed(1)} ×`} onChange={(v) => set("stopAtr", v)} /> ATR
          (<b className="tabular-nums">{usd(stopPrice(p))}</b>
          {p.ocoStopHasLimit ? " limit" : " mkt"}) + TP <b className="tabular-nums">{usd(targetPrice(p))}</b>
        </p>
      ) : (
        <p>
          <b className="capitalize">{orderLabel}</b>{" "}
          <Stepper testId="ctl-stop" value={p.stopAtr} step={0.1} min={0.5} max={5} format={(v) => `${v.toFixed(1)} ×`} onChange={(v) => set("stopAtr", v)} /> ATR
          under the dip's low: sell <b>held</b> at <b className="tabular-nums">{usd(stopPrice(p))}</b>
        </p>
      );
    case "target":
      return (
        <p>
          Sell <b>held</b> when {asset} reaches{" "}
          <Stepper value={p.targetAtr} step={0.5} min={2} max={12} format={(v) => `${v} ×`} onChange={(v) => set("targetAtr", v)} /> ATR over the low:{" "}
          <b className="tabular-nums">{usd(targetPrice(p))}</b>
        </p>
      );
    case "stalled":
      return (
        <p>
          Hold at most{" "}
          {p.openHoldFilled ? (
            <InlineSelect testId="ctl-hold" value={p.holdH} options={[12, 24, 48, 72, 96]} format={(v) => `${v} h`} onChange={(v) => set("holdH", v)} />
          ) : (
            <span className="rounded-md border border-amber-500/40 bg-amber-500/12 px-1.5 py-0.5 text-[12px] font-semibold text-amber-600 dark:text-amber-300">
              open (unfilled)
            </span>
          )}
          , then sell <b>held</b> at market
        </p>
      );
    case "news":
      return (
        <p>
          Listen on <SourceChip id="news_room" /> below <b>−0.5</b>, notify scout, then sell <b>held</b>
        </p>
      );
  }
}

/** The plain-words explanation of a block's fields, for the Details tab. */
export function explainFields(id: BlockId): { field: string; value: string; explain: string }[] {
  const p = useBuilder.getState().params;
  switch (id) {
    case "trend":
      return [
        { field: "Type", value: "logic", explain: "Evaluates a CEL pass formula on each bar wake." },
        { field: "Pass", value: "close > EMA 50", explain: "Only look for dips while the hourly close is above its 50-hour average." },
      ];
    case "dip":
      return [
        { field: "Pass", value: `RSI 14 < ${p.rsi}`, explain: "A dip is RSI under the threshold. A lower number waits for deeper dips: fewer, cleaner trades." },
        { field: "Keep (store)", value: "low, atr, at", explain: `Written to this block's store (${usd(DIP_LOW)}, ATR ${usd(ATR)}) for downstream stop & target formulas.` },
      ];
    case "size":
      return [
        { field: "Asks scout", value: "size (0.5–5 SOL)", explain: "The scout picks inside these bounds each time a dip passes, and journals its reason." },
        { field: "Ask / Catch", value: "20s · end_group", explain: "If the scout doesn't answer within 20s, this group ends cleanly without entering." },
      ];
    case "buy":
      return [
        { field: "Calm guard", value: `ATR / close < ${p.calmPct}%`, explain: "First branch whose CEL guard is true runs; wild is the fallback branch." },
      ];
    case "buy_full":
    case "buy_half":
      return [
        { field: "Order type", value: `${p.entryOrderType}${p.entryOrderType === "limit" ? ` · ${p.timeInForce.toUpperCase()}${p.postOnly ? " · post_only" : ""}` : ""}`, explain: "Sent via Binance spot with out modifier snap_to_tick." },
        { field: "Sizing", value: p.entrySizeMode === "quote_qty" ? "quote_qty (USDT spend)" : "qty (base SOL)", explain: p.entrySizeMode === "quote_qty" ? "Spends a fixed quote amount (valid on market buys only; lot steps don't apply)." : "Base quantity checked strictly against Binance lot step." },
        { field: "Bound / No return", value: "once · no_return: true", explain: "Once this buy fills, the mission locks earlier blocks and never buys again." },
        { field: "Ask / Catch", value: "30s · retry 3", explain: "Door call deadline 30s; retries up to 3 times on transient errors." },
      ];
    case "manage":
      return [
        { field: "Race", value: "all of four", explain: "All four lanes listen concurrently. The first to pass executes on_pass: [[\".exits\", \"active\", false]]." },
      ];
    case "stop":
      return [
        {
          field: "Order type",
          value: p.stopOrderType + (p.stopOrderType === "oco" && p.ocoStopHasLimit ? " (limit stop leg)" : ""),
          explain: isQualifyingStop(p)
            ? "Qualifies as an entry's stop (overview rule 12 / 9.4f): guaranteed market protection once triggered, and auto-re-placed sized \"held\" if lost (`gone`)."
            : "Does NOT qualify as an entry's stop under Master D7 — save/deploy check will refuse until changed to stop_loss or OCO with a plain market stop leg.",
        },
        { field: "Trigger", value: `low − ${p.stopAtr.toFixed(1)} × ATR = ${usd(stopPrice(p))}`, explain: "Snapped to venue tick ($0.01) by out modifier snap_to_tick." },
        { field: "Size", value: 'qty: "held"', explain: "Door computes exact mission holdings and floors onto lot step (refuses if floored to 0)." },
        { field: "On pass", value: '[".exits", "active", false]', explain: "Switches off target, stalled, and news lanes once filled." },
      ];
    case "target":
      return [
        { field: "Pass", value: `close ≥ low + ${p.targetAtr} × ATR = ${usd(targetPrice(p))}`, explain: "Checked on each hourly close, followed by a market sell sized \"held\"." },
        { field: "On pass", value: '[".exits", "active", false]', explain: "Cancels resting stop and switches off sibling exit lanes." },
      ];
    case "stalled":
      return [
        { field: "Max hold", value: p.openHoldFilled ? `${p.holdH} h (written)` : "open (unfilled draft)", explain: p.openHoldFilled ? "Elapsed time since dip.store.at; exits at market if exceeded." : "Open value must be filled before this strategy can deploy." },
        { field: "On pass", value: '[".exits", "active", false]', explain: "Switches off sibling exits after selling." },
      ];
    case "news":
      return [
        { field: "Listen", value: "on: news · score < −0.5", explain: "Data room with in_test: pass — disarmed in Studio replay (logged in fidelity_gaps)." },
        { field: "Notify", value: "notify: true", explain: "Alerts the scout & opens a user check-in before the follow-up market sell." },
      ];
  }
}
