import { ATR, DIP_LOW, stopPrice, targetPrice, type BlockId } from "./data";
import { useBuilder } from "./state";
import { InlineSelect, SourceChip, Stepper } from "./ui";

const usd = (v: number) => `$${v.toFixed(2)}`;

/** Each card reads as a sentence, with its controls inside it. */
export function Sentence({ id }: { id: BlockId }) {
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);

  switch (id) {
    case "trend":
      return (
        <p>
          SOL closes <b>above</b> its <SourceChip id="ema50" /> average, on <SourceChip id="bars" />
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
          The scout picks a size between <b>0.5</b> and <b>5 SOL</b>, from what it reads at the dip
        </p>
      );
    case "buy":
      return <p>Buy once. Full size when it's calm, half when it's wild.</p>;
    case "buy_full":
      return (
        <p>
          Buy the <b>full size</b> at market on <SourceChip id="venue" />
        </p>
      );
    case "buy_half":
      return (
        <p>
          Buy <b>half the size</b> at market. Less at risk when it swings
        </p>
      );
    case "manage":
      return <p>Four exits race. The first to pass sells, and switches the others off.</p>;
    case "stop":
      return (
        <p>
          Stop{" "}
          <Stepper testId="ctl-stop" value={p.stopAtr} step={0.1} min={0.5} max={5} format={(v) => `${v.toFixed(1)} ×`} onChange={(v) => set("stopAtr", v)} /> ATR
          under the dip's low: sell all at <b className="tabular-nums">{usd(stopPrice(p))}</b>
        </p>
      );
    case "target":
      return (
        <p>
          Sell when SOL reaches{" "}
          <Stepper value={p.targetAtr} step={0.5} min={2} max={12} format={(v) => `${v} ×`} onChange={(v) => set("targetAtr", v)} /> ATR over the low:{" "}
          <b className="tabular-nums">{usd(targetPrice(p))}</b>
        </p>
      );
    case "stalled":
      return (
        <p>
          Hold at most{" "}
          <InlineSelect testId="ctl-hold" value={p.holdH} options={[12, 24, 48, 72, 96]} format={(v) => `${v} h`} onChange={(v) => set("holdH", v)} />
          , then sell at market
        </p>
      );
    case "news":
      return (
        <p>
          If <SourceChip id="news_room" /> turns below <b>−0.5</b>, ask me, then sell
        </p>
      );
  }
}

/** The plain-words explanation of a block's fields, for the Details tab. */
export function explainFields(id: BlockId): { field: string; value: string; explain: string }[] {
  const p = useBuilder.getState().params;
  switch (id) {
    case "trend":
      return [{ field: "When", value: "close > EMA 50", explain: "Only look for dips while the hourly close is above its 50-hour average." }];
    case "dip":
      return [
        { field: "When", value: `RSI 14 < ${p.rsi}`, explain: "A dip is RSI under the threshold. A lower number waits for deeper dips: fewer, cleaner trades." },
        { field: "Keeps", value: "low, ATR, time", explain: `The stop and target are measured from this bar's low (${usd(DIP_LOW)}) and ATR (${usd(ATR)}).` },
      ];
    case "size":
      return [{ field: "Set by", value: "the scout, 0.5–5 SOL", explain: "The scout picks inside these bounds each time a dip passes, and says why in the journal." }];
    case "buy":
    case "buy_full":
    case "buy_half":
      return [
        { field: "Calm when", value: `ATR / close < ${p.calmPct}%`, explain: "Calm markets buy the full size; wild ones buy half." },
        { field: "No return", value: "on", explain: "Once a buy fills, this mission never buys again." },
      ];
    case "manage":
      return [{ field: "Race", value: "all of four", explain: "Each exit listens at the same time. The first to pass switches off the rest (.exits)." }];
    case "stop":
      return [
        { field: "Trigger", value: `low − ${p.stopAtr.toFixed(1)} × ATR = ${usd(stopPrice(p))}`, explain: "A stop-loss order rests at the venue from the moment the buy fills, so it protects you even if Agentix is offline." },
        { field: "Size", value: "held", explain: "Sells everything the mission holds, worked out by the door when it places the order." },
      ];
    case "target":
      return [{ field: "When", value: `close ≥ low + ${p.targetAtr} × ATR = ${usd(targetPrice(p))}`, explain: "Checked on each hourly close, then a market sell." }];
    case "stalled":
      return [{ field: "After", value: `${p.holdH} h`, explain: "A trade that goes nowhere ties up money. After this long it sells at market." }];
    case "news":
      return [
        { field: "When", value: "news score < −0.5", explain: "Listens to the news room. In a test, news isn't replayed, so this passes." },
        { field: "Asks", value: "you", explain: "You say go or no-go before it sells." },
      ];
  }
}
