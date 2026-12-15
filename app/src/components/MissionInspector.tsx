import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import type { MissionDetailData } from "../types";
import { formatHoldMs, formatPrice, formatUsd } from "../utils/format";
import { clockTime, timeAgo } from "./ui";

const HERO_VERB: Record<string, string> = {
  exploring: "Watching",
  live: "Holding",
  closing: "Closing",
  closed: "Closed",
};

const DEPLOYMENT_STATUS: Record<string, string> = {
  live: "Running",
  running: "Running",
  starting: "Starting",
  paused: "Paused",
  stopped: "Stopped",
  winding_down: "Stopping",
  awaiting_approval: "Waiting for approval",
  failed: "Failed",
};

const CLOSED_BY: Record<string, string> = {
  block: "Strategy exit rule",
  venue_order: "Stop or venue order",
  user: "Stopped by you",
  kill: "Kill switch",
  host: "Host restart",
  scout: "System",
  take_profit: "Take profit",
  stop_loss: "Stop loss",
};

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatUsd(Math.abs(n))}`;
const toneOf = (n: number | undefined) =>
  n === undefined || Math.abs(n) < 0.005 ? "text-[var(--agx-ink)]" : n > 0 ? "text-[var(--agx-positive)]" : "text-[var(--agx-negative)]";

const hm = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function formatQty(qty: number, base?: string): string {
  if (!Number.isFinite(qty)) return "—";
  const abs = Math.abs(qty);
  const maxDigits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  const num = qty.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: maxDigits });
  return base ? `${num} ${base}` : num;
}

function timeUntil(at: number, now: number): string {
  const diffSec = Math.round((at - now) / 1000);
  if (diffSec <= 30) return "due now";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `in ${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `in ${hrs} h`;
  return `in ${Math.round(hrs / 24)} d`;
}

function plainClosedBy(by: string): string {
  return CLOSED_BY[by] ?? by.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Human-readable explanation of a strategy step so newcomers can follow the plan without reading code. */
function plainStepHint(step: { title: string; rule?: string | null; state: string }, interval?: string): string | null {
  const title = step.title.toLowerCase();
  const rule = (step.rule ?? "").toLowerCase();
  if (step.state === "watching") {
    return interval ? `Checks every ${interval} candle before placing an order.` : "Waiting for this market condition before acting.";
  }
  if (/\bbuy\b/.test(title) || rule.includes("buy")) {
    return "Places a paper market buy once the entry triggers.";
  }
  if (/manage position|protect|exit|stop|target/.test(title) || rule.includes("stop_loss")) {
    return "Sets the stop loss and watches take-profit or exit rules.";
  }
  if (/\bsell\b|\bclose\b/.test(title)) {
    return "Closes the position and locks in the result.";
  }
  return null;
}

function Stat({ label, value, title, tone, muted }: { label: string; value: string; title?: string; tone?: number; muted?: boolean }) {
  return (
    <div className="min-w-0 rounded-[10px] bg-black/[0.035] px-2.5 py-2" title={title}>
      <dt className="truncate text-[10.5px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className={`mt-0.5 truncate text-[14px] font-medium tabular-nums ${muted ? "text-[var(--agx-ink-3)]" : toneOf(tone)}`}>{value}</dd>
    </div>
  );
}

function Row({ label, value, title }: { label: string; value: React.ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-[12.5px]">
      <dt className="shrink-0 text-[var(--agx-ink-3)]">{label}</dt>
      <dd title={title} className="min-w-0 truncate text-right tabular-nums text-[var(--agx-ink)]">
        {value}
      </dd>
    </div>
  );
}

function FormulaDisclosure({ open, onToggle, rule }: { open: boolean; onToggle: () => void; rule: string }) {
  return (
    <div className="mt-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="agx-inline rounded-[5px] px-1 py-0.5 -ml-1 text-[11px] text-[var(--agx-ink-3)] transition-colors hover:bg-black/[0.045] hover:text-[var(--agx-ink-2)]"
      >
        {open ? "Hide formula" : "View formula"}
      </button>
      {open && (
        <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-[8px] bg-black/[0.04] px-2.5 py-2 font-mono-code text-[11px] leading-relaxed text-[var(--agx-ink-2)]">
          {rule}
        </pre>
      )}
    </div>
  );
}

/** Pinned top bar: clear human status + market context, never repeating the left thread's title. */
function Top({ title, sub, divided }: { title: string; sub?: string; divided: boolean }) {
  return (
    <div
      className={`relative z-[2] shrink-0 border-b px-4 pb-3 pt-4 transition-colors duration-200 ${
        divided ? "border-[var(--agx-hairline)]" : "border-transparent"
      }`}
    >
      <h2 className="truncate text-[15px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">{title}</h2>
      {sub && <p className="mt-0.5 truncate text-[12px] text-[var(--agx-ink-3)]">{sub}</p>}
    </div>
  );
}

export function MissionInspector({
  missionId,
  detail,
  now,
}: {
  missionId: string;
  detail: MissionDetailData | null;
  now: number;
}) {
  const [openRule, setOpenRule] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const toggle = (id: string) => setOpenRule((cur) => (cur === id ? null : id));

  if (!detail) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Top title={`Mission #${missionId}`} sub="Loading…" divided={false} />
        <p className="flex items-center gap-2 px-4 py-3 text-[12.5px] text-[var(--agx-ink-3)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading mission…
        </p>
      </div>
    );
  }

  const closed = detail.state === "closed";
  const verb = HERO_VERB[detail.state] ?? detail.state;
  const heroTitle = detail.pair ? (closed ? `${verb} · ${detail.pair}` : `${verb} ${detail.pair}`) : verb;
  const heroSub = [detail.interval ? `${detail.interval} candles` : null, detail.orbName].filter(Boolean).join(" · ");
  const baseSymbol = detail.pair?.split("/")[0]?.trim() || undefined;

  // Net P&L from the host is already net of fees — never subtract feesUsd again.
  const net =
    detail.realizedUsd !== undefined || detail.unrealizedUsd !== undefined
      ? (detail.realizedUsd ?? 0) + (closed ? 0 : (detail.unrealizedUsd ?? 0))
      : undefined;
  const netValue = net !== undefined ? signed(net) : detail.hasFills ? "Unpriced" : "—";

  const second: { label: string; value: string; tone?: number; muted?: boolean; title?: string } = closed
    ? {
        label: "Held",
        value: detail.closedAt !== undefined && detail.closedAt >= detail.createdAt ? formatHoldMs(detail.closedAt - detail.createdAt) : "—",
      }
    : {
        label: "Open P&L",
        value: detail.unrealizedUsd !== undefined ? signed(detail.unrealizedUsd) : "—",
        tone: detail.unrealizedUsd,
        muted: detail.unrealizedUsd === undefined,
        title: detail.realizedUsd !== undefined ? `Realized ${signed(detail.realizedUsd)}` : undefined,
      };

  const positionRows = [
    detail.entryPrice !== undefined && <Row key="entry" label="Entry" value={formatPrice(detail.entryPrice)} />,
    detail.markPrice !== undefined && <Row key="mark" label={closed ? "Exit" : "Mark"} value={formatPrice(detail.markPrice)} />,
    detail.qty !== undefined && <Row key="qty" label="Size" value={formatQty(detail.qty, baseSymbol)} />,
    detail.stopPrice !== undefined && <Row key="stop" label="Stop loss" value={formatPrice(detail.stopPrice)} />,
  ].filter(Boolean);

  const waiting = !closed ? detail.waitingOn : undefined;
  const waitingMatchesStep = Boolean(waiting && detail.steps.some((s) => s.id === waiting.id));
  const activeStepIndex = detail.steps.findIndex((s) => !closed && s.state === "watching");
  const doneCount = detail.steps.filter((s) => s.state === "done").length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Top title={heroTitle} sub={heroSub} divided={scrolled} />

      <div
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
        className="agx-fade-y agx-col-scroll relative min-h-0 flex-1 overflow-y-auto"
      >
        <div className="space-y-5 px-4 pb-5 pt-1">
          {/* Financials: progressive disclosure — only shown once the mission has actually traded */}
          {(detail.hasFills || positionRows.length > 0) && (
            <section className="space-y-3">
              <dl className="grid grid-cols-3 gap-1.5">
                <Stat
                  label="Net P&L"
                  value={netValue}
                  tone={net}
                  muted={net === undefined}
                  title={net === undefined ? "No priced result yet" : closed ? "Realized when closed" : "Realized plus open, after fees"}
                />
                <Stat {...second} />
                <Stat
                  label="Fees"
                  value={detail.feesUsd !== undefined ? formatUsd(detail.feesUsd) : "—"}
                  muted={detail.feesUsd === undefined}
                  title={detail.feesUsd !== undefined ? "Already included in Net P&L" : undefined}
                />
              </dl>
              {detail.hasFills && net === undefined && (
                <p className="text-[11.5px] text-[var(--agx-ink-3)]">Has fills, awaiting a market price to value them.</p>
              )}
              {detail.hasFills && net !== undefined && detail.feesUsd !== undefined && (
                <p className="text-[11.5px] text-[var(--agx-ink-3)]">Net P&L already includes fees.</p>
              )}
              {positionRows.length > 0 && (
                <dl className="divide-y divide-[var(--agx-hairline)] rounded-[12px] bg-white/75 px-3 py-1">
                  {positionRows}
                </dl>
              )}
            </section>
          )}

          {/* Closed mission outcome */}
          {closed && (detail.closedBy || detail.closedAt !== undefined) && (
            <section className="rounded-[12px] bg-white/80 px-3.5 py-2.5">
              <div className="text-[11px] font-medium text-[var(--agx-ink-3)]">Outcome</div>
              <dl className="mt-1 divide-y divide-[var(--agx-hairline)]">
                {detail.closedBy && <Row label="Ended by" value={plainClosedBy(detail.closedBy)} />}
                {!detail.hasFills && detail.closedAt !== undefined && detail.closedAt >= detail.createdAt && (
                  <Row label="Ran for" value={formatHoldMs(detail.closedAt - detail.createdAt)} />
                )}
                {detail.closedAt !== undefined && <Row label="Closed" value={clockTime(detail.closedAt)} />}
              </dl>
            </section>
          )}

          {/* Fallback standalone Waiting card only if waiting condition is not already represented in Steps */}
          {waiting && !waitingMatchesStep && (
            <section className="rounded-[14px] bg-white px-3.5 py-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.04]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--agx-ink-2)]">Up now</span>
                {detail.nextCheckAt !== undefined && (
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--agx-ink-3)]" title={clockTime(detail.nextCheckAt)}>
                    Next {timeUntil(detail.nextCheckAt, now)}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[13px] font-medium leading-snug text-[var(--agx-ink)] [overflow-wrap:anywhere]">{waiting.title}</p>
              {waiting.rule && (
                <FormulaDisclosure open={openRule === waiting.id} onToggle={() => toggle(waiting.id)} rule={waiting.rule} />
              )}
            </section>
          )}

          {/* Unified Plan: shows what is happening now + what happens next, with zero repetition */}
          {detail.steps.length > 0 && (
            <section>
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <h3 className="text-[12px] font-medium text-[var(--agx-ink-2)]">Plan</h3>
                {!closed && (
                  <span className="text-[11px] tabular-nums text-[var(--agx-ink-3)]">
                    {activeStepIndex >= 0 ? `Step ${activeStepIndex + 1} of ${detail.steps.length}` : `${doneCount} of ${detail.steps.length} done`}
                  </span>
                )}
              </div>

              <ol className="space-y-1.5">
                {detail.steps.map((step, i) => {
                  const current = !closed && step.state === "watching";
                  const done = !closed && step.state === "done";
                  const hint = !closed ? plainStepHint(step, detail.interval) : null;
                  const ruleText = current && waiting?.id === step.id ? (waiting.rule ?? step.rule) : step.rule;
                  const open = openRule === `step:${step.id}`;

                  if (current) {
                    return (
                      <li
                        key={step.id}
                        className="rounded-[14px] bg-white px-3.5 py-3 shadow-[0_1px_3px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.045]"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[11px] font-medium text-[var(--agx-ink-2)]">
                            {i + 1} · Up now
                          </span>
                          {detail.nextCheckAt !== undefined && (
                            <span
                              className="shrink-0 text-[11px] tabular-nums text-[var(--agx-ink-3)]"
                              title={`Next check at ${clockTime(detail.nextCheckAt)}${detail.lastCheckedAt ? ` · last checked ${timeAgo(detail.lastCheckedAt, now)}` : ""}`}
                            >
                              Checks {timeUntil(detail.nextCheckAt, now)} · {hm(detail.nextCheckAt)}
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-[13.5px] font-medium leading-snug text-[var(--agx-ink)] [overflow-wrap:anywhere]">
                          {step.title}
                        </p>
                        {hint && <p className="mt-1 text-[12px] leading-relaxed text-[var(--agx-ink-3)]">{hint}</p>}
                        {ruleText && <FormulaDisclosure open={open} onToggle={() => toggle(`step:${step.id}`)} rule={ruleText} />}
                      </li>
                    );
                  }

                  return (
                    <li
                      key={step.id}
                      className="flex gap-2.5 rounded-[12px] px-2.5 py-2"
                    >
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-[11px] tabular-nums text-[var(--agx-ink-3)]">
                        {done ? <Check className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={2} /> : i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={`min-w-0 text-[12.5px] leading-snug ${done || closed ? "text-[var(--agx-ink-2)]" : "text-[var(--agx-ink-2)]"}`}>
                            {step.title}
                          </span>
                          {done && <span className="shrink-0 text-[11px] text-[var(--agx-ink-3)]">Done</span>}
                        </div>
                        {hint && <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--agx-ink-3)]">{hint}</p>}
                        {ruleText && <FormulaDisclosure open={open} onToggle={() => toggle(`step:${step.id}`)} rule={ruleText} />}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          {/* Compact Run metadata — zero repeated info */}
          <section className="border-t border-[var(--agx-hairline)] pt-3">
            <dl className="divide-y divide-[var(--agx-hairline)]">
              {!closed && detail.lastCheckedAt !== undefined && (
                <Row label="Last checked" value={timeAgo(detail.lastCheckedAt, now)} title={clockTime(detail.lastCheckedAt)} />
              )}
              {detail.deploymentId !== undefined && (
                <Row
                  label="Deployment"
                  value={
                    detail.deploymentStatus
                      ? `#${detail.deploymentId} · ${DEPLOYMENT_STATUS[detail.deploymentStatus] ?? detail.deploymentStatus}`
                      : `#${detail.deploymentId}`
                  }
                />
              )}
              <Row label="Started" value={clockTime(detail.createdAt)} />
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
