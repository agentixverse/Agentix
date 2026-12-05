/**
 * Reusable Wiring Inspector, Structured Approval Diff, and Live Instance Consumers views.
 *
 * Pure presentation over host-resolved `WiringView`, `WiringDiff`, and `InstanceConsumersResponse`.
 * Never guesses authority or hardcodes refusal sentences locally.
 */
import * as React from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Clock, Cpu, Radio, ShieldAlert, Wrench } from "lucide-react";

import {
  partitionHandleDiffs,
  shortReleaseHash,
  summarizeHandleAuthority,
  useInstanceConsumers,
  type HandleStatus,
  type InstanceConsumersResponse,
  type WiringDiff,
  type WiringHandle,
  type WiringHandleDiff,
  type WiringTarget,
  type WiringView,
} from "@/api/hooks/use-wiring";
import { Skeleton } from "@/components/atoms/skeleton";
import { cn } from "@/utils";

const STATUS_STYLE: Record<HandleStatus, string> = {
  active: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  stopped: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  broken: "border-destructive/40 bg-destructive/10 text-destructive",
  unbound: "border-border bg-muted/60 text-muted-foreground",
};

function formatTargetLabel(handle: WiringHandle): string {
  const t = handle.target;
  if (!t) return handle.expected_thread;
  if (t.orb_id != null) {
    return t.orb_name ? `${t.orb_name} (#${t.orb_id})` : `Orb #${t.orb_id}`;
  }
  return `${t.thread} (#${t.instance_id})`;
}

function formatTargetAccount(t: WiringTarget | null): string {
  if (!t) return "Unbound";
  if (t.orb_id != null) {
    return t.orb_name ? `${t.orb_name} (Orb #${t.orb_id}, instance #${t.instance_id})` : `Orb #${t.orb_id} (instance #${t.instance_id})`;
  }
  return `${t.thread} (instance #${t.instance_id})`;
}

function modeLabel(mode: "live" | "paper" | null, target: WiringTarget | null): "Live" | "Paper" | null {
  if (target?.paper) return "Paper";
  if (mode === "live") return "Live";
  if (mode === "paper") return "Paper";
  return null;
}

export function WiringInspectorView({
  wiring,
  compact = false,
  selectedHandle = null,
  onSelectHandle,
  title = "Resolved wiring",
}: {
  wiring: WiringView;
  compact?: boolean;
  selectedHandle?: string | null;
  onSelectHandle?: (handle: string | null) => void;
  title?: string;
}) {
  const activeHandle = wiring.handles.find((h) => h.handle === selectedHandle) ?? null;

  return (
    <div className="space-y-2.5" data-testid="wiring-inspector">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold text-foreground">{title}</span>
        {wiring.sector_mode ? (
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
              wiring.sector_mode === "live"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                : "border-border bg-muted/60 text-muted-foreground",
            )}
          >
            {wiring.sector_mode}
          </span>
        ) : null}
      </div>

      {wiring.handles.length === 0 ? (
        <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-[11.5px] text-muted-foreground">
          No external handles declared.
        </div>
      ) : (
        <div className="space-y-1.5" data-testid="wiring-handle-list">
          {wiring.handles.map((h) => {
            const isOpen = selectedHandle === h.handle;
            const mode = modeLabel(h.sector_mode ?? wiring.sector_mode, h.target);
            const authority = summarizeHandleAuthority(h);
            const releaseDrifted =
              Boolean(h.target?.reviewed_release_hash) &&
              Boolean(h.target?.release_hash) &&
              h.target!.reviewed_release_hash !== h.target!.release_hash;

            return (
              <div
                key={h.handle}
                className={cn(
                  "overflow-hidden rounded-xl border transition-colors",
                  isOpen ? "border-primary/50 bg-card" : "border-border/60 bg-muted/20 hover:bg-muted/40",
                )}
                data-testid={`wiring-handle-${h.handle}`}
              >
                <button
                  type="button"
                  onClick={() => onSelectHandle?.(isOpen ? null : h.handle)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 text-left",
                    compact ? "px-2.5 py-2 text-[11.5px]" : "px-3 py-2.5 text-[12px]",
                  )}
                  data-testid={`wiring-handle-toggle-${h.handle}`}
                  aria-expanded={isOpen}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isOpen ? (
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="font-mono font-semibold text-foreground">{h.handle}</span>
                    <span
                      className={cn(
                        "rounded-full border px-1.5 py-0.5 text-[10px] font-medium capitalize",
                        STATUS_STYLE[h.status],
                      )}
                      data-testid={`wiring-status-${h.handle}`}
                    >
                      {h.status}
                    </span>
                    {mode ? (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {mode}
                      </span>
                    ) : null}
                    {releaseDrifted ? (
                      <span
                        className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200"
                        data-testid={`wiring-release-drift-${h.handle}`}
                      >
                        release changed
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="max-w-[140px] truncate font-mono text-[11px] text-muted-foreground">
                      {formatTargetLabel(h)}
                    </span>
                    <span
                      className={cn(
                        "rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                        h.door_ops.length > 0
                          ? "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                          : "border-border/60 bg-background/70 text-muted-foreground",
                      )}
                      data-testid={`wiring-authority-${h.handle}`}
                    >
                      {authority}
                    </span>
                  </div>
                </button>

                {isOpen && activeHandle ? <WiringHandleDetail handle={activeHandle} /> : null}
              </div>
            );
          })}
        </div>
      )}

      {(wiring.clocks.length > 0 || wiring.local_pure_tools.length > 0) ? (
        <div
          className="rounded-xl border border-border/50 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground space-y-1"
          data-testid="wiring-host-local"
        >
          {wiring.clocks.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Clock className="size-3 shrink-0" />
              <span className="font-medium text-foreground">Host clocks:</span>
              {wiring.clocks.map((c) => (
                <span key={`${c.key}:${c.room}`} className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[10.5px]">
                  {c.room} (last {c.last})
                </span>
              ))}
            </div>
          ) : null}
          {wiring.local_pure_tools.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Cpu className="size-3 shrink-0" />
              <span className="font-medium text-foreground">Pure local tools:</span>
              {wiring.local_pure_tools.map((t) => (
                <span key={`${t.tool}:${t.op}`} className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[10.5px]">
                  {t.tool}
                  {t.conditional ? " (possible)" : ""}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function WiringHandleDetail({ handle }: { handle: WiringHandle }) {
  const t = handle.target;
  const releaseDrifted =
    Boolean(t?.reviewed_release_hash) && Boolean(t?.release_hash) && t!.reviewed_release_hash !== t!.release_hash;

  return (
    <div
      className="space-y-2.5 border-t border-border/50 bg-background/60 px-3 py-2.5 text-[11.5px]"
      data-testid={`wiring-detail-${handle.handle}`}
    >
      {/* Status notices */}
      {handle.status === "stopped" ? (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-amber-800 dark:text-amber-200">
          Lane stopped / detached
          {handle.stopped_at ? ` at ${new Date(handle.stopped_at).toLocaleString()}` : ""}.
          {handle.reason ? ` ${handle.reason}` : ""}
        </div>
      ) : null}
      {(handle.status === "broken" || handle.status === "unbound") && handle.reason ? (
        <div
          className="flex items-start gap-1.5 rounded-lg border border-destructive/35 bg-destructive/10 px-2.5 py-1.5 text-destructive"
          data-testid={`wiring-reason-${handle.handle}`}
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{handle.reason}</span>
        </div>
      ) : null}

      {/* Target identity */}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-muted-foreground">Kind</dt>
        <dd className="font-mono text-foreground">
          {handle.kind} · expected <span className="font-semibold">{handle.expected_thread}</span> ({handle.source})
        </dd>
        {t ? (
          <>
            {t.orb_id != null ? (
              <>
                <dt className="text-muted-foreground">Account / Orb</dt>
                <dd className="font-mono text-foreground">
                  {t.orb_name ?? "Orb"} #{t.orb_id}
                  {t.orb_address ? <span className="ml-1.5 text-muted-foreground">{t.orb_address}</span> : null}
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Instance</dt>
            <dd className="font-mono text-foreground">
              #{t.instance_id} · {t.thread}
              {handle.sector_id != null ? ` · sector #${handle.sector_id}` : ""}
              {handle.sector_mode ? ` (${handle.sector_mode})` : ""}
            </dd>
            <dt className="text-muted-foreground">Effective release</dt>
            <dd className="font-mono text-foreground">{shortReleaseHash(t.release_hash)}</dd>
            {t.reviewed_release_hash ? (
              <>
                <dt className="text-muted-foreground">Reviewed release</dt>
                <dd className={cn("font-mono", releaseDrifted ? "font-semibold text-amber-700 dark:text-amber-300" : "text-foreground")}>
                  {shortReleaseHash(t.reviewed_release_hash)}
                  {releaseDrifted ? " (differs from effective release)" : ""}
                </dd>
              </>
            ) : null}
          </>
        ) : null}
      </dl>

      {/* Subscribed rooms */}
      {handle.rooms.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
            <Radio className="size-3" /> Subscribed rooms ({handle.rooms.length})
          </div>
          <ul className="space-y-0.5 font-mono text-[11px]">
            {handle.rooms.map((r) => (
              <li key={`${r.key}:${r.room}`} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1">
                <span className="truncate text-foreground">
                  <span className="text-muted-foreground">{r.key}:</span> {r.room}
                </span>
                <span className="shrink-0 text-muted-foreground">last {r.last}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Bus tools */}
      {handle.bus_tools.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
            <Wrench className="size-3" /> Bus tools ({handle.bus_tools.length})
          </div>
          <div className="flex flex-wrap gap-1">
            {handle.bus_tools.map((tool) => (
              <span
                key={`${tool.tool}:${tool.op}`}
                className="rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground"
              >
                {tool.op || tool.tool}
                {tool.conditional ? " · possible" : ""}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {/* Door operations */}
      {handle.door_ops.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-200">
            <ShieldAlert className="size-3" /> Can request through the Door ({handle.door_ops.length})
          </div>
          <div className="flex flex-wrap gap-1">
            {handle.door_ops.map((d) => (
              <span
                key={`${d.tool}:${d.op}:${d.implicit ? "i" : "e"}`}
                className="rounded-md border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800 dark:text-amber-200"
              >
                {d.op}
                {d.conditional ? " · possible" : ""}
                {d.implicit ? " · implicit" : ""}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function WiringInspector({
  wiring,
  compact = false,
  initialSelectedHandle,
  title = "Resolved wiring",
}: {
  wiring: WiringView;
  compact?: boolean;
  initialSelectedHandle?: string | null;
  title?: string;
}) {
  const [selected, setSelected] = React.useState<string | null>(initialSelectedHandle ?? null);

  React.useEffect(() => {
    if (selected && !wiring.handles.some((h) => h.handle === selected)) {
      setSelected(null);
    }
  }, [wiring.handles, selected]);

  return (
    <WiringInspectorView
      wiring={wiring}
      compact={compact}
      selectedHandle={selected}
      onSelectHandle={setSelected}
      title={title}
    />
  );
}

export function WiringDiffContent({
  diff,
  title = "What changed",
  showUnchanged = false,
  onToggleUnchanged,
}: {
  diff: WiringDiff;
  title?: string;
  showUnchanged?: boolean;
  onToggleUnchanged?: () => void;
}) {
  const { changed, unchanged } = partitionHandleDiffs(diff.handles);

  return (
    <div className="space-y-2.5 rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-3 text-[12px]" data-testid="wiring-diff">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-foreground">{title}</span>
        <span className="text-[11px] text-muted-foreground">
          {changed.length} changed · {unchanged.length} unchanged
        </span>
      </div>

      {diff.summary.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-foreground" data-testid="wiring-diff-summary">
          {diff.summary.map((line, i) => (
            <li key={`${i}-${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}

      {changed.length > 0 ? (
        <div className="space-y-1.5" data-testid="wiring-diff-changed">
          {changed.map((h) => (
            <HandleDiffCard key={h.handle} diff={h} />
          ))}
        </div>
      ) : (
        <p className="text-[11.5px] text-muted-foreground">No wiring changes detected.</p>
      )}

      {unchanged.length > 0 ? (
        <div className="border-t border-border/50 pt-2">
          <button
            type="button"
            onClick={onToggleUnchanged}
            className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            data-testid="wiring-diff-unchanged-toggle"
          >
            {showUnchanged ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            Unchanged handles ({unchanged.map((u) => u.handle).join(", ")})
          </button>
          {showUnchanged ? (
            <ul className="mt-1.5 space-y-1 text-[11px] text-muted-foreground" data-testid="wiring-diff-unchanged-list">
              {unchanged.map((u) => (
                <li key={u.handle} className="font-mono">
                  {u.handle} → {formatTargetAccount(u.after?.target ?? u.before?.target ?? null)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function WiringDiffView({
  diff,
  title = "What changed",
}: {
  diff: WiringDiff;
  title?: string;
}) {
  const [showUnchanged, setShowUnchanged] = React.useState(false);
  return (
    <WiringDiffContent
      diff={diff}
      title={title}
      showUnchanged={showUnchanged}
      onToggleUnchanged={() => setShowUnchanged((v) => !v)}
    />
  );
}

function HandleDiffCard({ diff }: { diff: WiringHandleDiff }) {
  return (
    <div
      className="space-y-1.5 rounded-lg border border-border/60 bg-background/80 p-2.5 text-[11.5px]"
      data-testid={`wiring-diff-handle-${diff.handle}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="font-mono font-semibold text-foreground">{diff.handle}</span>
        <div className="flex flex-wrap items-center gap-1">
          {diff.authority_changed ? (
            <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] font-semibold text-destructive">
              authority
            </span>
          ) : null}
          {diff.target_changed ? (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
              account / target
            </span>
          ) : null}
          {diff.release_changed ? (
            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
              release
            </span>
          ) : null}
          {diff.status_changed ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              status
            </span>
          ) : null}
          {diff.rooms_changed ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              subscriptions
            </span>
          ) : null}
        </div>
      </div>

      {/* Authority changes first */}
      {(diff.added_door_ops.length > 0 || diff.removed_door_ops.length > 0) ? (
        <div className="space-y-0.5 text-[11px]">
          {diff.added_door_ops.length > 0 ? (
            <div className="font-mono text-amber-800 dark:text-amber-200">
              + Door: {diff.added_door_ops.map((d) => d.op).join(", ")}
            </div>
          ) : null}
          {diff.removed_door_ops.length > 0 ? (
            <div className="font-mono text-muted-foreground">
              - Door: {diff.removed_door_ops.map((d) => d.op).join(", ")}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Account / target swap */}
      {diff.target_changed ? (
        <div className="font-mono text-[11px] text-foreground">
          {formatTargetAccount(diff.before?.target ?? null)} → {formatTargetAccount(diff.after?.target ?? null)}
        </div>
      ) : null}

      {/* Release change */}
      {diff.release_changed ? (
        <div className="font-mono text-[11px] text-foreground">
          release: {shortReleaseHash(diff.before?.target?.release_hash)} → {shortReleaseHash(diff.after?.target?.release_hash)}
        </div>
      ) : null}

      {/* Bus tool changes */}
      {(diff.added_bus_tools.length > 0 || diff.removed_bus_tools.length > 0) ? (
        <div className="font-mono text-[11px] text-muted-foreground">
          {diff.added_bus_tools.length > 0 ? `+ Bus: ${diff.added_bus_tools.map((t) => t.op || t.tool).join(", ")}` : null}
          {diff.added_bus_tools.length > 0 && diff.removed_bus_tools.length > 0 ? " · " : null}
          {diff.removed_bus_tools.length > 0 ? `- Bus: ${diff.removed_bus_tools.map((t) => t.op || t.tool).join(", ")}` : null}
        </div>
      ) : null}

      {/* Room / depth changes */}
      {(diff.added_rooms.length > 0 || diff.removed_rooms.length > 0 || diff.changed_rooms.length > 0) ? (
        <div className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
          {diff.added_rooms.map((r) => (
            <div key={`+${r.key}:${r.room}`}>+ room {r.room} (last {r.last})</div>
          ))}
          {diff.removed_rooms.map((r) => (
            <div key={`-${r.key}:${r.room}`}>- room {r.room}</div>
          ))}
          {diff.changed_rooms.map((r) => (
            <div key={`~${r.key}:${r.room}`}>~ room {r.room}: last {r.before_last} → {r.after_last}</div>
          ))}
        </div>
      ) : null}

      {/* Host summary sentences */}
      {diff.summary.length > 0 ? (
        <div className="text-[11px] text-muted-foreground">{diff.summary.join(" · ")}</div>
      ) : null}
    </div>
  );
}

const WORKER_STATE_LABEL: Record<InstanceConsumersResponse["worker_state"], string> = {
  sleeping: "Sleeping",
  starting: "Starting",
  ready: "Ready",
  stopping: "Stopping",
  stopped: "Stopped",
};

export function InstanceConsumersView({ data }: { data: InstanceConsumersResponse }) {
  return (
    <div className="space-y-2.5 text-xs" data-testid="instance-consumers-view">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-foreground">Worker:</span>
          <span className="rounded-full border border-border bg-background px-2 py-0.5 font-mono text-[11px]" data-testid="instance-worker-state">
            {WORKER_STATE_LABEL[data.worker_state]}
          </span>
        </div>
        <span className="font-mono text-[11px] text-muted-foreground" data-testid="instance-in-flight">
          {data.in_flight_calls} in-flight call{data.in_flight_calls === 1 ? "" : "s"}
        </span>
      </div>

      {data.rooms.length === 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="instance-consumers-empty">
          No active room listeners (effective demand: 0).
        </p>
      ) : (
        <div className="space-y-2" data-testid="instance-consumers-rooms">
          {data.rooms.map((room) => (
            <div key={room.room} className="rounded-lg border border-border/60 bg-card/50 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono font-medium text-foreground">{room.room}</span>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground" data-testid={`room-effective-last-${room.room}`}>
                  effective_last: {room.effective_last}
                </span>
              </div>
              {room.consumers.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">No active deployments subscribed.</p>
              ) : (
                <ul className="space-y-1 font-mono text-[11px] text-muted-foreground">
                  {room.consumers.map((c, idx) => (
                    <li key={`${c.deployment_id}-${c.key ?? idx}`} className="flex items-center justify-between gap-2">
                      <span>
                        deployment #{c.deployment_id}
                        {c.version ? ` (v${c.version})` : ""}
                        {c.key ? ` · ${c.key}` : ""}
                      </span>
                      <span>last {c.last}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Collapsible, on-demand read-only "Live consumers" section (never wakes a sleeping worker). */
export function InstanceConsumersPanel({ instanceId }: { instanceId: number | null }) {
  const [open, setOpen] = React.useState(false);
  const query = useInstanceConsumers(instanceId, open);

  if (instanceId === null) return null;

  return (
    <div className="rounded-xl border border-border/60 bg-card/50" data-testid="instance-consumers-panel">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left text-xs font-semibold text-foreground hover:bg-muted/30"
        data-testid="instance-consumers-toggle"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2">
          <Radio className="size-3.5 text-muted-foreground" />
          Live consumers (instance #{instanceId})
        </span>
        {open ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
      </button>
      {open ? (
        <div className="border-t border-border/50 px-4 py-3">
          {query.isLoading ? (
            <div className="space-y-2" aria-label="Loading live consumers">
              <Skeleton className="h-8 w-full rounded-md" />
              <Skeleton className="h-8 w-5/6 rounded-md" />
            </div>
          ) : query.isError ? (
            <p className="text-xs text-destructive">Could not load live consumers.</p>
          ) : query.data ? (
            <InstanceConsumersView data={query.data} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
