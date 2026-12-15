import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { AgentixCapability, AgentixInputSpec, AgentixRoomSpec, AgentixStrategyFile, CheckStrategyResult, PaperOrb, ThreadStatus } from "../types";
import { plainProblem } from "../lib/plain";

/**
 * The Setup card's editor: what a strategy is connected to (`uses`), the values it reads (`inputs`) and the streams it
 * listens to (`rooms`), per docs/reference/composer/uses-inputs-rooms.mdx. Like agentix-full's wiring inspector,
 * each connector says what it's bound to and whether that is there; every change is a new file, checked by the host.
 */

const sel = "h-8 rounded-[8px] bg-white/85 px-2 text-[12.5px] text-[var(--agx-ink)] outline-none ring-1 ring-[var(--agx-hairline-strong)] focus:ring-[var(--agx-ink)]";
const inp = `${sel} min-w-0 font-mono-code text-[12px]`;
const nameOk = (s: string) => /^[a-z][a-z0-9_]*$/.test(s) && !["sys", "scout", "user", "journal"].includes(s);

function Section({ title, hint, children, onAdd, addLabel }: { title: string; hint: string; children: React.ReactNode; onAdd?: () => void; addLabel?: string }) {
  return (
    <section className="border-t border-[var(--agx-hairline)] pt-3 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[12px] font-medium text-[var(--agx-ink)]">{title}</h3>
        {onAdd && (
          <button type="button" onClick={onAdd} className="inline-flex items-center gap-1 rounded-[7px] px-1.5 py-0.5 text-[12px] text-[var(--agx-ink-2)] hover:bg-black/[0.045] hover:text-[var(--agx-ink)]">
            <Plus className="h-3 w-3" /> {addLabel}
          </button>
        )}
      </div>
      <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--agx-ink-3)]">{hint}</p>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="shrink-0 rounded-[7px] p-1.5 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-negative)]">
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  );
}

/** A name field that renames on leave, refusing names the file format doesn't allow. */
function NameField({ value, taken, onRename, label }: { value: string; taken: string[]; onRename: (v: string) => void; label: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const bad = v !== value && (!nameOk(v) || taken.includes(v));
  return (
    <input
      aria-label={label}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => (v !== value && !bad ? onRename(v) : setV(value))}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className={`${inp} w-[6.5rem] ${bad ? "ring-[var(--agx-negative)]" : ""}`}
      title={bad ? "a-z, 0-9 and _, starting with a letter; not sys, scout, user or journal" : undefined}
    />
  );
}

/** Rename a key in an object, keeping its order. */
function rekey<T>(obj: Record<string, T>, from: string, to: string): Record<string, T> {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k === from ? to : k, v]));
}

function freshName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}_${i}`)) return `${base}_${i}`;
}

const inputType = (s: AgentixInputSpec) => String((s.schema as { type?: string }).type ?? "value");
const showDefault = (s: AgentixInputSpec) => (s.default === undefined ? "" : Array.isArray(s.default) ? s.default.join(", ") : String(s.default));
function readDefault(s: AgentixInputSpec, text: string): unknown {
  const t = text.trim();
  if (t === "") return undefined;
  const type = inputType(s);
  if (type === "assets") return t.split(",").map((x) => x.trim()).filter(Boolean);
  if (type === "number" || type === "integer") return Number(t);
  return t;
}

export function SetupPanel({
  strategy,
  threads,
  orbs,
  check,
  onEdit,
  focus,
}: {
  strategy: AgentixStrategyFile;
  threads: ThreadStatus[];
  orbs: PaperOrb[];
  check: CheckStrategyResult | null;
  onEdit: (next: AgentixStrategyFile) => void;
  /** one row to bring into view and mark, as "uses/main", "inputs/pair" or "rooms/bars" (clicked on the Setup card) */
  focus?: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-setup="${CSS.escape(focus)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el.classList.remove("agx-flash");
    void el.offsetWidth;
    el.classList.add("agx-flash");
  }, [focus]);
  const uses = strategy.uses ?? {};
  const inputs = strategy.inputs ?? {};
  const rooms = strategy.rooms ?? {};
  const markets = threads.filter((t) => t.kind === "network");
  const others = threads.filter((t) => t.kind !== "network");
  const put = (part: Partial<AgentixStrategyFile>) => onEdit({ ...strategy, ...part });
  const fileProblems = (check?.refusals ?? []).filter((r) => /^\/(uses|inputs|rooms)\b/.test(r.pointer ?? ""));
  const targetOf = (cap: AgentixCapability) => ("orb" in cap ? cap.orb : cap.thread);
  const assetInputs = Object.entries(inputs).filter(([, s]) => inputType(s) === "assets").map(([k]) => k);

  return (
    <div ref={box} className="space-y-4">
      {fileProblems.length > 0 && (
        <ul className="space-y-1 rounded-[10px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--agx-negative)]">
          {fileProblems.map((p, i) => (
            <li key={i}>
              <span className="font-mono-code">{p.pointer}</span>: {plainProblem(p)}
            </li>
          ))}
        </ul>
      )}

      <Section
        title="Connectors"
        hint="What this strategy can talk to. An orb handle trades through an account on that market; a thread handle reaches a tool or data thread."
        addLabel="Add"
        onAdd={() => {
          const t = others.find((x) => !Object.values(uses).some((c) => "thread" in c && c.thread === x.name)) ?? markets.find((m) => orbs.some((o) => o.thread === m.name));
          if (!t) return;
          const name = freshName(t.kind === "network" ? "main" : t.name.replace(/[^a-z0-9_]/g, "_"), Object.keys(uses));
          put({ uses: { ...uses, [name]: t.kind === "network" ? { orb: t.name } : { thread: t.name } } });
        }}
      >
        {Object.keys(uses).length === 0 && <p className="text-[12.5px] text-[var(--agx-ink-3)]">None yet.</p>}
        {Object.entries(uses).map(([handle, cap]) => {
          const isOrb = "orb" in cap;
          const target = targetOf(cap);
          const t = threads.find((x) => x.name === target);
          const onThis = orbs.filter((o) => o.thread === target);
          const ready = onThis.filter((o) => o.status === "connected");
          const status = !t
            ? { ok: false, text: `${target} isn't installed` }
            : isOrb
              ? ready.length
                ? { ok: true, text: `${ready.length === 1 ? ready[0]!.name : `${ready.length} orbs`} · connected` }
                : { ok: false, text: onThis.length ? "its orb isn't connected" : "no orb runs this market yet" }
              : { ok: true, text: `installed · v${t.version}` };
          return (
            <div key={handle} data-setup={`uses/${handle}`} className="rounded-[12px] bg-white/60 px-2.5 py-2 ring-1 ring-[var(--agx-hairline)]">
              <div className="flex items-center gap-1.5">
                <NameField label="Handle" value={handle} taken={Object.keys(uses)} onRename={(v) => put({ uses: rekey(uses, handle, v) })} />
                <select
                  aria-label={`What ${handle} connects to`}
                  value={`${isOrb ? "orb" : "thread"}:${target}`}
                  onChange={(e) => {
                    const [kind, name] = e.target.value.split(":") as ["orb" | "thread", string];
                    const keep = cap.in_test ? { in_test: cap.in_test } : {};
                    put({ uses: { ...uses, [handle]: kind === "orb" ? { orb: name, ...keep } : { thread: name, ...keep } } });
                  }}
                  className={`${sel} min-w-0 flex-1`}
                >
                  <optgroup label="Your orbs">
                    {orbs
                      .filter((o) => markets.some((m) => m.name === o.thread))
                      .filter((o, i, all) => all.findIndex((x) => x.thread === o.thread) === i)
                      .map((o) => {
                        const same = orbs.filter((x) => x.thread === o.thread);
                        return (
                          <option key={o.thread} value={`orb:${o.thread}`}>
                            {same.length === 1 ? o.name : same.map((x) => x.name).join(", ")}
                          </option>
                        );
                      })}
                  </optgroup>
                  <optgroup label="Thread">
                    {threads.map((m) => (
                      <option key={m.name} value={`thread:${m.name}`}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                  {!t && <option value={`${isOrb ? "orb" : "thread"}:${target}`}>{target} (not installed)</option>}
                  {t && isOrb && onThis.length === 0 && <option value={`orb:${target}`}>{target} (no orb yet)</option>}
                </select>
                <Remove
                  label={`Remove ${handle}`}
                  onClick={() => {
                    const next = { ...uses };
                    delete next[handle];
                    put({ uses: next });
                  }}
                />
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pl-0.5 text-[11.5px]">
                <span className={status.ok ? "text-[var(--agx-ink-2)]" : "text-[var(--agx-warning)]"}>{status.text}</span>
                <span className="text-[var(--agx-ink-3)]">
                  {t ? `${t.tools?.length ?? 0} tools · ${t.rooms?.length ?? 0} rooms` : ""}
                </span>
              </div>
              <label className="mt-1.5 flex items-center gap-2 pl-0.5 text-[11.5px] text-[var(--agx-ink-3)]">
                In replays
                <select
                  aria-label={`${handle} in replays`}
                  value={cap.in_test ?? "pass"}
                  onChange={(e) => {
                    const v = e.target.value as "pass" | "skip" | "block";
                    const next = { ...cap } as AgentixCapability & { in_test?: string };
                    if (v === "pass") delete next.in_test;
                    else next.in_test = v;
                    put({ uses: { ...uses, [handle]: next as AgentixCapability } });
                  }}
                  className={`${sel} h-7 text-[11.5px]`}
                >
                  <option value="pass">runs as usual</option>
                  <option value="skip">is skipped</option>
                  <option value="block">stops the replay</option>
                </select>
              </label>
            </div>
          );
        })}
      </Section>

      <Section
        title="Inputs"
        hint="Values the steps read by name. Fixed ones change only with a new version; deploy ones can be set each time you deploy."
        addLabel="Add"
        onAdd={() => {
          const name = freshName(assetInputs.length ? "value" : "pair", Object.keys(inputs));
          const spec: AgentixInputSpec = name === "pair" ? { schema: { type: "assets", mode: "spot" }, by: "fixed", default: [] } : { schema: { type: "number" }, by: "fixed", default: 0 };
          put({ inputs: { ...inputs, [name]: spec } });
        }}
      >
        {Object.keys(inputs).length === 0 && <p className="text-[12.5px] text-[var(--agx-ink-3)]">None yet. A strategy that trades needs a pair.</p>}
        {Object.entries(inputs).map(([name, spec]) => (
          <div key={name} data-setup={`inputs/${name}`} className="space-y-1.5 rounded-[12px] bg-white/60 px-2.5 py-2 ring-1 ring-[var(--agx-hairline)]">
            <div className="flex items-center gap-1.5">
            <NameField label="Input name" value={name} taken={Object.keys(inputs)} onRename={(v) => put({ inputs: rekey(inputs, name, v) })} />
            <select
              aria-label={`${name} type`}
              value={inputType(spec)}
              onChange={(e) => {
                const type = e.target.value;
                const schema = type === "assets" ? { type, mode: "spot" } : { type };
                put({ inputs: { ...inputs, [name]: { ...spec, schema, default: type === "assets" ? [] : type === "string" ? "" : 0 } } });
              }}
              className={`${sel} w-[5.5rem]`}
            >
              <option value="assets">pair</option>
              <option value="number">number</option>
              <option value="integer">whole</option>
              <option value="string">text</option>
            </select>
            <span className="flex-1" />
            <Remove
              label={`Remove ${name}`}
              onClick={() => {
                const next = { ...inputs };
                delete next[name];
                put({ inputs: next });
              }}
            />
            </div>
            <div className="flex items-center gap-1.5">
            <input
              key={`${name}:${showDefault(spec)}`}
              aria-label={`${name} value`}
              defaultValue={showDefault(spec)}
              placeholder={inputType(spec) === "assets" ? "spl:sol, spl:usdc" : "value"}
              onBlur={(e) => {
                const d = readDefault(spec, e.target.value);
                if (JSON.stringify(d) !== JSON.stringify(spec.default)) put({ inputs: { ...inputs, [name]: { ...spec, default: d } } });
              }}
              className={`${inp} flex-1`}
            />
            <select
              aria-label={`${name} set`}
              value={spec.by}
              onChange={(e) => put({ inputs: { ...inputs, [name]: { ...spec, by: e.target.value as "fixed" | "deploy" } } })}
              className={`${sel} w-[4.75rem]`}
            >
              <option value="fixed">fixed</option>
              <option value="deploy">deploy</option>
            </select>
            </div>
          </div>
        ))}
      </Section>

      <Section
        title="Rooms"
        hint="Streams the steps listen to, like price bars. Each comes from a connector and keeps its newest items."
        addLabel="Add"
        onAdd={() => {
          const from = Object.entries(uses).find(([, c]) => "orb" in c)?.[0] ?? Object.keys(uses)[0];
          if (!from) return;
          const target = targetOf(uses[from]!);
          const offered = threads.find((t) => t.name === target)?.rooms ?? [];
          const room = offered.find((r) => r.endsWith(".bar.1h")) ?? offered[0] ?? "";
          const spec: AgentixRoomSpec = { from, room, last: 100, wake: "each", ...(room.includes("{assets}") && assetInputs[0] ? { assets: [assetInputs[0]] } : {}) };
          put({ rooms: { ...rooms, [freshName(room.includes(".bar.") ? "bars" : "room", Object.keys(rooms))]: spec } });
        }}
      >
        {Object.keys(rooms).length === 0 && <p className="text-[12.5px] text-[var(--agx-ink-3)]">None yet. A step that waits on prices needs one.</p>}
        {Object.entries(rooms).map(([name, spec]) => {
          const target = uses[spec.from] ? targetOf(uses[spec.from]!) : undefined;
          const offered = threads.find((t) => t.name === target)?.rooms ?? [];
          const setRoom = (part: Partial<AgentixRoomSpec>) => put({ rooms: { ...rooms, [name]: { ...spec, ...part } } });
          return (
            <div key={name} data-setup={`rooms/${name}`} className="rounded-[12px] bg-white/60 px-2.5 py-2 ring-1 ring-[var(--agx-hairline)]">
              <div className="flex items-center gap-1.5">
                <NameField label="Room name" value={name} taken={Object.keys(rooms)} onRename={(v) => put({ rooms: rekey(rooms, name, v) })} />
                <span className="text-[11.5px] text-[var(--agx-ink-3)]">from</span>
                <select aria-label={`${name} from`} value={spec.from} onChange={(e) => setRoom({ from: e.target.value })} className={`${sel} min-w-0 flex-1`}>
                  {Object.keys(uses).map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                  {!uses[spec.from] && <option value={spec.from}>{spec.from} (missing)</option>}
                </select>
                <Remove
                  label={`Remove ${name}`}
                  onClick={() => {
                    const next = { ...rooms };
                    delete next[name];
                    put({ rooms: next });
                  }}
                />
              </div>
              <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5">
                <select aria-label={`${name} room`} value={spec.room} onChange={(e) => setRoom({ room: e.target.value })} className={`${sel} min-w-0 font-mono-code text-[11.5px]`}>
                  {offered.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                  {!offered.includes(spec.room) && <option value={spec.room}>{spec.room || "pick a room"}</option>}
                </select>
                {spec.room.includes("{assets}") ? (
                  <select
                    aria-label={`${name} pair`}
                    value={typeof spec.assets?.[0] === "string" ? (spec.assets[0] as string) : ""}
                    onChange={(e) => setRoom({ assets: e.target.value ? [e.target.value] : undefined })}
                    className={`${sel} w-[5.5rem]`}
                  >
                    <option value="">pair…</option>
                    {assetInputs.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span />
                )}
                <label className="flex items-center gap-1 text-[11.5px] text-[var(--agx-ink-3)]">
                  keep
                  <input
                    key={`${name}:${spec.last}`}
                    aria-label={`${name} keeps`}
                    defaultValue={String(spec.last)}
                    onBlur={(e) => {
                      const n = Math.max(1, Math.round(Number(e.target.value) || 1));
                      if (n !== spec.last) setRoom({ last: n });
                    }}
                    className={`${inp} w-[3.5rem]`}
                  />
                </label>
              </div>
            </div>
          );
        })}
      </Section>

    </div>
  );
}
