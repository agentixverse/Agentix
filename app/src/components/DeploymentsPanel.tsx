import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  Rocket,
  ShieldCheck,
  Square,
} from "lucide-react";
import type { AgentixStrategyFile, CheckStrategyResult, Deployment, PaperOrb } from "../types";
import { formatDateTime } from "../utils/format";

interface DeploymentsPanelProps {
  strategy: AgentixStrategyFile;
  check: CheckStrategyResult | null;
  orbs: PaperOrb[];
  activeOrb: PaperOrb | null;
  deployments: Deployment[];
  onStageDeploy: (opts: { strategy: AgentixStrategyFile; orbId: string; name: string }) => Promise<Deployment>;
  onApproveDeployment: (id: string, valuesHash: string) => Promise<void>;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onUndeploy: (id: string, close?: boolean) => Promise<void>;
  onLoadDeploymentStrategy?: (strategy: AgentixStrategyFile, label: string) => void;
}

export function DeploymentsPanel({
  strategy,
  check,
  orbs,
  activeOrb,
  deployments,
  onStageDeploy,
  onApproveDeployment,
  onPause,
  onResume,
  onUndeploy,
  onLoadDeploymentStrategy,
}: DeploymentsPanelProps) {
  const [targetOrbId, setTargetOrbId] = useState(activeOrb?.id ?? orbs[0]?.id ?? "");
  const [deployName, setDeployName] = useState(strategy.name);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [staging, setStaging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const refusals = check?.refusals ?? [];
  const canStage = refusals.length === 0 && Boolean(targetOrbId || activeOrb?.id);

  const handleStage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canStage || staging) return;
    setError(null);
    setStatusNote(null);
    setStaging(true);
    try {
      const dep = await onStageDeploy({
        strategy,
        orbId: targetOrbId || activeOrb?.id || "",
        name: deployName.trim() || strategy.name,
      });
      setStatusNote(
        `Staged deployment #${dep.id} awaiting your explicit hash-bound approval (${dep.valuesHash?.slice(0, 12) ?? "verified"}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to stage deployment");
    } finally {
      setStaging(false);
    }
  };

  const runAction = async (id: string, fn: () => Promise<void>, note: string) => {
    setError(null);
    setStatusNote(null);
    setBusyId(id);
    try {
      await fn();
      setStatusNote(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Deployment action failed");
    } finally {
      setBusyId(null);
    }
  };

  const statusTone = (status: string) => {
    if (status === "live" || status === "running") {
      return { bg: "var(--agx-positive-soft)", fg: "var(--agx-positive)" };
    }
    if (status === "awaiting_approval" || status === "paused" || status === "winding_down") {
      return { bg: "var(--agx-warning-soft)", fg: "var(--agx-warning)" };
    }
    if (status === "failed") {
      return { bg: "var(--agx-negative-soft)", fg: "var(--agx-negative)" };
    }
    return { bg: "rgba(25,23,24,0.07)", fg: "var(--agx-ink-2)" };
  };

  return (
    <div className="space-y-5 agx-enter">
      <div>
        <h2 className="text-[22px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
          Deployments &amp; Composer Execution Runtime
        </h2>
        <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">
          Two-step review &amp; hash-bound approval per <span className="font-mono-code text-[12px]">deployments.mdx</span>. Approved strategies execute inside isolated <span className="font-mono-code text-[12px]">composer.wasm</span> workers driven by the live host scheduler.
        </p>
      </div>

      {/* Stage New Deployment Card */}
      <form onSubmit={handleStage} className="agx-tile rounded-[16px] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
          <div className="flex items-center gap-2">
            <Rocket className="h-4 w-4 text-[var(--agx-ink-2)]" />
            <h3 className="text-[14px] font-medium text-[var(--agx-ink)]">
              Stage Current Strategy for Paper Approval
            </h3>
          </div>
          <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--agx-positive)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{refusals.length === 0 ? "composer_check passed" : `${refusals.length} refusal(s)`}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Deployment Label</label>
            <input
              type="text"
              value={deployName}
              onChange={(e) => setDeployName(e.target.value)}
              className="h-9 w-full rounded-[9px] border border-black/10 bg-white/85 px-3 text-[13px] text-[var(--agx-ink)]"
            />
          </div>
          <div>
            <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Target Paper Orb</label>
            <select
              value={targetOrbId || activeOrb?.id || ""}
              onChange={(e) => setTargetOrbId(e.target.value)}
              className="h-9 w-full rounded-[9px] border border-black/10 bg-white/85 px-3 text-[13px] text-[var(--agx-ink)]"
            >
              {orbs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.thread ?? "coingecko"})
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={!canStage || staging}
              className="agx-pill-dark flex h-9 w-full items-center justify-center gap-1.5 rounded-[9px] text-[12.5px] font-medium"
            >
              {staging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
              <span>{staging ? "Staging..." : "Stage for Review"}</span>
            </button>
          </div>
        </div>
      </form>

      {error && (
        <div className="rounded-[11px] bg-[var(--agx-negative-soft)] px-4 py-2.5 text-[12.5px] text-[var(--agx-negative)]">
          {error}
        </div>
      )}
      {statusNote && (
        <div className="rounded-[11px] bg-[var(--agx-positive-soft)] px-4 py-2.5 text-[12.5px] text-[var(--agx-positive)]">
          {statusNote}
        </div>
      )}

      {/* Active & Pending Deployments */}
      <div className="space-y-3">
        {deployments.length === 0 ? (
          <div className="agx-tile rounded-[16px] p-8 text-center text-[13px] text-[var(--agx-ink-2)]">
            No active or pending deployments yet. Stage the current strategy above to review its hash and launch a live <span className="font-mono-code">composer.wasm</span> worker.
          </div>
        ) : (
          deployments.map((dep) => {
            const tone = statusTone(dep.status);
            const busy = busyId === dep.id;
            const awaiting = dep.status === "awaiting_approval";
            const isLive = dep.status === "live" || dep.status === "running";
            const isPaused = dep.status === "paused";

            return (
              <div key={dep.id} className="agx-tile rounded-[16px] p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-medium text-[var(--agx-ink)]">{dep.name}</span>
                      <span
                        className="rounded-[6px] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
                        style={{ background: tone.bg, color: tone.fg }}
                      >
                        {dep.status.replace("_", " ")}
                      </span>
                      {dep.runtime && (
                        <span className="font-mono-code rounded-[5px] bg-black/[0.05] px-2 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]">
                          worker: {dep.runtime}
                        </span>
                      )}
                      {dep.versionId !== undefined && (
                        <span className="font-mono-code text-[11px] text-[var(--agx-ink-3)]">
                          v{dep.versionId}
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--agx-ink-2)] tabular-nums">
                      <span>Orb #{dep.orbId ?? "1"}</span>
                      <span>Fills: {dep.fillsCount ?? 0}</span>
                      {dep.lastEvalAt && <span>Last tick: {formatDateTime(dep.lastEvalAt)}</span>}
                      {dep.valuesHash && (
                        <span className="font-mono-code text-[11px] text-[var(--agx-ink-3)]">
                          hash {dep.valuesHash.slice(0, 14)}
                        </span>
                      )}
                    </div>

                    {dep.error && (
                      <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--agx-negative-soft)] px-3 py-1.5 text-[12px] text-[var(--agx-negative)]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>{dep.error}</span>
                      </div>
                    )}
                  </div>

                  {/* Lifecycle Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    {dep.strategy && onLoadDeploymentStrategy && (
                      <button
                        type="button"
                        onClick={() => onLoadDeploymentStrategy(dep.strategy!, dep.name)}
                        className="agx-pill h-8 rounded-[8px] px-2.5 text-[12px] font-medium text-[var(--agx-ink-2)]"
                      >
                        Inspect in Composer
                      </button>
                    )}

                    {awaiting && dep.valuesHash && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            dep.id,
                            () => onApproveDeployment(dep.id, dep.valuesHash!),
                            `Deployment #${dep.id} approved and Composer worker started.`,
                          )
                        }
                        className="agx-pill-dark inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium"
                      >
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                        <span>Approve &amp; Start</span>
                      </button>
                    )}

                    {isLive && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(dep.id, () => onPause(dep.id), `Deployment #${dep.id} paused.`)
                        }
                        className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium text-[var(--agx-ink)]"
                      >
                        <Pause className="h-3.5 w-3.5" />
                        <span>Pause</span>
                      </button>
                    )}

                    {isPaused && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(dep.id, () => onResume(dep.id), `Deployment #${dep.id} resumed.`)
                        }
                        className="agx-pill-dark inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Resume</span>
                      </button>
                    )}

                    {dep.status !== "stopped" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            dep.id,
                            () => onUndeploy(dep.id, false),
                            `Deployment #${dep.id} stopped cleanly.`,
                          )
                        }
                        className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium text-[var(--agx-negative)]"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        <span>Undeploy</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
