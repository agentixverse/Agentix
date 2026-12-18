import { useEffect, useState } from "react";

/** Re-renders every `ms` so "2 min ago" labels stay fresh. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

export function timeAgo(at: number | string | undefined, now: number): string {
  if (at === undefined) return "never";
  const t = typeof at === "string" ? Date.parse(at) : at;
  if (!Number.isFinite(t)) return "unknown";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function clockTime(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return "—";
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  suffix = "",
  labels,
}: {
  value: T;
  options: T[];
  onChange: (v: T) => void;
  suffix?: string;
  labels?: Record<string, string>;
}) {
  return (
    <div className="agx-segmented inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-[10px] p-1">
      {options.map((o) => (
        <button
          key={String(o)}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className={`min-h-[34px] whitespace-nowrap rounded-[7px] px-2.5 text-[12px] font-medium tabular-nums transition-colors duration-150 sm:h-7 sm:min-h-0 ${
            value === o ? "bg-[var(--agx-ink)] text-white shadow-[0_1px_2px_rgba(25,23,24,0.16)]" : "text-[var(--agx-ink-2)] hover:bg-black/[0.04] hover:text-[var(--agx-ink)]"
          }`}
        >
          {labels?.[String(o)] ?? `${o}${suffix}`}
        </button>
      ))}
    </div>
  );
}

export function PageTitle({ title, sub, right }: { title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-center">
        <div className="min-w-0">
          {/* the title box reaches 6px past its text each side, so an in-place edit's background isn't clipped by the truncation */}
          <h1 className="-mx-1.5 truncate px-1.5 text-[28px] font-normal leading-tight tracking-[-0.03em] text-[var(--agx-ink)] sm:text-[34px]">{title}</h1>
          {sub && <div className="mt-0.5 text-[13.5px] text-[var(--agx-ink-2)]">{sub}</div>}
        </div>
      </div>
      {/* centred on the title's own line (28px / 34px type at 1.25 line height), not on the whole block */}
      {right && <div className="flex min-h-[35px] flex-wrap items-center gap-2 sm:min-h-[42.5px]">{right}</div>}
    </header>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="rounded-[16px] border border-dashed border-[var(--agx-hairline-strong)] px-5 py-6">
      <div className="text-[14px] font-medium text-[var(--agx-ink)]">{title}</div>
      <p className="mt-1 max-w-[560px] text-[13px] leading-relaxed text-[var(--agx-ink-2)]">{body}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Pill({
  children,
  onClick,
  dark,
  danger,
  disabled,
  title,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  dark?: boolean;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`${dark ? "agx-pill-dark font-medium" : "agx-pill"} inline-flex min-h-[40px] items-center gap-1.5 rounded-[9px] px-3.5 text-[12.5px] sm:h-[34px] sm:min-h-0`}
      style={!dark ? { color: danger ? "var(--agx-negative)" : "var(--agx-ink)" } : undefined}
    >
      {children}
    </button>
  );
}
