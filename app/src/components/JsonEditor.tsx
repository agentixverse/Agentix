import { useEffect, useMemo, useState } from "react";

/**
 * JSON you can edit, coloured as you type, with line numbers: the selected step's own JSON, or the whole file when
 * the Setup card is selected. Ported in spirit from agentix-full's developer view (highlighted JSON, line numbers,
 * copy), made editable: it rests on the page's own surface; once you type, a floating bar offers Reset and Apply
 * (Apply hands the parsed value on and the host checks it).
 * The colours come from a small JSON tokenizer; a transparent textarea sits exactly over the coloured text.
 */

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g;

function paint(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let at = 0;
  let k = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    const [all, str, colon, lit, num] = m;
    const color = str ? (colon ? "var(--agx-ink)" : "#1d7a58") : lit ? "#a46113" : num ? "#3f6fd8" : "var(--agx-ink-3)";
    out.push(
      <span key={k++} style={{ color }}>
        {str ?? all}
      </span>,
    );
    if (colon) out.push(colon);
    at = m.index! + all.length;
  }
  out.push(text.slice(at));
  return out;
}

const LINE = 18;

export function JsonEditor<T>({ value, label, onApply, check }: { value: T; label: string; onApply: (v: T) => void; check?: (v: unknown) => string | null }) {
  const text = useMemo(() => JSON.stringify(value, null, 2), [value]);
  const [v, setV] = useState(text);
  const [bad, setBad] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setV(text);
    setBad(null);
  }, [text]);
  const lines = v.split("\n");
  const widest = Math.max(...lines.map((l) => l.length));
  const changed = v !== text;
  const painted = useMemo(() => paint(v), [v]);

  const apply = () => {
    try {
      const parsed = JSON.parse(v) as unknown;
      const why = check?.(parsed);
      if (why) throw new Error(why);
      setBad(null);
      onApply(parsed as T);
    } catch (e) {
      setBad(e instanceof Error ? e.message : "not valid JSON");
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="group relative flex min-h-0 flex-1 flex-col">
      <div className="agx-tile-scroll agx-tile-scroll-top min-h-0 flex-1 overflow-auto">
        <div className="relative flex min-w-max font-mono-code text-[11.5px]" style={{ lineHeight: `${LINE}px` }}>
          <div aria-hidden className="select-none py-4 pl-4 pr-3 text-right text-[var(--agx-ink-3)]">
            {lines.map((_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <div className="relative py-4 pl-1 pr-5">
            <pre aria-hidden className="m-0 whitespace-pre font-[inherit] text-[var(--agx-ink)]">
              {painted}
              {"\n"}
            </pre>
            <textarea
              aria-label={label}
              spellCheck={false}
              wrap="off"
              value={v}
              onChange={(e) => setV(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Tab") {
                  e.preventDefault();
                  const t = e.currentTarget;
                  const s = t.selectionStart;
                  setV(v.slice(0, s) + "  " + v.slice(t.selectionEnd));
                  requestAnimationFrame(() => t.setSelectionRange(s + 2, s + 2));
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") apply();
              }}
              className="absolute inset-0 resize-none overflow-hidden border-0 bg-transparent py-4 pl-1 pr-5 font-[inherit] text-transparent caret-[var(--agx-ink)] outline-none selection:bg-black/15"
              style={{ lineHeight: `${LINE}px`, width: `max(100%, ${widest + 6}ch)` }}
            />
          </div>
        </div>
      </div>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(v).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            });
          }}
          className="absolute right-3 top-3 z-[2] rounded-[7px] bg-white/95 px-2 py-0.5 text-[11px] text-[var(--agx-ink-2)] opacity-0 shadow-sm ring-1 ring-[var(--agx-hairline)] transition-opacity hover:text-[var(--agx-ink)] group-hover:opacity-100"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {/* only once you've typed: what to do with the change, floating over the bottom of the file */}
      {changed && (
        <div className="agx-sheet agx-enter absolute bottom-3 left-1/2 z-[3] flex -translate-x-1/2 items-center gap-2 rounded-[12px] py-1.5 pl-3.5 pr-1.5 text-[12px]">
          <span className={bad ? "max-w-[320px] truncate text-[var(--agx-negative)]" : "text-[var(--agx-ink-2)]"} title={bad ?? undefined}>
            {bad ? `Not applied: ${bad}` : "Changes not applied · ⌘↵"}
          </span>
          <button type="button" onClick={() => (setV(text), setBad(null))} className="agx-pill h-8 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]">
            Reset
          </button>
          <button type="button" onClick={apply} className="agx-pill-dark h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium">
            Apply
          </button>
        </div>
      )}
    </div>
  );
}
