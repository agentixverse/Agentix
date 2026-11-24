import * as React from "react";
import { ArrowRight, Bot, Code2, Info, Pause, Send, ShieldAlert, Sparkles, X, XCircle } from "lucide-react";

import { cn } from "@/utils";

import { ACTIVITY, BLOCKS, MISSIONS, SOURCES, blockJson, stopPrice, testStats, type BlockId, type Mode, type SourceId, type Tab } from "./data";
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

/** The right panel: whatever you clicked (a card, a source chip or a mission). */
export function DetailsPanel({ mode }: { mode: Mode }) {
  const { search, go } = useNav();
  useBuilder((s) => s.params);

  if (search.mission != null) return <MissionPanel id={search.mission} />;
  if (search.source) return <SourcePanel id={search.source} />;
  if (!search.block) return <Overview mode={mode} />;

  const id = search.block;
  const b = BLOCKS[id];
  const tab = search.tab ?? "details";
  const close = () => go({ block: undefined });

  return (
    <div className="flex h-full flex-col" data-testid="details-panel">
      <div className="border-b px-5 pt-4 pb-4">
        <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          <span>{b.type}</span>
          <span className="text-muted-foreground/40">·</span>
          <span>{b.title}</span>
          <button type="button" onClick={close} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2 text-[15px] leading-relaxed">
          <Sentence id={id} />
        </div>
        <div className="mt-3 flex items-center gap-3">
          {mode === "live" ? (
            <StateBadge state={b.live} />
          ) : mode === "test" ? (
            <span className="font-outfit text-2xl font-light tabular-nums">
              {b.test.passed}
              <span className="text-sm text-muted-foreground"> passed of {b.test.runs}</span>
            </span>
          ) : (
            <span className="font-outfit text-2xl font-light tabular-nums">
              {id === "stop" ? `$${stopPrice(useBuilder.getState().params).toFixed(2)}` : b.build.value}
              <span className="ml-2 text-xs text-muted-foreground">now</span>
            </span>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b px-3">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            data-testid={`tab-${t.id}`}
            onClick={() => go({ tab: t.id })}
            className={cn(
              "relative px-2.5 py-2.5 text-[12.5px] font-medium transition-colors",
              tab === t.id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {tab === t.id ? <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary" /> : null}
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

      {search.dev ? <DevJson id={id} /> : null}
    </div>
  );
}

function DetailsTab({ id }: { id: BlockId }) {
  return (
    <div className="space-y-3">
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
          <div className="text-[11px] text-muted-foreground">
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
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3 py-2 text-primary-foreground">Why didn't {b.title.toLowerCase()} pass on Tuesday?</div>
      <div className="flex max-w-[92%] gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-violet-500/15 text-violet-500">
          <Bot className="size-3.5" />
        </span>
        <div className="rounded-2xl rounded-bl-md bg-muted px-3 py-2 leading-relaxed">
          On Tuesday 11:00 RSI reached 36.1, just above 35, so {b.title.toLowerCase()} stayed false. Lowering it to 40 would have taken that dip; in the test, 40 adds 11 trades
          and lowers the win rate by 3 points. <span className="text-primary underline underline-offset-2">Open the test →</span>
        </div>
      </div>
      <div className="mt-auto flex items-center gap-2 rounded-xl border bg-background px-3 py-2">
        <input className="flex-1 bg-transparent text-[13px] outline-none" placeholder={`Ask about ${b.title}…`} />
        <Send className="size-4 text-muted-foreground" />
      </div>
    </div>
  );
}

function DevJson({ id }: { id: BlockId }) {
  const p = useBuilder((s) => s.params);
  return (
    <div className="max-h-[40%] overflow-auto border-t bg-zinc-950 px-4 py-3 font-mono text-[11px] leading-relaxed text-zinc-300" data-testid="dev-json">
      <div className="mb-1.5 flex items-center gap-1.5 font-sans text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
        <Code2 className="size-3" /> JSON · read-only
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
          <button type="button" onClick={() => go({ source: undefined })} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 text-lg font-semibold">{s.label}</div>
        <div className="text-[12px] text-muted-foreground">{s.from}</div>
        <div className="mt-3 font-outfit text-2xl font-light tabular-nums">{s.now}</div>
      </div>
      <div className="px-5 py-4 text-[13px]">
        <div className="mb-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Read by</div>
        <div className="flex flex-wrap gap-2">
          {users.map((u) => (
            <button key={u} type="button" className="rounded-lg border px-2.5 py-1 hover:border-primary" onClick={() => go({ block: u, source: undefined, tab: "reads" })}>
              {BLOCKS[u].title}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function MissionPanel({ id }: { id: number }) {
  const m = MISSIONS.find((x) => x.id === id) ?? MISSIONS[0]!;
  const { go } = useNav();
  const p = useBuilder((s) => s.params);
  return (
    <div className="flex h-full flex-col" data-testid="mission-panel">
      <div className="border-b px-5 py-4">
        <div className="flex items-center text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          Mission
          <button type="button" onClick={() => go({ mission: undefined })} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 flex items-baseline gap-3">
          <span className="font-outfit text-3xl font-semibold">#{m.id}</span>
          <MissionChip state={m.state} />
        </div>
        {m.opened ? <div className="mt-1 text-[13px] text-muted-foreground">{m.opened}</div> : <div className="mt-1 text-[13px] text-muted-foreground">{m.note}</div>}
        {m.pnl != null ? (
          <div className={cn("mt-3 font-outfit text-4xl font-light tabular-nums", m.pnl >= 0 ? "text-emerald-500" : "text-red-500")}>
            {m.pnl >= 0 ? "+" : ""}
            {m.pnl.toFixed(1)}%
          </div>
        ) : null}
        {m.state === "in_trade" ? (
          <div className="mt-4 grid grid-cols-3 gap-2">
            <button type="button" className="flex items-center justify-center gap-1.5 rounded-lg bg-foreground px-2 py-2 text-[12px] font-semibold text-background">
              <XCircle className="size-3.5" /> Close
            </button>
            <button type="button" className="flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[12px] font-semibold">
              <ShieldAlert className="size-3.5" /> Move stop
            </button>
            <button type="button" className="flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[12px] font-semibold">
              <Pause className="size-3.5" /> Pause
            </button>
          </div>
        ) : null}
        {m.state === "in_trade" ? (
          <div className="mt-3 rounded-xl border bg-muted/40 px-3 py-2 text-[12px]">
            Stop resting at <b className="tabular-nums">${stopPrice(p).toFixed(2)}</b> · {m.size}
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
                <div className="text-[11px] text-muted-foreground">
                  {t.at} · <b className="text-foreground">{t.block === "start" ? "Start" : BLOCKS[t.block].title}</b>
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
  const s = testStats(p);
  return (
    <div className="flex h-full flex-col px-5 py-5 text-[13px]" data-testid="overview-panel">
      <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Strategy</div>
      <div className="mt-1 text-lg font-semibold">Buy SOL dips inside an uptrend</div>
      <p className="mt-2 leading-relaxed text-muted-foreground">
        While SOL is above its 50-hour average, wait for RSI to fall under {p.rsi}. Buy once, full size when calm. Then the first of four exits wins: a stop{" "}
        {p.stopAtr.toFixed(1)}× ATR under the dip, a target {p.targetAtr}× over it, {p.holdH} hours, or bad news you confirm.
      </p>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Stat label="Version" value="7" hint="approved Nov 23" />
        <Stat label={mode === "live" ? "Live missions" : "Test trades"} value={mode === "live" ? "2" : String(s.trades)} />
      </div>
      <div className="mt-auto rounded-xl border border-dashed p-3 text-[12px] text-muted-foreground">
        <Sparkles className="mr-1 inline size-3.5 text-primary" />
        Click any card, source or mission to see what it does, what it reads and why it acted.
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border px-3 py-2.5">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="font-outfit text-xl tabular-nums">{value}</div>
      {hint ? <div className="text-[10.5px] text-muted-foreground">{hint}</div> : null}
    </div>
  );
}
