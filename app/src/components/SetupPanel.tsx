import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Download, Trash2 } from "lucide-react";
import type { AgentixCapability, AgentixInputSpec, AgentixRoomSpec, AgentixStrategyFile, CheckStrategyResult, PaperOrb, ThreadStatus } from "../types";
import { plainProblem } from "../lib/plain";
import { SECTION_WORDS, inputType, readBy, removeItem, renameItem, setupItems, type Section } from "../lib/setup";

/**
 * The Details tab's setup: what a strategy connects to (`uses`), the values it reads (`inputs`) and the streams it
 * listens to (`rooms`), per docs/reference/composer/uses-inputs-rooms.mdx.
 * - `SetupSummary`: nothing picked. The description (editable) and every item as a pill; a pill opens its page.
 * - `SetupItemPage`: one item on its own page with a back bar, after agentix-full's source panel (live-details.tsx
 *   LiveSourcePanel): its settings as rows, what each choice means, the steps that read it, and Remove.
 * Every change is a new file, checked by the host.
 */

const sel = "h-8 w-full rounded-[8px] bg-white/85 px-2.5 text-[12.5px] text-[var(--agx-ink)] outline-none ring-1 ring-[var(--agx-hairline-strong)] focus:ring-[var(--agx-ink)]";
const inp = "h-8 w-full min-w-0 rounded-[8px] bg-white/85 px-2.5 font-mono-code text-[12px] text-[var(--agx-ink)] outline-none ring-1 ring-[var(--agx-hairline-strong)] focus:ring-[var(--agx-ink)]";
const nameOk = (s: string) => /^[a-z][a-z0-9_]*$/.test(s) && !["sys", "scout", "user", "journal"].includes(s);

export function SetupPill({ name, says, onClick }: { name: string; says: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${name} · ${says}`}
      className="min-w-0 max-w-full truncate rounded-[8px] bg-black/[0.05] px-2 py-1 text-left text-[12px] text-[var(--agx-ink-2)] transition-colors hover:bg-black/[0.09] hover:text-[var(--agx-ink)]"
    >
      <span className="font-mono-code text-[11.5px] text-[var(--agx-ink)]">{name}</span>
      {says ? <span> · {says}</span> : null}
    </button>
  );
}

/** A text area that grows with its text and keeps a change when you leave it. Reads as plain text until hovered or
 * clicked, the same as the title's in-place edit. */
function Description({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setV(value), [value]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  return (
    <textarea
      ref={ref}
      aria-label="Description"
      rows={1}
      value={v}
      placeholder="Add a description: what it buys, when, and how it gets out."
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== value && onCommit(v.trim())}
      className="-mx-1.5 block w-[calc(100%+12px)] resize-none overflow-hidden rounded-[8px] bg-transparent px-1.5 py-0.5 text-[13px] leading-relaxed text-[var(--agx-ink-2)] outline-none transition-colors placeholder:text-[var(--agx-ink-3)] hover:bg-black/[0.045] focus:bg-black/[0.045] focus:text-[var(--agx-ink)]"
    />
  );
}

export function SetupSummary({
  strategy,
  orbs,
  check,
  editable,
  onEdit,
  onOpen,
  onDownload,
}: {
  strategy: AgentixStrategyFile;
  orbs: PaperOrb[];
  /** save the strategy file (.json) to this computer */
  onDownload: () => void;
  check: CheckStrategyResult | null;
  /** false while it runs: the description shows as text */
  editable: boolean;
  onEdit: (next: AgentixStrategyFile) => void;
  onOpen: (key: string) => void;
}) {
  const items = setupItems(strategy, orbs);
  const fileProblems = (check?.refusals ?? []).filter((r) => /^\/(uses|inputs|rooms)\b/.test(r.pointer ?? ""));
  return (
    <div className="space-y-4">
      <p className="text-[12px] leading-relaxed text-[var(--agx-ink-3)]">What this strategy connects to, the values it reads and the streams it listens to.</p>
      <section>
        <h3 className="mb-1.5 text-[12px] font-medium text-[var(--agx-ink)]">Description</h3>
        {editable ? (
          <Description value={strategy.directions ?? ""} onCommit={(t) => onEdit({ ...strategy, directions: t })} />
        ) : (
          <p className="text-[13px] leading-relaxed text-[var(--agx-ink-2)]">{strategy.directions || "No description."}</p>
        )}
      </section>
      {fileProblems.length > 0 && (
        <ul className="space-y-1 rounded-[10px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--agx-negative)]">
          {fileProblems.map((p, i) => (
            <li key={i}>{plainProblem(p)}</li>
          ))}
        </ul>
      )}
      {(Object.keys(items) as Section[]).map((section) => (
        <section key={section}>
          <h3 className="mb-1.5 text-[12px] font-medium text-[var(--agx-ink)]">
            {SECTION_WORDS[section].title} <span className="font-normal tabular-nums text-[var(--agx-ink-3)]">{items[section].length}</span>
          </h3>
          {items[section].length === 0 ? (
            <p className="text-[12.5px] text-[var(--agx-ink-3)]">None yet. Add one from the Setup card on the tree.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {items[section].map((it) => (
                <SetupPill key={it.key} name={it.name} says={it.says} onClick={() => onOpen(it.key)} />
              ))}
            </div>
          )}
        </section>
      ))}
      <section className="border-t border-[var(--agx-hairline)] pt-3">
        <button type="button" onClick={onDownload} className="-mx-1.5 inline-flex items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[12.5px] text-[var(--agx-ink-2)] hover:bg-black/[0.045] hover:text-[var(--agx-ink)]">
          <Download className="h-3.5 w-3.5" /> Download the strategy file
        </button>
      </section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2 py-1">
      <dt className="text-[12px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className="min-w-0 text-[12.5px] text-[var(--agx-ink)]">{children}</dd>
    </div>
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
      className={`${inp} ${bad ? "ring-[var(--agx-negative)]" : ""}`}
      title={bad ? "a-z, 0-9 and _, starting with a letter; not sys, scout, user or journal" : undefined}
    />
  );
}

const showDefault = (s: AgentixInputSpec) => (s.default === undefined ? "" : Array.isArray(s.default) ? s.default.join(", ") : String(s.default));
function readDefault(s: AgentixInputSpec, text: string): unknown {
  const t = text.trim();
  if (t === "") return undefined;
  const type = inputType(s);
  if (type === "assets") return t.split(",").map((x) => x.trim()).filter(Boolean);
  if (type === "number" || type === "integer") return Number(t);
  return t;
}

const TESTS = { pass: "In a replay its calls run as usual: pure tools compute, other calls answer what they answered live.", skip: "In a replay its calls answer “skipped in replay” and the strategy carries on.", block: "A replay that reaches one of its calls stops there." } as const;

export function SetupItemPage({
  strategy,
  itemKey,
  threads,
  orbs,
  check,
  onEdit,
  onOpen,
  onBack,
  onStep,
}: {
  strategy: AgentixStrategyFile;
  /** "uses/main", "inputs/pair", "rooms/bars" */
  itemKey: string;
  threads: ThreadStatus[];
  orbs: PaperOrb[];
  check: CheckStrategyResult | null;
  onEdit: (next: AgentixStrategyFile) => void;
  /** go to another item (after a rename, the same item under its new name) */
  onOpen: (key: string) => void;
  onBack: () => void;
  /** open a step that reads this item */
  onStep: (id: string) => void;
}) {
  const [section, name] = itemKey.split("/") as [Section, string];
  const [showTools, setShowTools] = useState(false);
  const words = SECTION_WORDS[section];
  const bucket = (strategy[section] ?? {}) as Record<string, unknown>;
  const exists = bucket[name] !== undefined;
  const problems = (check?.refusals ?? []).filter((r) => (r.pointer ?? "").startsWith(`/${section}/${name}`));
  const readers = exists ? readBy(strategy.tree, section, name) : [];
  const rename = (to: string) => {
    onEdit(renameItem(strategy, section, name, to));
    onOpen(`${section}/${to}`);
  };

  const back = (
    <div className="-mx-1 mb-3 flex items-center gap-1.5">
      <button type="button" onClick={onBack} aria-label="Back to Setup" title="Back to Setup" className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-[var(--agx-ink-3)] hover:bg-black/[0.05] hover:text-[var(--agx-ink)]">
        <ArrowLeft className="h-3.5 w-3.5" />
      </button>
      <span className="shrink-0 text-[11.5px] text-[var(--agx-ink-3)]">{words.title} ·</span>
      <span className="min-w-0 flex-1 truncate font-mono-code text-[12.5px] text-[var(--agx-ink)]" title={name}>
        {name}
      </span>
    </div>
  );
  if (!exists)
    return (
      <div>
        {back}
        <p className="text-[13px] text-[var(--agx-ink-3)]">This {words.one} isn't in the strategy any more.</p>
      </div>
    );

  let body: React.ReactNode = null;
  let meaning = words.hint;
  if (section === "uses") {
    const uses = strategy.uses;
    const cap = uses[name]!;
    const isOrb = "orb" in cap;
    const target = isOrb ? cap.orb : cap.thread;
    const t = threads.find((x) => x.name === target);
    const markets = threads.filter((x) => x.kind === "network");
    const onThis = orbs.filter((o) => o.thread === target);
    const ready = onThis.filter((o) => o.status === "connected");
    const status = !t ? `${target} isn't installed` : isOrb ? (ready.length ? `${ready.map((o) => o.name).join(", ")} · connected` : onThis.length ? "its orb isn't connected" : "no orb runs this market yet") : `installed · v${t.version}`;
    const ok = Boolean(t) && (!isOrb || ready.length > 0);
    const put = (next: AgentixCapability) => onEdit({ ...strategy, uses: { ...uses, [name]: next } });
    const tools = t?.tools ?? [];
    meaning = isOrb
      ? "An orb handle trades through that one account: its market, its rooms and its tools. Calls on it run on that orb, in replays and live."
      : "A thread handle reaches a tool or data thread: its tools and its rooms, never an account.";
    body = (
      <>
        <Row label="Name">
          <NameField label="Handle" value={name} taken={Object.keys(uses)} onRename={rename} />
        </Row>
        <Row label="Points at">
          <select
            aria-label={`What ${name} connects to`}
            value={`${isOrb ? "orb" : "thread"}:${target}`}
            onChange={(e) => {
              const [kind, to] = e.target.value.split(":") as ["orb" | "thread", string];
              const keep = cap.in_test ? { in_test: cap.in_test } : {};
              put(kind === "orb" ? { orb: to, ...keep } : { thread: to, ...keep });
            }}
            className={sel}
          >
            <optgroup label="Your orbs">
              {orbs
                .filter((o) => markets.some((m) => m.name === o.thread))
                .filter((o, i, all) => all.findIndex((x) => x.thread === o.thread) === i)
                .map((o) => (
                  <option key={o.thread} value={`orb:${o.thread}`}>
                    {orbs.filter((x) => x.thread === o.thread).map((x) => x.name).join(", ")}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Threads">
              {threads.map((m) => (
                <option key={m.name} value={`thread:${m.name}`}>
                  {m.name}
                </option>
              ))}
            </optgroup>
            {!t && <option value={`${isOrb ? "orb" : "thread"}:${target}`}>{target} (not installed)</option>}
            {t && isOrb && onThis.length === 0 && <option value={`orb:${target}`}>{target} (no orb yet)</option>}
          </select>
        </Row>
        <Row label="Status">
          <span className={ok ? "text-[var(--agx-ink-2)]" : "text-[var(--agx-warning)]"}>{status}</span>
        </Row>
        <Row label="In replays">
          <select
            aria-label={`${name} in replays`}
            value={cap.in_test ?? "pass"}
            onChange={(e) => {
              const v = e.target.value as "pass" | "skip" | "block";
              const next = { ...cap } as AgentixCapability & { in_test?: string };
              if (v === "pass") delete next.in_test;
              else next.in_test = v;
              put(next as AgentixCapability);
            }}
            className={sel}
          >
            <option value="pass">Runs as usual</option>
            <option value="skip">Skipped</option>
            <option value="block">Stops the replay</option>
          </select>
        </Row>
        <p className="pb-1 pl-[4.75rem] text-[11.5px] leading-relaxed text-[var(--agx-ink-3)]">{TESTS[cap.in_test ?? "pass"]}</p>
        <Row label="Tools">
          {tools.length === 0 ? (
            <span className="text-[var(--agx-ink-3)]">None</span>
          ) : (
            <button type="button" aria-expanded={showTools} onClick={() => setShowTools((v) => !v)} className="-mx-1.5 rounded-[7px] px-1.5 py-0.5 tabular-nums hover:bg-black/[0.045]">
              {tools.length} {tools.length === 1 ? "tool" : "tools"} <span className="text-[var(--agx-ink-3)]">· {showTools ? "hide" : "show"}</span>
            </button>
          )}
        </Row>
        {showTools && (
          <ul className="agx-enter mb-1 flex max-h-[180px] flex-wrap gap-x-3 gap-y-1 overflow-y-auto py-1">
            {tools.map((tool) => (
              <li key={tool} className="font-mono-code text-[11.5px] text-[var(--agx-ink-2)]">
                {name}.{tool}
              </li>
            ))}
          </ul>
        )}
        <Row label="Rooms">
          {(t?.rooms ?? []).length === 0 ? <span className="text-[var(--agx-ink-3)]">None</span> : <span className="tabular-nums">{t!.rooms!.length} it publishes</span>}
        </Row>
      </>
    );
  } else if (section === "inputs") {
    const inputs = strategy.inputs ?? {};
    const spec = inputs[name]!;
    const put = (next: AgentixInputSpec) => onEdit({ ...strategy, inputs: { ...inputs, [name]: next } });
    meaning = spec.by === "deploy" ? "Set each time you deploy; the value here is the starting suggestion." : "Fixed: it changes only with a new version of the strategy.";
    body = (
      <>
        <Row label="Name">
          <NameField label="Input name" value={name} taken={Object.keys(inputs)} onRename={rename} />
        </Row>
        <Row label="Kind">
          <select
            aria-label={`${name} type`}
            value={inputType(spec)}
            onChange={(e) => {
              const type = e.target.value;
              const schema = type === "assets" ? { type, mode: "spot" } : { type };
              put({ ...spec, schema, default: type === "assets" ? [] : type === "string" ? "" : 0 });
            }}
            className={sel}
          >
            <option value="assets">pair</option>
            <option value="number">number</option>
            <option value="integer">whole number</option>
            <option value="string">text</option>
          </select>
        </Row>
        <Row label="Value">
          <input
            key={`${name}:${showDefault(spec)}`}
            aria-label={`${name} value`}
            defaultValue={showDefault(spec)}
            placeholder={inputType(spec) === "assets" ? "spl:sol, spl:usdc" : "value"}
            onBlur={(e) => {
              const d = readDefault(spec, e.target.value);
              if (JSON.stringify(d) !== JSON.stringify(spec.default)) put({ ...spec, default: d });
            }}
            className={inp}
          />
        </Row>
        <Row label="Set">
          <select aria-label={`${name} set`} value={spec.by} onChange={(e) => put({ ...spec, by: e.target.value as "fixed" | "deploy" })} className={sel}>
            <option value="fixed">Fixed in the rules</option>
            <option value="deploy">At each deploy</option>
          </select>
        </Row>
      </>
    );
  } else {
    const rooms = strategy.rooms ?? {};
    const spec = rooms[name]!;
    const uses = strategy.uses;
    const from = uses[spec.from];
    const target = from ? ("orb" in from ? from.orb : from.thread) : undefined;
    const offered = threads.find((t) => t.name === target)?.rooms ?? [];
    const assetInputs = Object.entries(strategy.inputs ?? {}).filter(([, s]) => inputType(s) === "assets").map(([k]) => k);
    const put = (part: Partial<AgentixRoomSpec>) => onEdit({ ...strategy, rooms: { ...rooms, [name]: { ...spec, ...part } } });
    meaning = `The steps read it as ${name}: its newest ${spec.last} items, newest first (${name}.body[0] is the latest).`;
    body = (
      <>
        <Row label="Name">
          <NameField label="Room name" value={name} taken={Object.keys(rooms)} onRename={rename} />
        </Row>
        <Row label="From">
          <select aria-label={`${name} from`} value={spec.from} onChange={(e) => put({ from: e.target.value })} className={sel}>
            {Object.keys(uses).map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
            {!from && <option value={spec.from}>{spec.from} (missing)</option>}
          </select>
        </Row>
        <Row label="Stream">
          <select aria-label={`${name} room`} value={spec.room} onChange={(e) => put({ room: e.target.value })} className={`${sel} font-mono-code text-[11.5px]`}>
            {offered.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
            {!offered.includes(spec.room) && <option value={spec.room}>{spec.room || "pick a stream"}</option>}
          </select>
        </Row>
        {spec.room.includes("{assets}") && (
          <Row label="Pair">
            <select
              aria-label={`${name} pair`}
              value={typeof spec.assets?.[0] === "string" ? (spec.assets[0] as string) : ""}
              onChange={(e) => put({ assets: e.target.value ? [e.target.value] : undefined })}
              className={sel}
            >
              <option value="">pick an input…</option>
              {assetInputs.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </Row>
        )}
        <Row label="Keeps">
          <input
            key={`${name}:${spec.last}`}
            aria-label={`${name} keeps`}
            defaultValue={String(spec.last)}
            onBlur={(e) => {
              const n = Math.max(1, Math.round(Number(e.target.value) || 1));
              if (n !== spec.last) put({ last: n });
            }}
            className={inp}
          />
        </Row>
      </>
    );
  }

  return (
    <div>
      {back}
      {problems.length > 0 && (
        <ul className="mb-3 space-y-1 rounded-[10px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--agx-negative)]">
          {problems.map((p, i) => (
            <li key={i}>{plainProblem(p)}</li>
          ))}
        </ul>
      )}
      <dl>{body}</dl>
      <p className="mt-3 text-[12px] leading-relaxed text-[var(--agx-ink-3)]">{meaning}</p>
      <section className="mt-4 border-t border-[var(--agx-hairline)] pt-3">
        <h3 className="mb-1.5 text-[12px] font-medium text-[var(--agx-ink)]">Read by</h3>
        {readers.length === 0 ? (
          <p className="text-[12.5px] text-[var(--agx-ink-3)]">No step reads it yet.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {readers.map((r) => (
              <SetupPill key={r.id} name={r.id} says={r.title === r.id.replace(/[_-]+/g, " ") ? "" : r.title} onClick={() => onStep(r.id)} />
            ))}
          </div>
        )}
      </section>
      <div className="mt-5 flex justify-end">
        <button
          type="button"
          onClick={() => {
            onEdit(removeItem(strategy, section, name));
            onBack();
          }}
          className="inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-[12.5px] text-[var(--agx-ink-3)] hover:bg-black/[0.045] hover:text-[var(--agx-negative)]"
        >
          <Trash2 className="h-3.5 w-3.5" /> Remove this {words.one}
        </button>
      </div>
    </div>
  );
}
