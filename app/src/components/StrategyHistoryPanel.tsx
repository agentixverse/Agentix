import { BookmarkPlus, Copy, FolderClock, RotateCcw, Sparkles } from "lucide-react";
import type { AgentixStrategyFile, Draft, StrategyTemplate } from "../types";
import { formatDateTime } from "../utils/format";

export interface SavedStrategyRevision {
  id: number;
  versionId: number;
  name: string;
  hash: string;
  createdAt: number;
  strategy: AgentixStrategyFile;
  pairLabel?: string;
}

interface StrategyHistoryPanelProps {
  currentStrategy: AgentixStrategyFile;
  savedRevisions: SavedStrategyRevision[];
  sessionDrafts: Draft[];
  templates: StrategyTemplate[];
  saving: boolean;
  onSaveSnapshot: (label?: string) => Promise<void>;
  onRestoreStrategy: (strategy: AgentixStrategyFile, label?: string) => void;
  onLoadTemplate: (tpl: StrategyTemplate) => void;
  onOpenNewIdea: () => void;
}

export function StrategyHistoryPanel({
  currentStrategy,
  savedRevisions,
  sessionDrafts,
  templates,
  saving,
  onSaveSnapshot,
  onRestoreStrategy,
  onLoadTemplate,
  onOpenNewIdea,
}: StrategyHistoryPanelProps) {
  return (
    <div className="space-y-5 agx-enter">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
            Strategy History &amp; Saved Revisions
          </h2>
          <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">
            Your authored drafts and SQLite-persisted revisions — kept completely separate from live Paper Orb executions in the Execution Journal.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => onSaveSnapshot()}
            className="agx-pill-dark inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-[12.5px] font-medium"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            <span>{saving ? "Saving..." : "Snapshot Current Idea"}</span>
          </button>
          <button
            type="button"
            onClick={onOpenNewIdea}
            className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-[12.5px] font-medium text-[var(--agx-ink)]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Build Strategy</span>
          </button>
        </div>
      </div>

      {/* Persisted SQLite Strategy Revisions */}
      <div className="agx-tile rounded-[16px] p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <FolderClock className="h-4 w-4 text-[var(--agx-ink-2)]" />
            <h3 className="text-[14px] font-medium text-[var(--agx-ink)]">
              Saved Revisions ({savedRevisions.length})
            </h3>
          </div>
          <span className="text-[11.5px] text-[var(--agx-ink-3)]">
            Stored in SQLite `templates` &amp; `template_versions`
          </span>
        </div>

        {savedRevisions.length === 0 ? (
          <div className="rounded-[11px] bg-white/60 px-4 py-6 text-center text-[12.5px] text-[var(--agx-ink-2)]">
            No saved snapshots yet. Click <strong>Snapshot Current Idea</strong> to persist <span className="font-medium text-[var(--agx-ink)]">{currentStrategy.name}</span> to your local database.
          </div>
        ) : (
          <div className="divide-y divide-black/[0.06] rounded-[12px] bg-white/75">
            {savedRevisions.map((rev) => (
              <div
                key={`${rev.id}-${rev.versionId}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-medium text-[var(--agx-ink)]">{rev.name}</span>
                    <span className="font-mono-code rounded-[5px] bg-black/[0.05] px-1.5 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]">
                      v{rev.versionId} · {rev.hash.slice(0, 8)}
                    </span>
                    {rev.pairLabel && (
                      <span className="text-[11.5px] text-[var(--agx-ink-3)]">{rev.pairLabel}</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--agx-ink-3)] tabular-nums">
                    Saved {formatDateTime(rev.createdAt)} · {rev.strategy.directions ?? "Compiled agentix: 2 strategy"}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onRestoreStrategy(rev.strategy, rev.name)}
                    className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium text-[var(--agx-ink)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Restore</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onRestoreStrategy(
                        { ...rev.strategy, name: `${rev.strategy.name}-copy` },
                        `${rev.name} (copy)`,
                      )
                    }
                    className="agx-pill inline-flex h-8 items-center gap-1 rounded-[8px] px-2.5 text-[12px] text-[var(--agx-ink-2)]"
                    title="Duplicate into Composer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Session Revision Timeline + Bundled Starters */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="agx-tile rounded-[16px] p-5">
          <h3 className="text-[14px] font-medium text-[var(--agx-ink)] mb-3">
            Session Edits ({sessionDrafts.length})
          </h3>
          {sessionDrafts.length === 0 ? (
            <p className="text-[12.5px] text-[var(--agx-ink-2)]">
              Edits made in this session appear here so you can step back effortlessly.
            </p>
          ) : (
            <div className="space-y-2">
              {sessionDrafts.map((d, idx) => (
                <div
                  key={`${d.at}-${idx}`}
                  className="flex items-center justify-between gap-3 rounded-[11px] bg-white/75 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[var(--agx-ink)]">{d.label}</div>
                    <div className="text-[11px] text-[var(--agx-ink-3)] tabular-nums">
                      {formatDateTime(d.at)} · {d.days}d horizon
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRestoreStrategy(d.strategy, d.label)}
                    className="agx-pill rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)]"
                  >
                    Load
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="agx-tile rounded-[16px] p-5">
          <h3 className="text-[14px] font-medium text-[var(--agx-ink)] mb-3">
            Bundled Starter Templates ({templates.length})
          </h3>
          <div className="space-y-2">
            {templates.map((tpl) => (
              <div
                key={tpl.name}
                className="flex items-center justify-between gap-3 rounded-[11px] bg-white/75 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--agx-ink)]">{tpl.displayName}</div>
                  <div className="truncate text-[11.5px] text-[var(--agx-ink-2)]">{tpl.description}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onLoadTemplate(tpl)}
                  className="agx-pill shrink-0 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)]"
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
