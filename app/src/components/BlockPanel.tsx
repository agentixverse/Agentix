import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { AgentixNode, AgentixStrategyFile, CheckStrategyResult, ThreadStatus } from "../types";
import { plainProblem } from "../lib/plain";
import { KINDS, addAfter, addInside, find, isGroup, move, newNode, position, remove, replace, type Kind } from "../lib/tree";

/** The tools a `call` can name: for each connector in `uses`, its own tools; an orb also has its money tools. */
function toolOptions(strategy: AgentixStrategyFile, threads: ThreadStatus[]): string[] {
  const out: string[] = [];
  for (const [handle, cap] of Object.entries(strategy.uses ?? {})) {
    const name = "orb" in cap ? cap.orb : cap.thread;
    if ("orb" in cap) out.push(...["trade", "close", "cancel", "amend"].map((t) => `${handle}.${t}`));
    for (const t of threads.find((x) => x.name === name)?.tools ?? []) out.push(`${handle}.${t}`);
  }
  return out;
}

/** A menu of block kinds in plain words; picking one calls `onPick`. */
export function KindMenu({ label, onPick, dark }: { label: string; onPick: (k: Kind) => void; dark?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div ref={box} className="relative inline-block">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] ${dark ? "agx-pill-dark font-medium" : "agx-pill text-[var(--agx-ink)]"}`}
      >
        <Plus className="h-3.5 w-3.5" /> {label}
      </button>
      {open && (
        <ul role="menu" className="agx-sheet agx-enter absolute left-0 top-[calc(100%+6px)] z-30 w-[250px] rounded-[14px] p-1.5">
          {KINDS.map((k) => (
            <li key={k.kind}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onPick(k.kind);
                }}
                className="w-full rounded-[9px] px-2.5 py-1.5 text-left hover:bg-black/[0.045]"
              >
                <span className="block text-[13px] text-[var(--agx-ink)]">{k.label}</span>
                <span className="block text-[11.5px] text-[var(--agx-ink-3)]">{k.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const fieldCls = "w-full rounded-[9px] bg-white/85 px-2.5 py-1.5 text-[12.5px] text-[var(--agx-ink)] outline-none ring-1 ring-[var(--agx-hairline-strong)] placeholder:text-[var(--agx-ink-3)] focus:ring-[var(--agx-ink)]";
const codeCls = `${fieldCls} font-mono-code text-[12px] leading-relaxed`;

/** A text field that hands its value over when you leave it (or press Enter on a single line). */
function Field({ label, value, onCommit, code, multi, placeholder, list }: { label: string; value: string; onCommit: (v: string) => void; code?: boolean; multi?: boolean; placeholder?: string; list?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = () => v !== value && onCommit(v);
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] text-[var(--agx-ink-3)]">{label}</span>
      {multi ? (
        <textarea rows={3} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={done} className={`${code ? codeCls : fieldCls} resize-y`} />
      ) : (
        <input value={v} list={list} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === "Enter" && done()} className={code ? codeCls : fieldCls} />
      )}
    </label>
  );
}

function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-[12.5px] text-[var(--agx-ink)]">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--agx-ink)]" />
      {label}
    </label>
  );
}

/** Named values (let, set, or a group's state): one row per name, each a formula. */
function Values({ label, values, onChange }: { label: string; values: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const rows = Object.entries(values);
  return (
    <div>
      <span className="mb-1 block text-[11.5px] text-[var(--agx-ink-3)]">{label}</span>
      <div className="space-y-1.5">
        {rows.map(([k, f], i) => (
          <div key={i} className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-1.5">
            <input
              defaultValue={k}
              aria-label="Name"
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (!name || name === k) return;
                const next: Record<string, string> = {};
                for (const [kk, vv] of rows) next[kk === k ? name : kk] = vv;
                onChange(next);
              }}
              className={codeCls}
            />
            <input defaultValue={f} aria-label={`Formula for ${k}`} placeholder="formula" onBlur={(e) => e.target.value !== f && onChange({ ...values, [k]: e.target.value })} className={codeCls} />
            <button
              type="button"
              aria-label={`Remove ${k}`}
              onClick={() => {
                const next = { ...values };
                delete next[k];
                onChange(next);
              }}
              className="rounded-[7px] p-1.5 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-negative)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => {
          let i = rows.length + 1;
          while (`value_${i}` in values) i++;
          onChange({ ...values, [`value_${i}`]: "" });
        }}
        className="mt-1.5 rounded-[7px] px-1.5 py-0.5 text-[12px] text-[var(--agx-ink-2)] hover:bg-black/[0.045] hover:text-[var(--agx-ink)]"
      >
        + Add a value
      </button>
    </div>
  );
}

/** A JSON value edited as text; applied when it parses, otherwise the parse error shows under it. */
function JsonField({ label, value, onCommit }: { label: string; value: unknown; onCommit: (v: Record<string, unknown>) => void }) {
  const text = JSON.stringify(value ?? {}, null, 2);
  const [v, setV] = useState(text);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => setV(text), [text]);
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] text-[var(--agx-ink-3)]">{label}</span>
      <textarea
        rows={5}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          try {
            const parsed = JSON.parse(v) as unknown;
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it must be an object: { … }");
            setBad(null);
            if (JSON.stringify(parsed) !== JSON.stringify(value ?? {})) onCommit(parsed as Record<string, unknown>);
          } catch (e) {
            setBad(e instanceof Error ? e.message : "not valid JSON");
          }
        }}
        className={`${codeCls} resize-y`}
      />
      {bad && <span className="mt-1 block text-[11.5px] text-[var(--agx-negative)]">Not applied: {bad}</span>}
    </label>
  );
}

/**
 * The side panel's Block tab: the selected block's fields in plain words, the host's problems with it, and the
 * moves (add after, add inside, up, down, delete). Every change is a new file, handed to `onEdit` (checked there).
 */
export function BlockPanel({
  strategy,
  selected,
  check,
  threads,
  onEdit,
  onSelect,
}: {
  strategy: AgentixStrategyFile;
  selected: string | null;
  check: CheckStrategyResult | null;
  threads: ThreadStatus[];
  onEdit: (next: AgentixStrategyFile) => void;
  onSelect: (id: string | null) => void;
}) {
  const at = selected ? find(strategy.tree, selected) : null;
  if (!at) {
    return (
      <div className="space-y-3 text-[13px] leading-relaxed text-[var(--agx-ink-3)]">
        <p>Click a step on the canvas to change it here.</p>
        <KindMenu
          label="Add a step"
          dark
          onPick={(k) => {
            const n = newNode(strategy.tree, k);
            onEdit(addInside(strategy, strategy.tree.id, n));
            onSelect(n.id);
          }}
        />
      </div>
    );
  }
  const n = at.node;
  const set = (next: AgentixNode) => onEdit(replace(strategy, n.id, next));
  const pos = position(strategy.tree, n.id);
  const problems = (check?.refusals ?? []).filter((r) => r.block === n.id);
  const warnings = (check?.warnings ?? []).filter((w) => w.block === n.id);
  const kindWord = KINDS.find((k) => k.kind === n.kind)?.label ?? n.kind;
  const tools = n.kind === "call" ? toolOptions(strategy, threads) : [];

  return (
    <div className="space-y-4">
      <div>
        <p className="text-[11px] text-[var(--agx-ink-3)]">
          {kindWord} · <span className="font-mono-code">{n.id}</span>
        </p>
        <div className="mt-2">
          <Field label="Name on the canvas" value={n.title ?? ""} placeholder={n.id.replace(/[_-]+/g, " ")} onCommit={(t) => set({ ...n, title: t.trim() || undefined } as AgentixNode)} />
        </div>
      </div>

      {(problems.length > 0 || warnings.length > 0) && (
        <ul className="space-y-1 rounded-[10px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--agx-negative)]">
          {problems.map((p, i) => (
            <li key={`p${i}`}>{plainProblem(p)}</li>
          ))}
          {warnings.map((w, i) => (
            <li key={`w${i}`} className="text-[var(--agx-warning)]">
              {w.reason}
            </li>
          ))}
        </ul>
      )}

      {n.kind === "wait" && (
        <>
          <Field label="Wait until" code multi value={n.if} placeholder="e.g. bars.body[0].close < 140" onCommit={(v) => set({ ...n, if: v })} />
          <Check label="Commit the mission here" value={n.commit === true} onChange={(c) => set({ ...n, commit: c ? true : undefined } as AgentixNode)} />
        </>
      )}
      {(n.kind === "let" || n.kind === "set") && <Values label={n.kind === "let" ? "Values to name" : "Values to update"} values={n.values} onChange={(v) => set({ ...n, values: v })} />}
      {n.kind === "call" && (
        <>
          <Field label="Tool" code value={n.tool} list={`tools-${n.id}`} placeholder="e.g. main.trade" onCommit={(v) => set({ ...n, tool: v.trim() })} />
          <datalist id={`tools-${n.id}`}>
            {tools.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <JsonField label="What to send it (JSON)" value={n.input} onCommit={(v) => set({ ...n, input: v })} />
          <Field label="Save the reply as" code value={n.as ?? ""} placeholder="optional" onCommit={(v) => set({ ...n, as: v.trim() || undefined } as AgentixNode)} />
          <div className="grid grid-cols-2 gap-2">
            <Field label="Deadline" code value={n.deadline ?? ""} placeholder="e.g. 30s" onCommit={(v) => set({ ...n, deadline: v.trim() || undefined } as AgentixNode)} />
            <Field label="Retries" code value={n.retries === undefined ? "" : String(n.retries)} placeholder="0" onCommit={(v) => set({ ...n, retries: v.trim() === "" ? undefined : Number(v) } as AgentixNode)} />
          </div>
          <Check label="Keep going if it fails" value={n.try === true} onChange={(c) => set({ ...n, try: c ? true : undefined } as AgentixNode)} />
          <Check label="Commit the mission here" value={n.commit === true} onChange={(c) => set({ ...n, commit: c ? true : undefined } as AgentixNode)} />
        </>
      )}
      {n.kind === "if" && <Field label="If" code multi value={n.if} placeholder="e.g. rsi < 30" onCommit={(v) => set({ ...n, if: v })} />}
      {n.kind === "watch" && (
        <>
          <Field label="Watch" code value={n.on} placeholder="what to re-run on, e.g. bars" onCommit={(v) => set({ ...n, on: v })} />
          <Field label="Only when" code value={n.if ?? ""} placeholder="optional formula" onCommit={(v) => set({ ...n, if: v.trim() || undefined } as AgentixNode)} />
        </>
      )}
      {isGroup(n) && n.kind !== "if" && "children" in n && <p className="text-[12px] text-[var(--agx-ink-3)]">{n.children.length} {n.children.length === 1 ? "step" : "steps"} inside</p>}
      {n.kind === "if" && (
        <p className="text-[12px] text-[var(--agx-ink-3)]">
          Then: {n.then.length} {n.then.length === 1 ? "step" : "steps"} · Else: {n.else?.length ?? 0}
        </p>
      )}

      <div className="flex flex-wrap gap-1.5 border-t border-[var(--agx-hairline)] pt-3">
        {!pos.root && (
          <KindMenu
            label="Step after"
            onPick={(k) => {
              const m = newNode(strategy.tree, k);
              onEdit(addAfter(strategy, n.id, m));
              onSelect(m.id);
            }}
          />
        )}
        {isGroup(n) && (
          <KindMenu
            label={n.kind === "if" ? "Add to Then" : "Step inside"}
            onPick={(k) => {
              const m = newNode(strategy.tree, k);
              onEdit(addInside(strategy, n.id, m));
              onSelect(m.id);
            }}
          />
        )}
        {n.kind === "if" && (
          <KindMenu
            label="Add to Else"
            onPick={(k) => {
              const m = newNode(strategy.tree, k);
              onEdit(addInside(strategy, n.id, m, "else"));
              onSelect(m.id);
            }}
          />
        )}
        {!pos.root && (
          <span className="ml-auto flex gap-0.5">
            <button type="button" aria-label="Move up" disabled={pos.first} onClick={() => onEdit(move(strategy, n.id, -1))} className="rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-ink)] disabled:opacity-30">
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button type="button" aria-label="Move down" disabled={pos.last} onClick={() => onEdit(move(strategy, n.id, 1))} className="rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-ink)] disabled:opacity-30">
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Delete this step"
              onClick={() => {
                onEdit(remove(strategy, n.id));
                onSelect(null);
              }}
              className="rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-negative)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

/** The whole file as JSON: edit freely, then apply; it must parse, and the host checks what you apply. */
export function JsonPanel({ strategy, onEdit }: { strategy: AgentixStrategyFile; onEdit: (next: AgentixStrategyFile) => void }) {
  const text = JSON.stringify(strategy, null, 2);
  const [v, setV] = useState(text);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => setV(text), [text]);
  const changed = v !== text;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <textarea aria-label="Strategy file as JSON" spellCheck={false} value={v} onChange={(e) => setV(e.target.value)} className={`${codeCls} min-h-[320px] flex-1 resize-none text-[11.5px]`} />
      {bad && <p className="text-[11.5px] text-[var(--agx-negative)]">Not applied: {bad}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" disabled={!changed} onClick={() => (setV(text), setBad(null))} className="agx-pill h-8 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)] disabled:opacity-40">
          Reset
        </button>
        <button
          type="button"
          disabled={!changed}
          onClick={() => {
            try {
              const parsed = JSON.parse(v) as AgentixStrategyFile;
              if (!parsed || typeof parsed !== "object" || !parsed.tree) throw new Error("a strategy file needs at least a tree");
              setBad(null);
              onEdit(parsed);
            } catch (e) {
              setBad(e instanceof Error ? e.message : "not valid JSON");
            }
          }}
          className="agx-pill-dark h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium disabled:opacity-40"
        >
          Apply
        </button>
      </div>
    </div>
  );
}
