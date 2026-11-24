import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ArrowRight, Bot, Check, Code2, Info, Pause, Power, Send, ShieldAlert, Sparkles, X, XCircle } from "lucide-react";

import { cn } from "@/utils";

import {
  ACTIVITY,
  BLOCKS,
  MISSIONS,
  SOURCES,
  SPOT_ORDER_TYPES,
  TICK_SIZE,
  blockJson,
  checkStrategy,
  isQualifyingStop,
  stopPrice,
  testStats,
  type BlockId,
  type Mode,
  type SourceId,
  type SpotOrderType,
  type Tab,
  type TimeInForce,
} from "./data";
import { Sentence, explainFields } from "./sentences";
import { useBuilder, useNav } from "./state";
import { SourceChip, StateBadge } from "./ui";

const TABS: { id: Tab; label: string }[] = [
  { id: "details", label: "Details" },
  { id: "reads", label: "Reads" },
  { id: "affects", label: "Affects" },
  { id: "activity", label: "Activity" },
  { id: "chat", label: "Chat" },
];

const PANEL_EASE = [0.23, 1, 0.32, 1] as const;

/** The right panel: whatever you clicked (a card, a source chip or a mission). */
export function DetailsPanel({ mode }: { mode: Mode }) {
  const { search } = useNav();
  const panelKey = search.mission != null ? `mission-${search.mission}` : search.source ? `source-${search.source}` : search.block ? `block-${search.block}` : "overview";

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={panelKey}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.14, ease: PANEL_EASE }}
        className="h-full"
      >
        {search.mission != null ? (
          <MissionPanel id={search.mission} />
        ) : search.source ? (
          <SourcePanel id={search.source} />
        ) : search.block ? (
          <BlockPanel id={search.block} mode={mode} />
        ) : (
          <Overview mode={mode} />
        )}
      </motion.div>
    </AnimatePresence>
  );
}

function BlockPanel({ id, mode }: { id: BlockId; mode: Mode }) {
  const { search, go } = useNav();
  const p = useBuilder((s) => s.params);
  const inactive = useBuilder((s) => !!s.inactiveBlocks[id]);
  const toggleActive = useBuilder((s) => s.toggleBlockActive);
  const b = BLOCKS[id];
  const tab = search.tab ?? "details";
  const close = () => go({ block: undefined });

  return (
    <div className="flex h-full flex-col" data-testid="details-panel">
      <div className="border-b px-5 pt-4 pb-4">
        <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">{b.number}</span>
          <span>{b.type}</span>
          <span className="text-muted-foreground/40">·</span>
          <span>{b.title}</span>
          <button
            type="button"
            onClick={() => toggleActive(id)}
            title={inactive ? "Set active: true" : "Set active: false"}
            className={cn(
              "ml-auto inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold normal-case transition-colors active:scale-[0.97]",
              inactive ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300" : "border-border text-muted-foreground hover:bg-muted",
            )}
          >
            <Power className="size-3" /> {inactive ? "off" : "active"}
          </button>
          <button type="button" onClick={close} className="rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2 text-[15px] leading-relaxed">
          <Sentence id={id} />
        </div>
        <div className="mt-3 flex items-center gap-3">
          {mode === "live" ? (
            <StateBadge state={inactive ? "idle" : b.live} />
          ) : mode === "test" ? (
            <span className="font-outfit text-2xl font-medium tabular-nums">
              {b.test.passed}
              <span className="text-sm font-normal text-muted-foreground"> passed of {b.test.runs}</span>
            </span>
          ) : (
            <span className="font-outfit text-2xl font-medium tabular-nums">
              {id === "stop" ? `$${stopPrice(p).toFixed(2)}` : b.build.value}
              <span className="ml-2 text-xs font-normal text-muted-foreground">now</span>
            </span>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b px-3" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            data-testid={`tab-${t.id}`}
            onClick={() => go({ tab: t.id })}
            className={cn(
              "relative px-2.5 py-2.5 text-[12.5px] font-medium transition-colors duration-150",
              tab === t.id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {tab === t.id ? (
              <motion.span
                layoutId="details-tab-bar"
                transition={{ type: "spring", visualDuration: 0.2, bounce: 0.1 }}
                className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary"
              />
            ) : null}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[13px]">
        {tab === "details" ? <DetailsTab id={id} /> : null}
        {tab === "reads" ? <ReadsTab id={id} /> : null}
        {tab === "affects" ? (
          <ul className="space-y-2">
            {b.affects.map((a) => (
              <li key={a} className="flex items-start gap-2 rounded-xl border bg-muted/40 px-3 py-2.5">
                <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-primary" />
                {a}
              </li>
            ))}
          </ul>
        ) : null}
        {tab === "activity" ? <ActivityTab /> : null}
        {tab === "chat" ? <ChatTab id={id} /> : null}
      </div>

      <AnimatePresence initial={false}>
        {search.dev ? (
          <motion.div
            key="dev-json"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "40%" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: PANEL_EASE }}
            className="overflow-hidden border-t"
          >
            <DevJson id={id} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function DetailsTab({ id }: { id: BlockId }) {
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const refusals = checkStrategy(p).filter((r) => r.block === id);

  return (
    <div className="space-y-3">
      {refusals.map((r) => (
        <div
          key={r.code}
          className={cn(
            "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px]",
            r.severity === "error" ? "border-red-500/40 bg-red-500/[0.06] text-red-700 dark:text-red-300" : "border-amber-500/40 bg-amber-500/[0.06] text-amber-700 dark:text-amber-300",
          )}
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <div>
            <div className="font-mono text-[10.5px] font-semibold">{r.code}</div>
            <div className="mt-0.5 leading-snug">{r.reason}</div>
          </div>
        </div>
      ))}

      {/* Interactive Spot Order Controls on stop block (all 7 spot order types + OCO Master D7 rule) */}
      {id === "stop" ? (
        <div className="space-y-2.5 rounded-xl border bg-muted/30 p-3">
          <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Spot order shape (7 types)</div>
          <select
            value={p.stopOrderType}
            onChange={(e) => set("stopOrderType", e.target.value as SpotOrderType)}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 text-[12.5px] font-medium outline-none focus:border-primary"
          >
            {SPOT_ORDER_TYPES.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label} ({o.id}) {o.qualifiesStop ? "✓ stop" : ""}
              </option>
            ))}
          </select>
          {p.stopOrderType === "oco" ? (
            <label className="flex cursor-pointer items-center justify-between gap-2 text-[12px]">
              <span>OCO stop leg carries limit price (Master D7)</span>
              <input type="checkbox" checked={p.ocoStopHasLimit} onChange={(e) => set("ocoStopHasLimit", e.target.checked)} className="accent-primary" />
            </label>
          ) : null}
          <div className="text-[11px] text-muted-foreground">
            {isQualifyingStop(p) ? "✓ Qualifies as entry stop (9.4f)" : "✕ Does not qualify as entry stop — check will refuse"}
          </div>
        </div>
      ) : null}

      {/* Interactive Entry Order Controls on buy_full / buy_half */}
      {id === "buy_full" || id === "buy_half" ? (
        <div className="space-y-2.5 rounded-xl border bg-muted/30 p-3">
          <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Entry order options</div>
          <div className="grid grid-cols-2 gap-2 text-[12px]">
            <label className="space-y-1">
              <span className="text-[11px] text-muted-foreground">Order type</span>
              <select
                value={p.entryOrderType}
                onChange={(e) => set("entryOrderType", e.target.value as "market" | "limit")}
                className="w-full rounded-lg border bg-background px-2 py-1 font-medium outline-none"
              >
                <option value="market">market</option>
                <option value="limit">limit</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-muted-foreground">Size mode</span>
              <select
                value={p.entrySizeMode}
                onChange={(e) => set("entrySizeMode", e.target.value as "base" | "quote_qty")}
                className="w-full rounded-lg border bg-background px-2 py-1 font-medium outline-none"
              >
                <option value="base">qty (base SOL)</option>
                <option value="quote_qty">quote_qty (USDT)</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[12px]">
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">TIF</span>
              <select
                value={p.timeInForce}
                onChange={(e) => set("timeInForce", e.target.value as TimeInForce)}
                className="rounded border bg-background px-1.5 py-0.5 text-[11.5px] uppercase outline-none"
              >
                <option value="gtc">GTC</option>
                <option value="ioc">IOC</option>
                <option value="fok">FOK</option>
              </select>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={p.postOnly} onChange={(e) => set("postOnly", e.target.checked)} className="accent-primary" />
              <span>post_only</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={p.brackets} onChange={(e) => set("brackets", e.target.checked)} className="accent-primary" />
              <span>brackets</span>
            </label>
          </div>
        </div>
      ) : null}

      {explainFields(id).map((f) => (
        <div key={f.field} className="rounded-xl border bg-card px-3.5 py-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{f.field}</span>
            <span className="text-right font-medium tabular-nums">{f.value}</span>
          </div>
          <p className="mt-1.5 flex gap-1.5 text-[12px] leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 size-3 shrink-0" />
            {f.explain}
          </p>
        </div>
      ))}
    </div>
  );
}

function ReadsTab({ id }: { id: BlockId }) {
  const reads = BLOCKS[id].reads;
  if (!reads.length) return <p className="text-muted-foreground">It reads nothing itself; its children do.</p>;
  return (
    <div className="space-y-2">
      {reads.map((s) => (
        <div key={s} className="flex items-center justify-between rounded-xl border px-3 py-2.5">
          <div>
            <SourceChip id={s} />
            <div className="mt-1 text-[11px] text-muted-foreground">{SOURCES[s].from}</div>
          </div>
          <span className="font-medium tabular-nums">{SOURCES[s].now}</span>
        </div>
      ))}
    </div>
  );
}

function ActivityTab() {
  return (
    <ol className="relative space-y-4 border-l pl-4">
      {ACTIVITY.map((a, i) => (
        <li key={i} className="relative">
          <span className="absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-background bg-primary" />
          <div className="text-[11px] text-muted-foreground tabular-nums">
            {a.at} · <b className="text-foreground">{a.who}</b>
          </div>
          <div>{a.says}</div>
        </li>
      ))}
    </ol>
  );
}

function ChatTab({ id }: { id: BlockId }) {
  const b = BLOCKS[id];
  const [draft, setDraft] = React.useState("");
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3 py-2 text-primary-foreground">Why didn't {b.title.toLowerCase()} pass on Tuesday?</div>
      <div className="flex max-w-[92%] gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/15 text-primary">
          <Bot className="size-3.5" />
        </span>
        <div className="rounded-2xl rounded-bl-md bg-muted px-3 py-2 leading-relaxed">
          On Tuesday 11:00 RSI reached 36.1, just above 35, so {b.title.toLowerCase()} stayed false. Lowering it to 40 would have taken that dip; in the test, 40 adds 11 trades
          and lowers the win rate by 3 points. <span className="text-primary underline underline-offset-2">Open the test →</span>
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setDraft("");
        }}
        className="mt-auto flex items-center gap-1.5 rounded-xl border bg-background py-1.5 pr-1.5 pl-3 focus-within:border-primary/60"
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 bg-transparent text-[13px] outline-none"
          placeholder={`Ask about ${b.title}…`}
        />
        <button
          type="submit"
          aria-label="Send message"
          className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.94]"
        >
          <Send className="size-3.5" />
        </button>
      </form>
    </div>
  );
}

function DevJson({ id }: { id: BlockId }) {
  const p = useBuilder((s) => s.params);
  return (
    <div className="h-full overflow-auto bg-zinc-950 px-4 py-3 font-mono text-[11px] leading-relaxed text-zinc-300" data-testid="dev-json">
      <div className="mb-1.5 flex items-center gap-1.5 font-sans text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
        <Code2 className="size-3" /> JSON · schema-valid (read-only)
      </div>
      <pre>{JSON.stringify(blockJson(p, id), null, 2)}</pre>
    </div>
  );
}

function SourcePanel({ id }: { id: SourceId }) {
  const s = SOURCES[id];
  const { go } = useNav();
  const users = (Object.keys(BLOCKS) as BlockId[]).filter((b) => BLOCKS[b].reads.includes(id));
  return (
    <div className="flex h-full flex-col" data-testid="source-panel">
      <div className="border-b px-5 py-4">
        <div className="flex items-center text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {s.kind}
          <button type="button" onClick={() => go({ source: undefined })} className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 text-lg font-semibold">{s.label}</div>
        <div className="font-mono text-[11.5px] text-muted-foreground">{s.from}</div>
        <div className="mt-3 font-outfit text-2xl font-medium tabular-nums">{s.now}</div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[13px]">
        <div className="grid grid-cols-2 gap-2 text-[12px]">
          {s.wake ? <MetaCell label="Wake" value={s.wake} /> : null}
          {s.last != null ? <MetaCell label="Window (last)" value={`${s.last} items`} /> : null}
          {s.inTest ? <MetaCell label="In test" value={s.inTest} /> : null}
          {s.pure != null ? <MetaCell label="Pure tool (D3)" value={s.pure ? "yes · replayable" : "no"} /> : null}
          {s.modifiers?.out?.length ? <MetaCell label="Modifiers (out)" value={s.modifiers.out.join(", ")} /> : null}
        </div>
        <div>
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Read by</div>
          <div className="flex flex-wrap gap-2">
            {users.map((u) => (
              <button
                key={u}
                type="button"
                className="rounded-lg border px-2.5 py-1 transition-colors hover:border-primary hover:bg-muted/60 active:scale-[0.97]"
                onClick={() => go({ block: u, source: undefined, tab: "reads" })}
              >
                {BLOCKS[u].title}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function MetaCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-muted/30 px-2.5 py-1.5">
      <div className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">{label}</div>
      <div className="mt-0.5 font-mono text-[11.5px] font-medium">{value}</div>
    </div>
  );
}

function MissionPanel({ id }: { id: number }) {
  const m = MISSIONS.find((x) => x.id === id) ?? MISSIONS[0]!;
  const { go } = useNav();
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const answer = useBuilder((s) => s.missionAnswers[m.id]);
  const answerMission = useBuilder((s) => s.answerMission);
  const [movingStop, setMovingStop] = React.useState(false);
  const [nextStopInput, setNextStopInput] = React.useState(stopPrice(p).toFixed(2));
  const [stopMoveNote, setStopMoveNote] = React.useState<string | null>(null);

  React.useEffect(() => {
    setNextStopInput(stopPrice(p).toFixed(2));
  }, [p.stopAtr]);

  const applyStopMove = () => {
    const val = Number(nextStopInput);
    if (!Number.isFinite(val) || val <= 0 || val >= 22.55) {
      setStopMoveNote("Refused: trigger must be below current price ($22.55) and positive.");
      return;
    }
    const offTick = Math.abs(Math.round(val / TICK_SIZE) * TICK_SIZE - val) > 1e-6;
    if (offTick) {
      setStopMoveNote(`Refused: $${val} is off Binance tick ($${TICK_SIZE}).`);
      return;
    }
    const nextAtr = Math.min(5, Math.max(0.5, +((22.32 - val) / 0.45).toFixed(1)));
    set("stopAtr", nextAtr);
    setStopMoveNote(`Cancel→re-place queued at $${val.toFixed(2)} (door rule 27).`);
    setMovingStop(false);
  };

  return (
    <div className="flex h-full flex-col" data-testid="mission-panel">
      <div className="border-b px-5 py-4">
        <div className="flex items-center text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          Mission · {m.asset}
          <button type="button" onClick={() => go({ mission: undefined })} className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 flex items-baseline gap-3">
          <span className="font-outfit text-3xl font-semibold">#{m.id}</span>
          <MissionChip state={m.state} />
        </div>
        {m.opened ? <div className="mt-1 text-[13px] text-muted-foreground">{m.opened}</div> : <div className="mt-1 text-[13px] text-muted-foreground">{m.note}</div>}
        {m.pnl != null ? (
          <div className={cn("mt-3 font-outfit text-4xl font-medium tabular-nums", m.pnl >= 0 ? "text-emerald-500" : "text-red-500")}>
            {m.pnl >= 0 ? "+" : ""}
            {m.pnl.toFixed(1)}%
          </div>
        ) : null}

        {m.pendingAnswer ? (
          <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/[0.06] p-3 text-[12px]">
            <div className="font-semibold text-amber-700 dark:text-amber-300">Check-in waiting for your answer</div>
            <p className="mt-1 text-muted-foreground">{m.pendingAnswer.prompt}</p>
            {answer ? (
              <div className="mt-2 inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                <Check className="size-3" /> Answered: {answer}
              </div>
            ) : (
              <div className="mt-2 flex gap-2">
                {m.pendingAnswer.options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => answerMission(m.id, opt)}
                    className="rounded-lg border bg-card px-2.5 py-1 text-[11.5px] font-semibold transition-colors hover:bg-muted active:scale-[0.97]"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {m.state === "in_trade" ? (
          <div className="mt-4 grid grid-cols-3 gap-1.5">
            <button
              type="button"
              className="flex items-center justify-center gap-1 rounded-lg bg-foreground px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap text-background transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
            >
              <XCircle className="size-3.5 shrink-0" /> Close
            </button>
            <button
              type="button"
              onClick={() => (setMovingStop((v) => !v), setStopMoveNote(null))}
              className={cn(
                "flex items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap transition-[background-color,transform] duration-150 hover:bg-muted/80 active:scale-[0.97]",
                movingStop && "border-primary bg-primary/10 text-primary",
              )}
            >
              <ShieldAlert className="size-3.5 shrink-0" /> Move stop
            </button>
            <button
              type="button"
              className="flex items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap transition-[background-color,transform] duration-150 hover:bg-muted/80 active:scale-[0.97]"
            >
              <Pause className="size-3.5 shrink-0" /> Pause
            </button>
          </div>
        ) : null}

        {movingStop ? (
          <div className="mt-2.5 rounded-xl border bg-muted/40 p-2.5 text-[12px]">
            <div className="text-[11px] font-semibold text-muted-foreground">Cancel resting stop → place new stop (tick $0.01)</div>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                value={nextStopInput}
                onChange={(e) => setNextStopInput(e.target.value)}
                className="w-24 rounded-md border bg-background px-2 py-1 font-mono text-[12px] tabular-nums outline-none focus:border-primary"
              />
              <button
                type="button"
                onClick={applyStopMove}
                className="rounded-md bg-primary px-2.5 py-1 text-[11.5px] font-semibold text-primary-foreground transition-transform active:scale-[0.97]"
              >
                Move
              </button>
            </div>
          </div>
        ) : null}

        {stopMoveNote ? <div className="mt-2 text-[11.5px] text-muted-foreground">{stopMoveNote}</div> : null}

        {m.state === "in_trade" ? (
          <div className="mt-3 rounded-xl border bg-muted/40 px-3 py-2 text-[12px] tabular-nums">
            Stop resting at <b>${stopPrice(p).toFixed(2)}</b> · {m.size}
          </div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">The blocks it passed</div>
        <ol className="relative space-y-4 border-l-2 border-dashed pl-5">
          {m.timeline.map((t, i) => (
            <li key={i} className="relative">
              <span className={cn("absolute top-1 -left-[27px] size-3 rounded-full border-2 border-background", i === m.timeline.length - 1 ? "bg-primary ring-4 ring-primary/20" : "bg-muted-foreground/50")} />
              <button
                type="button"
                className="text-left"
                onClick={() => t.block !== "start" && go({ block: t.block, mission: undefined, tab: "activity" })}
              >
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                  <span>
                    {t.at} · <b className="text-foreground">{t.block === "start" ? "Start" : BLOCKS[t.block].title}</b>
                  </span>
                  {t.badge === "gone" ? (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-amber-600 dark:text-amber-300">gone → re-placed</span>
                  ) : null}
                </div>
                <div className="text-[13px]">{t.says}</div>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

export function MissionChip({ state }: { state: (typeof MISSIONS)[number]["state"] }) {
  const map = {
    in_trade: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    exploring: "bg-sky-500/12 text-sky-600 dark:text-sky-300",
    closed: "bg-muted text-muted-foreground",
    skipped: "bg-amber-500/12 text-amber-600 dark:text-amber-300",
  } as const;
  const label = { in_trade: "in trade", exploring: "exploring", closed: "closed", skipped: "skipped" }[state];
  return <span className={cn("rounded-full px-2 py-0.5 text-[10.5px] font-semibold", map[state])}>{label}</span>;
}

function Overview({ mode }: { mode: Mode }) {
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const templateVersion = useBuilder((s) => s.templateVersion);
  const liveVersion = useBuilder((s) => s.liveVersion);
  const s = testStats(p);
  return (
    <div className="flex h-full flex-col overflow-y-auto px-5 py-5 text-[13px]" data-testid="overview-panel">
      <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Strategy</div>
      <div className="mt-1 text-lg font-semibold">Buy {p.eachEnabled ? "SOL / ETH / BTC" : "SOL"} dips inside an uptrend</div>
      <p className="mt-2 leading-relaxed text-muted-foreground">
        While price is above its 50-hour average, wait for RSI to fall under {p.rsi}. Buy once, full size when calm. Then four exits race: a {p.stopOrderType}{" "}
        {p.stopAtr.toFixed(1)}× ATR under the dip, a target {p.targetAtr}× over it, {p.openHoldFilled ? `${p.holdH} hours` : "an open max-hold value"}, or bad news.
      </p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Stat label="Template / Live" value={`v${templateVersion} / v${liveVersion}`} hint={templateVersion > liveVersion ? "upgrade ready" : "in sync"} />
        <Stat label={mode === "live" ? "Live missions" : "Test trades"} value={mode === "live" ? "2" : String(s.trades)} hint="explore: every 1h" />
      </div>

      {/* Composer & mode scenario toggles so reviewers can exercise real backend rules */}
      <div className="mt-4 space-y-2 rounded-xl border bg-muted/30 p-3 text-[12px]">
        <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Strategy & mode rules</div>
        <label className="flex cursor-pointer items-center justify-between gap-2">
          <span>
            Multi-asset fan-out (<code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">each: bars</code>)
          </span>
          <input type="checkbox" checked={p.eachEnabled} onChange={(e) => set("eachEnabled", e.target.checked)} className="accent-primary" />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-2">
          <span>
            Open value <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">max_hold</code> filled
          </span>
          <input type="checkbox" checked={p.openHoldFilled} onChange={(e) => set("openHoldFilled", e.target.checked)} className="accent-primary" />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-2">
          <span>
            Mode testable (off = <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">test: null</code>)
          </span>
          <input type="checkbox" checked={p.modeTestable} onChange={(e) => set("modeTestable", e.target.checked)} className="accent-primary" />
        </label>
      </div>

      <div className="mt-auto pt-4">
        <div className="rounded-xl border border-dashed p-3 text-[12px] text-muted-foreground">
          <Sparkles className="mr-1 inline size-3.5 text-primary" />
          Click any card, source or mission to inspect its schema fields, order options, and live state.
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border px-3 py-2.5">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="font-outfit text-xl font-medium tabular-nums">{value}</div>
      {hint ? <div className="text-[10.5px] text-muted-foreground">{hint}</div> : null}
    </div>
  );
}
