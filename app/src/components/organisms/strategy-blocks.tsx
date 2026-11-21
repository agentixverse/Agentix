/**
 * The block renderers — one per core type, dispatched by `type`.
 *
 * R3 rewrites these against the host's content shapes. The visible changes
 * from R2 are all consequences of the real contract:
 *
 *  - `content.text` / `content.description` / `content.pairs` etc. instead of
 *    client-invented field names.
 *  - `threshold` gained `on_violation` — a REQUIRED enum with no default, so
 *    it is a visible control rather than an implicit choice.
 *  - `checklist` items gained `requires_journal_receipt`.
 *  - **The probe block no longer edits code.** Code lives in a probe version
 *    the block pins; the block holds the description the agent writes the
 *    scanner from. The pin is displayed; editing it needs the probe library,
 *    which is next round's work and is announced as such.
 *  - An unknown (thread-shipped) type renders a generic editor rather than
 *    throwing, because the registry is open by construction.
 *
 * Every renderer takes `{ block, onChange }` where `onChange` submits a whole
 * `content` object — matching the API, which PATCHes content wholesale.
 */

import { Plus, Sparkles, X } from "lucide-react";
import * as React from "react";

import {
  asForwardStats,
  findVersion,
  hasNewerVersion,
  useProbes,
} from "@/api/adapters/probes";
import {
  registerDraftFlush,
  useAgentAssist,
} from "@/api/adapters/strategy-studio";
import { useOrbs } from "@/api/hooks/use-orbs";
import {
  ForwardStatsStrip,
  ProbePicker,
} from "@/components/organisms/probe-picker";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { Textarea } from "@/components/atoms/text-area";
import type {
  AutoExitContent,
  ChecklistContent,
  ChecklistItem,
  ConditionContent,
  ContextContent,
  PairsContent,
  ProbeContent,
  StrategyBlock,
  ThresholdContent,
  ViolationAction,
} from "@/types/strategy-studio";

type Emit = (content: Record<string, unknown>) => void;

/* ──────────────────────── shared: buffered drafts ───────────────────── */

/**
 * Buffers block edits locally with debounced commits, immediate blur commits,
 * and registration with the studio's pre-mutation flush manager.
 * Guarantees that adding/moving/deleting blocks never wipes unpersisted user typing.
 */
export function useBufferedDraft<T extends object>(
  content: T,
  emit: Emit,
  strategyId?: number
) {
  const [draft, setDraft] = React.useState<T>(content);
  const isDirtyRef = React.useRef(false);
  const draftRef = React.useRef(draft);
  draftRef.current = draft;
  const emitRef = React.useRef(emit);
  emitRef.current = emit;

  React.useEffect(() => {
    if (!isDirtyRef.current) {
      setDraft(content);
      draftRef.current = content;
    }
  }, [content]);

  const commit = React.useCallback(() => {
    if (isDirtyRef.current) {
      isDirtyRef.current = false;
      emitRef.current(draftRef.current as unknown as Record<string, unknown>);
    }
  }, []);

  React.useEffect(() => {
    if (!isDirtyRef.current) return;
    const timer = setTimeout(() => {
      commit();
    }, 400);
    return () => clearTimeout(timer);
  }, [draft, commit]);

  React.useEffect(() => {
    if (strategyId == null) return;
    return registerDraftFlush(strategyId, () => {
      commit();
    });
  }, [strategyId, commit]);

  React.useEffect(() => {
    return () => {
      if (isDirtyRef.current) {
        commit();
      }
    };
  }, [commit]);

  const updateDraft = React.useCallback((patch: Partial<T>) => {
    isDirtyRef.current = true;
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      draftRef.current = next;
      return next;
    });
  }, []);

  return {
    draft,
    updateDraft,
    commit,
  };
}

/* ──────────────────────── shared: prose + note ──────────────────────── */

/**
 * The default body shape: a textarea and one line explaining what the block
 * does. Shared by `context`, `condition` and `auto exit` so they differ ONLY
 * in copy.
 */
function DescriptionBlockView({
  value,
  onChange,
  onBlur,
  placeholder,
  note,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder: string;
  note: string;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        className="min-h-20 resize-y"
        data-block-input={testId}
      />
      <p className="text-muted-foreground text-xs">{note}</p>
    </div>
  );
}

/* ────────────────────────────── context ─────────────────────────────── */

export function ContextBlockView({
  content,
  emit,
  strategyId,
}: {
  content: ContextContent;
  emit: Emit;
  strategyId?: number;
}) {
  const { draft, updateDraft, commit } = useBufferedDraft(content, emit, strategyId);

  return (
    <DescriptionBlockView
      value={draft.text ?? ""}
      onChange={(text) => updateDraft({ text })}
      onBlur={commit}
      placeholder="Describe how you trade. Setups you look for, what you avoid, how you size, what you'd never do…"
      note="Prose, in your own words. The agent reads this as context for every decision — anything that needs to be exact belongs in a block below."
      testId="context"
    />
  );
}

/* ─────────────────────────────── probe ──────────────────────────────── */

export function ProbeBlockView({
  block,
  content,
  emit,
  onPinVersion,
  strategyId,
}: {
  block: StrategyBlock;
  content: ProbeContent;
  emit: Emit;
  /** Pins a probe version to this block. Undefined = pinning unavailable. */
  onPinVersion?: (probeVersionId: number | null) => void;
  strategyId?: number;
}) {
  const assist = useAgentAssist();
  const probesQuery = useProbes();
  const probes = probesQuery.data ?? [];

  const { draft, updateDraft, commit } = useBufferedDraft(
    content,
    emit,
    strategyId
  );

  const pinned = findVersion(probes, block.probe_version_id);
  const stale =
    pinned && hasNewerVersion(pinned.probe, pinned.version.version);
  const stats = pinned ? asForwardStats(pinned.version.forward_stats) : null;

  return (
    <div className="flex flex-col gap-3">
      {pinned ? (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{pinned.probe.name}</span>
          <Input
            value={draft.title ?? ""}
            onChange={(event) => updateDraft({ title: event.target.value })}
            onBlur={commit}
            placeholder="Note for this block (optional)"
            className="text-muted-foreground h-8 text-xs"
            data-block-input="probe-title"
          />
        </div>
      ) : (
        <Input
          value={draft.title ?? ""}
          onChange={(event) => updateDraft({ title: event.target.value })}
          onBlur={commit}
          placeholder="What this block is for"
          className="font-medium"
          data-block-input="probe-title"
        />
      )}

      <Textarea
        value={draft.description ?? ""}
        onChange={(event) =>
          updateDraft({ description: event.target.value })
        }
        onBlur={commit}
        placeholder="Describe the entry you're scanning for — regime, setup, trigger, filters. The agent writes the scanner from this."
        className="min-h-20 resize-y"
        data-block-input="probe-description"
      />

      <Input
        value={draft.timeframe ?? ""}
        onChange={(event) =>
          updateDraft({ timeframe: event.target.value || null })
        }
        onBlur={commit}
        placeholder="Timeframe (optional) — e.g. 5m, 1h"
        data-block-input="probe-timeframe"
      />

      <div className="bg-muted/40 flex flex-col gap-2 rounded-md px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {block.probe ? (
            <>
              <Badge variant="outline" data-testid="pinned-probe">
                {block.probe.name} · v{block.probe.version}
              </Badge>
              <span className="text-muted-foreground">scanner pinned</span>
              {stale && (
                <Badge variant="outline" className="border-dashed">
                  newer version available
                </Badge>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">
              No scanner pinned yet — the strategy still deploys without one; the
              compiler judges it.
            </span>
          )}

          {onPinVersion && (
            <>
              <ProbePicker
                pinnedVersionId={block.probe_version_id}
                onPin={onPinVersion}
                trigger={
                  <Button size="sm" variant="outline" data-testid="open-probe-library">
                    {block.probe ? "Change scanner" : "Pin a scanner"}
                  </Button>
                }
              />
              {block.probe && (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="unpin-probe"
                  onClick={() => onPinVersion(null)}
                >
                  Unpin
                </Button>
              )}
            </>
          )}

          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={!assist.available}
            title={assist.reason}
            onClick={() => assist.request("probe_code")}
          >
            <Sparkles className="size-3.5" /> Write it for me
          </Button>
        </div>

        {stats ? (
          <ForwardStatsStrip stats={stats} />
        ) : (
          <p className="text-muted-foreground">
            {block.probe
              ? "This version has never been measured — open the library to run a forward-move measurement."
              : "Probe stats report how far price went after the scanner fired. Never P&L: a scanner has no exits or sizing."}
          </p>
        )}
      </div>
    </div>
  );
}

/* ────────────────────── condition / auto exit ───────────────────────── */

export function ConditionBlockView({
  content,
  emit,
  strategyId,
}: {
  content: ConditionContent;
  emit: Emit;
  strategyId?: number;
}) {
  const { draft, updateDraft, commit } = useBufferedDraft(
    content,
    emit,
    strategyId
  );

  return (
    <DescriptionBlockView
      value={draft.description ?? ""}
      onChange={(description) => updateDraft({ description })}
      onBlur={commit}
      placeholder="Entry allowed IF … (e.g. probe:breakout fired AND no position open in this pair AND spread under 0.2%)"
      note="Conditions say when you may act — and a strategy needs at least one to have an entry trigger."
      testId="condition"
    />
  );
}

export function AutoExitBlockView({
  content,
  emit,
  strategyId,
}: {
  content: AutoExitContent;
  emit: Emit;
  strategyId?: number;
}) {
  const { draft, updateDraft, commit } = useBufferedDraft(
    content,
    emit,
    strategyId
  );

  return (
    <DescriptionBlockView
      value={draft.description ?? ""}
      onChange={(description) => updateDraft({ description })}
      onBlur={commit}
      placeholder="Close when … (e.g. price closes below the 20 EMA, or +2R is reached, or the session ends)"
      note="Runs continuously once deployed. Multiple auto-exit blocks are fine; if/else logic inside one is fine."
      testId="auto-exit"
    />
  );
}

/* ───────────────────────────── threshold ────────────────────────────── */

const VIOLATION_LABEL: Record<ViolationAction, string> = {
  veto: "Veto the trade",
  halt: "Halt trading",
  force_exit: "Force-exit positions",
};

export function ThresholdBlockView({
  content,
  emit,
  strategyId,
}: {
  content: ThresholdContent;
  emit: Emit;
  strategyId?: number;
}) {
  const { draft, updateDraft, commit } = useBufferedDraft(
    content,
    emit,
    strategyId
  );

  return (
    <div className="flex flex-col gap-3">
      <Textarea
        value={draft.description ?? ""}
        onChange={(event) =>
          updateDraft({ description: event.target.value })
        }
        onBlur={commit}
        placeholder="Never … (e.g. risk more than 1% on a trade, hold more than 3 open positions, trade after 3 consecutive losses)"
        className="min-h-20 resize-y"
        data-block-input="threshold"
      />

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-xs font-medium">
          On violation
        </span>
        <Select
          value={draft.on_violation ?? "veto"}
          onValueChange={(value) => {
            const nextViolation = value as ViolationAction;
            updateDraft({ on_violation: nextViolation });
            emit({ ...draft, on_violation: nextViolation });
          }}
        >
          <SelectTrigger className="h-8 w-56" data-block-input="threshold-action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(VIOLATION_LABEL) as ViolationAction[]).map((action) => (
              <SelectItem key={action} value={action}>
                {VIOLATION_LABEL[action]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <p className="text-muted-foreground text-xs">
        Enforced mechanically by the host, continuously. The agent is vetoed on
        violation — it cannot argue past a threshold.
      </p>
    </div>
  );
}

/* ─────────────────────────────── pairs ──────────────────────────────── */

export function PairsBlockView({
  content,
  emit,
  sectorId,
}: {
  content: PairsContent;
  emit: Emit;
  sectorId: number | null;
}) {
  const orbsState = useOrbs(sectorId ?? undefined);
  const isLoading = orbsState.status === "loading";
  const orbs = orbsState.status === "ready" ? orbsState.data : null;

  const orb = orbs?.find((candidate) => candidate.id === content.orb_id) ?? null;
  const offered = React.useMemo(
    () => [] as string[], // The host stores no trading pairs on the orb (9.1b P2); nothing to list yet.
    [orb]
  );

  const selected = content.pairs ?? [];

  const toggle = (pair: string) => {
    const next = selected.includes(pair)
      ? selected.filter((candidate) => candidate !== pair)
      : [...selected, pair];
    emit({ ...content, pairs: next });
  };

  if (isLoading) {
    return <p className="text-muted-foreground text-xs">Loading orbs…</p>;
  }

  if (orbsState.status === "error") {
    return (
      <p className="text-destructive text-xs">{orbsState.message}</p>
    );
  }

  if (!orbs || orbs.length === 0) {
    return (
      <p className="text-muted-foreground text-xs">
        No orbs in this strategy&apos;s sector yet — an orb defines which pairs
        are tradeable.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {orbs.map((candidate) => (
          <Button
            key={candidate.id}
            size="sm"
            variant={candidate.id === content.orb_id ? "default" : "outline"}
            onClick={() => emit({ orb_id: candidate.id, pairs: [] })}
          >
            {candidate.name}
          </Button>
        ))}
      </div>

      {orb ? (
        offered.length > 0 ? (
          <div className="flex flex-wrap gap-2" data-block-input="pairs">
            {offered.map((pair) => (
              <button
                key={pair}
                type="button"
                onClick={() => toggle(pair)}
                className="focus-visible:ring-ring rounded-md focus-visible:ring-2 focus-visible:outline-none"
              >
                <Badge variant={selected.includes(pair) ? "default" : "outline"}>
                  {pair}
                </Badge>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            This orb offers no pairs yet.
          </p>
        )
      ) : (
        <p className="text-muted-foreground text-xs">
          Pick an orb to see its tradeable pairs.
        </p>
      )}
    </div>
  );
}

/* ───────────────────────────── checklist ────────────────────────────── */

export function ChecklistBlockView({
  content,
  emit,
}: {
  content: ChecklistContent;
  emit: Emit;
}) {
  const [draft, setDraft] = React.useState("");
  const items: ChecklistItem[] = content.items ?? [];

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    emit({
      items: [
        ...items,
        {
          id: `item_${Date.now().toString(36)}`,
          text,
          requires_journal_receipt: true,
        },
      ],
    });
    setDraft("");
  };

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1" data-block-input="checklist">
        {items.map((item) => (
          <li
            key={item.id}
            className="bg-muted/40 flex items-center gap-2 rounded-md px-2 py-1 text-sm"
          >
            <span className="flex-1">{item.text}</span>
            <button
              type="button"
              className="text-muted-foreground text-xs hover:underline"
              onClick={() =>
                emit({
                  items: items.map((candidate) =>
                    candidate.id === item.id
                      ? {
                          ...candidate,
                          requires_journal_receipt:
                            !candidate.requires_journal_receipt,
                        }
                      : candidate
                  ),
                })
              }
            >
              {item.requires_journal_receipt ? "receipt required" : "no receipt"}
            </button>
            <button
              type="button"
              aria-label="Remove item"
              onClick={() =>
                emit({
                  items: items.filter((candidate) => candidate.id !== item.id),
                })
              }
              className="text-muted-foreground hover:text-destructive"
            >
              <X className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>

      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          placeholder="Something the agent must attest before acting…"
          data-block-input="checklist-draft"
        />
        <Button size="sm" variant="outline" onClick={add}>
          <Plus className="size-4" />
        </Button>
      </div>

      <p className="text-muted-foreground text-xs">
        Judgment only. Anything a machine could check belongs in a threshold.
      </p>
    </div>
  );
}

/* ───────────────────── unknown / thread-shipped ─────────────────────── */

export function GenericBlockView({
  block,
  emit,
  strategyId,
}: {
  block: StrategyBlock;
  emit: Emit;
  strategyId?: number;
}) {
  const [draft, setDraft] = React.useState(() =>
    JSON.stringify(block.content ?? {}, null, 2)
  );
  const [error, setError] = React.useState<string | null>(null);
  const isDirtyRef = React.useRef(false);
  const draftRef = React.useRef(draft);
  draftRef.current = draft;

  const commit = React.useCallback(() => {
    if (!isDirtyRef.current) return;
    try {
      emit(JSON.parse(draftRef.current) as Record<string, unknown>);
      setError(null);
      isDirtyRef.current = false;
    } catch {
      setError("Not valid JSON — not saved.");
    }
  }, [emit]);

  React.useEffect(() => {
    if (strategyId == null) return;
    return registerDraftFlush(strategyId, () => {
      commit();
    });
  }, [strategyId, commit]);

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        value={draft}
        onChange={(event) => {
          isDirtyRef.current = true;
          setDraft(event.target.value);
        }}
        onBlur={commit}
        className="min-h-24 resize-y font-mono text-xs"
        data-block-input="generic"
      />
      <p className="text-muted-foreground text-xs">
        {error ??
          `No editor for "${block.type}" yet — editing raw content. Contributed by an installed thread.`}
      </p>
    </div>
  );
}

/* ─────────────────────────── the dispatcher ─────────────────────────── */

export function renderBlock(
  block: StrategyBlock,
  emit: Emit,
  sectorId: number | null,
  onPinVersion?: (probeVersionId: number | null) => void,
  strategyId?: number
): React.ReactNode {
  const content = (block.content ?? {}) as Record<string, unknown>;

  switch (block.type) {
    case "context":
      return (
        <ContextBlockView
          content={content as unknown as ContextContent}
          emit={emit}
          strategyId={strategyId}
        />
      );
    case "probe":
      return (
        <ProbeBlockView
          block={block}
          content={content as unknown as ProbeContent}
          emit={emit}
          onPinVersion={onPinVersion}
          strategyId={strategyId}
        />
      );
    case "condition":
      return (
        <ConditionBlockView
          content={content as unknown as ConditionContent}
          emit={emit}
          strategyId={strategyId}
        />
      );
    case "auto_exit":
      return (
        <AutoExitBlockView
          content={content as unknown as AutoExitContent}
          emit={emit}
          strategyId={strategyId}
        />
      );
    case "threshold":
      return (
        <ThresholdBlockView
          content={content as unknown as ThresholdContent}
          emit={emit}
          strategyId={strategyId}
        />
      );
    case "pairs":
      return (
        <PairsBlockView
          content={content as unknown as PairsContent}
          emit={emit}
          sectorId={sectorId}
        />
      );
    case "checklist":
      return (
        <ChecklistBlockView
          content={content as unknown as ChecklistContent}
          emit={emit}
        />
      );
    default:
      return (
        <GenericBlockView
          block={block}
          emit={emit}
          strategyId={strategyId}
        />
      );
  }
}
