import { useState } from "react";

/**
 * Limits on a sector or an orb, read and edited in place. The door checks them on every new order;
 * none of them ever stops a strategy selling what it holds (docs/reference/laws/policy.mdx).
 * USD amounts travel as whole units of 1e-8 USD.
 */
export type LimitField = { key: string; label: string; usd?: boolean };

export const SECTOR_LIMITS: LimitField[] = [
  { key: "max_trades_per_day", label: "Trades a day" },
  { key: "max_trades_per_run", label: "Trades per mission" },
  { key: "max_open_missions", label: "Missions holding at once" },
  { key: "max_out_per_day", label: "Spent a day", usd: true },
  { key: "reserve_floor_usd", label: "Cash always kept", usd: true },
];

export const ORB_LIMITS: LimitField[] = [
  { key: "max_per_trade", label: "Per trade", usd: true },
  { key: "max_position", label: "Held at once", usd: true },
  { key: "max_trades_per_day", label: "Trades a day" },
  { key: "max_out_per_day", label: "Spent a day", usd: true },
];

const E8 = 100_000_000n;

function read(policy: Record<string, unknown>, f: LimitField): string {
  const v = policy[f.key];
  if (v === undefined || v === null) return "";
  if (f.usd) {
    const amount = typeof v === "object" ? (v as { amount?: string }).amount : String(v);
    if (!amount || !/^\d+$/.test(amount)) return "";
    const n = BigInt(amount);
    const cents = (n % E8) / 1_000_000n;
    return cents ? `${n / E8}.${String(cents).padStart(2, "0")}` : String(n / E8);
  }
  return String(v);
}

function write(f: LimitField, text: string): unknown {
  if (f.usd) {
    const [whole = "0", frac = ""] = text.split(".");
    return { asset: "fiat:usd", amount: String(BigInt(whole) * E8 + BigInt((frac + "00000000").slice(0, 8))) };
  }
  return Number(text);
}

const shown = (f: LimitField, v: string) => (f.usd ? `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : Number(v).toLocaleString("en-US"));

/**
 * What a limits change did, old → new, in the field names people set them by: "Per trade none → $5".
 * `before` is the policy the previous change of the same scope left (empty when there was none).
 */
export function limitChanges(kind: "sector" | "orb", before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const fields = kind === "orb" ? ORB_LIMITS : SECTOR_LIMITS;
  const out: string[] = [];
  for (const f of fields) {
    const a = read(before, f);
    const b = read(after, f);
    if (a !== b) out.push(`${f.label} ${a ? shown(f, a) : "none"} → ${b ? shown(f, b) : "none"}`);
  }
  return out;
}

export function LimitsEditor({
  title,
  fields,
  policy,
  onSave,
  note,
}: {
  title: string;
  /** a line under the limits, when not editing */
  note?: string;
  fields: LimitField[];
  policy: Record<string, unknown>;
  onSave: (next: Record<string, unknown>) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = fields.filter((f) => read(policy, f) !== "");

  const begin = () => {
    setError(null);
    setDraft(Object.fromEntries(fields.map((f) => [f.key, read(policy, f)])));
  };
  const bad = draft ? fields.find((f) => draft[f.key]!.trim() !== "" && !(f.usd ? /^\d+(\.\d{1,2})?$/ : /^\d+$/).test(draft[f.key]!.trim())) : undefined;

  const save = async () => {
    if (!draft || bad) return;
    const next: Record<string, unknown> = { ...policy };
    for (const f of fields) {
      const t = draft[f.key]!.trim();
      if (t === "") delete next[f.key];
      else next[f.key] = write(f, t);
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(next);
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the limits");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">{title}</h2>
        {!draft && (
          <button type="button" onClick={begin} className="-mx-1.5 -my-0.5 inline-flex min-h-[36px] items-center rounded-[7px] px-1.5 py-0.5 text-[12px] text-[var(--agx-ink-2)] transition-colors hover:bg-black/[0.045] hover:text-[var(--agx-ink)] sm:min-h-0">
            {set.length ? "Edit" : "Set limits"}
          </button>
        )}
      </div>

      {!draft ? (
        set.length === 0 ? (
          <p className="mt-2 text-[13.5px] text-[var(--agx-ink)]">No limits.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {set.map((f) => (
              <li key={f.key} className="flex items-baseline justify-between gap-4 text-[13.5px]">
                <span className="text-[var(--agx-ink-2)]">{f.label}</span>
                <span className="tabular-nums text-[var(--agx-ink)]">{shown(f, read(policy, f))}</span>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {!draft && note && <p className="mt-2 text-[12.5px] text-[var(--agx-ink-3)]">{note}</p>}
      {draft && (
        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setDraft(null);
          }}
        >
          <ul className="space-y-1.5">
            {fields.map((f) => (
              <li key={f.key}>
                <label className="flex items-center justify-between gap-4 text-[13.5px]">
                  <span className="text-[var(--agx-ink-2)]">{f.label}</span>
                  <span className="relative">
                    {f.usd && <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[13px] text-[var(--agx-ink-3)]">$</span>}
                    <input
                      inputMode={f.usd ? "decimal" : "numeric"}
                      value={draft[f.key]}
                      onChange={(e) => setDraft((d) => ({ ...d!, [f.key]: e.target.value }))}
                      placeholder="No limit"
                      aria-invalid={bad?.key === f.key || undefined}
                      className={`h-8 w-[7.5rem] rounded-[9px] bg-white/85 pr-2.5 text-right text-[13px] tabular-nums text-[var(--agx-ink)] outline-none ring-1 placeholder:text-[var(--agx-ink-3)] focus:ring-[var(--agx-ink)] ${f.usd ? "pl-5" : "pl-2.5"} ${bad?.key === f.key ? "ring-[var(--agx-negative)]" : "ring-[var(--agx-hairline-strong)]"}`}
                    />
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--agx-ink-3)]">
            {bad ? (
              <span className="text-[var(--agx-negative)]">{bad.label}: {bad.usd ? "dollars, up to two decimals" : "a whole number"}.</span>
            ) : (
              "Leave a box empty for no limit. Checked on every new buy; selling what a strategy holds is never blocked."
            )}
          </p>
          {error && <p className="mt-1.5 text-[12px] text-[var(--agx-negative)]">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setDraft(null)} className="agx-pill h-8 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]">
              Cancel
            </button>
            <button type="submit" disabled={saving || !!bad} className="agx-pill-dark h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium disabled:opacity-40">
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
