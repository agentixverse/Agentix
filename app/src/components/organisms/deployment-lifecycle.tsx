/**
 * The deployment lifecycle in the studio (9.2-master-r1 F1): deploy happens
 * from the editor; this panel is where each deployment of the open file is
 * approved, paused, resumed, and un-deployed — every write against the live
 * host routes in `use-deployments`. An approval shows exactly what is being
 * approved: the values, each value's source (`sources`), and the `values_hash`
 * the approve call sends back; the host refuses anything that drifted.
 *
 * Un-deploy renders the route's own refusal question (via `UndeployDialog`):
 * the app writes no question of its own, so the positions listed are the ones
 * the host refused about.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import {
  approveDeploymentRequest,
  approveUpgradeRequest,
  holdUpgradeRequest,
  asUndeployQuestion,
  createDeploymentRequest,
  declineDeploymentRequest,
  pauseDeploymentRequest,
  resumeDeploymentRequest,
  undeployDeploymentRequest,
  useDeployments,
  type HostDeployment,
} from "@/api/hooks/use-deployments";
import { useOrbs } from "@/api/hooks/use-orbs";
import { Button } from "@/components/atoms/button";
import { UndeployDialog } from "@/components/organisms/undeploy-dialog";
import { DataSurface } from "@/components/molecules/data-surface";
import type { UndeployChoice, UndeployRefusal, UndeployResult } from "@/types/strategy-compile";

type FittedValues = Record<string, number>;

function fittedValuesOf(d: HostDeployment): FittedValues {
  if (!d.fitted) return {};
  try {
    const parsed = JSON.parse(d.fitted) as { values?: unknown };
    return typeof parsed.values === "object" && parsed.values !== null ? (parsed.values as FittedValues) : {};
  } catch {
    return {};
  }
}

function fileNameOf(d: HostDeployment): string {
  if (d.file) {
    try {
      const parsed = JSON.parse(d.file) as { name?: unknown };
      if (typeof parsed.name === "string" && parsed.name) return parsed.name;
    } catch {
      // fall through
    }
  }
  return `Deployment #${d.id}`;
}

export function DeploymentsPanel({ sectorId, fileName, file }: { sectorId: number | undefined; fileName: string; file: unknown }) {
  const state = useDeployments(sectorId);
  const queryClient = useQueryClient();
  return (
    <section className="mt-8" data-testid="deployments-panel">
      <h2 className="text-sm font-semibold">Deployments of this strategy</h2>
      <DeployForm
        sectorId={sectorId}
        fileText={JSON.stringify(file)}
        onDeployed={() => void queryClient.invalidateQueries({ queryKey: ["deployments", sectorId] })}
      />
      <DataSurface state={state} className="mt-2">
        {(deployments) => {
          const mine = deployments.filter((d) => fileNameOf(d) === fileName);
          return mine.length === 0 ? (
            <p className="text-muted-foreground text-sm">No deployments yet — deploy this file to start trading.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {mine.map((d) => (
                <DeploymentRow key={d.id} deployment={d} sectorId={sectorId} />
              ))}
            </div>
          );
        }}
      </DataSurface>
    </section>
  );
}

function DeploymentRow({ deployment: d, sectorId }: { deployment: HostDeployment; sectorId: number | undefined }) {
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState<UndeployRefusal | null>(null);
  const [outcome, setOutcome] = useState<UndeployResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["deployments", sectorId] });

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setPending(true);
    try {
      await fn();
      invalidate();
    } catch (e) {
      setError(getApiErrorMessage(e, "That change was refused."));
    } finally {
      setPending(false);
    }
  };

  const undeploy = async (choice?: UndeployChoice) => {
    setError(null);
    setPending(true);
    try {
      const res = await undeployDeploymentRequest(d.id, choice === undefined ? undefined : choice === "close_now");
      setQuestion(null);
      setOutcome(res);
      invalidate();
    } catch (e) {
      const refused = asUndeployQuestion(e);
      if (refused) setQuestion(refused);
      else setError(getApiErrorMessage(e, "Could not un-deploy."));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3" data-testid="deployment-row" data-state={d.state}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{fileNameOf(d)}</span>
        <span className="text-muted-foreground text-xs">#{d.id} · every {d.interval}</span>
        <span className="text-muted-foreground ml-auto text-xs">{stateLabel(d.state)}</span>
      </div>
      <p className="text-muted-foreground font-mono text-[11px]">
        {d.assets.join(" · ")} · values_hash <span data-testid={`d${d.id}-values-hash`}>{d.values_hash}</span>
      </p>

      {d.state === "awaiting_approval" && <Approval d={d} pending={pending} onApprove={() => void act(() => approveDeploymentRequest(d.id, d.values_hash))} onDecline={() => void act(() => declineDeploymentRequest(d.id))} />}

      {(d.upgrade || d.pending_upgrade) && (
        <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/30" data-testid="upgrade-banner">
          <p className="text-xs font-medium">
            A newer version of this template is available: <code className="font-mono break-all">{d.upgrade?.version ?? d.pending_upgrade?.version}</code>
          </p>
          {d.pending_upgrade ? (
            <p className="text-muted-foreground font-mono text-[11px]">
              held: <span data-testid={`d${d.id}-upgrade-hash`}>{d.pending_upgrade.hash}</span>
            </p>
          ) : (
            <p className="text-muted-foreground text-xs">Hold it first, then approve it as held — an upgrade is approved like a deployment, for new missions only.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={pending} onClick={() => void act(() => holdUpgradeRequest(d.id, d.upgrade?.version))} data-testid="upgrade-hold">
              Hold
            </Button>
            <Button size="sm" disabled={pending || !d.pending_upgrade} onClick={() => void act(() => approveUpgradeRequest(d.id, d.pending_upgrade!.hash))} data-testid="upgrade-approve">
              Approve upgrade
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {d.state === "deployed" && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void act(() => pauseDeploymentRequest(d.id))} data-testid="deployment-pause">
            Pause
          </Button>
        )}
        {d.state === "paused" && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void act(() => resumeDeploymentRequest(d.id))} data-testid="deployment-resume">
            Resume
          </Button>
        )}
        {(d.state === "deployed" || d.state === "paused" || d.state === "winding_down") && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void undeploy()} data-testid="deployment-undeploy">
            Un-deploy
          </Button>
        )}
      </div>

      {error ? <p className="text-sm text-red-600" data-testid="deployment-error">{error}</p> : null}
      <UndeployDialog
        question={question}
        outcome={outcome}
        error={null}
        isPending={pending}
        onChoose={(choice) => void undeploy(choice)}
        onDismiss={() => {
          setQuestion(null);
          setOutcome(null);
        }}
      />
    </div>
  );
}

function stateLabel(state: string): string {
  switch (state) {
    case "deployed":
      return "Live";
    case "paused":
      return "Paused";
    case "winding_down":
      return "Winding down";
    case "awaiting_approval":
      return "Awaiting approval";
    case "stopped":
      return "Stopped";
    default:
      return state;
  }
}

/** Exactly what the approval approves — values, each value's source, the hash. */
function Approval({ d, pending, onApprove, onDecline }: { d: HostDeployment; pending: boolean; onApprove: () => void; onDecline: () => void }) {
  const values = fittedValuesOf(d);
  const names = Object.keys(values);
  return (
    <div className="flex flex-col gap-2 rounded-md border p-2" data-testid="approval-block">
      <p className="text-xs font-medium">What is being approved</p>
      {names.length === 0 ? (
        <p className="text-muted-foreground text-xs">No values were fitted.</p>
      ) : (
        <ul className="divide-y text-sm" data-testid="approval-values">
          {names.map((name) => (
            <li key={name} className="flex items-baseline justify-between gap-3 py-1">
              <span className="font-mono text-xs">{name}</span>
              <span className="text-muted-foreground text-xs">
                {values[name]} · from <span data-testid={`d${d.id}-source-${name}`}>{d.sources[name]?.source ?? "?"}</span>{d.sources[name]?.reason ? <span> · {d.sources[name]!.reason}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending} onClick={onApprove} data-testid="deployment-approve">
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : null} Approve as shown
        </Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={onDecline} data-testid="deployment-decline">
          Decline
        </Button>
      </div>
    </div>
  );
}

/**
 * Deploy THIS file: version_id + orb + trade + interval, POST /deployments.
 * A draft file is not a version (the test panel's rule): the version is
 * given, never invented; the file the deployment pins is this file's current
 * text. A refusal is the host's sentence, verbatim.
 */
export function DeployForm({ sectorId, fileText, onDeployed }: { sectorId: number | undefined; fileText: string; onDeployed: () => void }) {
  const orbs = useOrbs(sectorId);
  const [version, setVersion] = useState("");
  const [orbId, setOrbId] = useState<number | undefined>(undefined);
  const [trade, setTrade] = useState("");
  const [interval, setInterval] = useState("1s");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const connected = orbs.status === "ready" ? orbs.data.filter((o) => o.state === "connected") : [];

  const deploy = async () => {
    setError(null);
    const versionId = Number(version);
    if (!Number.isInteger(versionId) || versionId <= 0) {
      setError("Give the template version to deploy — a draft file is not a version.");
      return;
    }
    if (orbId === undefined) {
      setError("Pick the sector's connected orb to deploy onto.");
      return;
    }
    let tradePayload: unknown;
    if (trade.trim()) {
      try {
        tradePayload = JSON.parse(trade);
      } catch {
        setError('the trade does not parse as JSON — a trade shapes like {"spot":{"assets":["...","..."],"side":"buy","qty":{...}}}');
        return;
      }
      if (!tradePayload || typeof tradePayload !== "object") {
        setError("the trade must be a JSON object.");
        return;
      }
    }
    setBusy(true);
    try {
      await createDeploymentRequest({
        command_id: `studio-deploy-${Date.now()}`,
        version_id: versionId,
        orb_id: orbId,
        ...(tradePayload === undefined ? {} : { trade: tradePayload }),
        interval: interval.trim() || "1s",
        file: fileText,
      });
      onDeployed();
    } catch (e) {
      setError(getApiErrorMessage(e, "The host refused the deploy."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-lg border p-3" data-testid="deploy-form">
      <p className="text-xs font-medium">Deploy this file</p>
      <div className="flex flex-wrap gap-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">version_id</span>
          <input className="rounded border bg-background px-2 py-1 text-sm" value={version} onChange={(e) => setVersion(e.target.value)} data-testid="deploy-version" inputMode="numeric" />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">orb</span>
          <select className="rounded border bg-background px-2 py-1 text-sm" value={orbId ?? ""} onChange={(e) => setOrbId(e.target.value ? Number(e.target.value) : undefined)} data-testid="deploy-orb">
            <option value="">— pick one —</option>
            {connected.map((o) => (
              <option key={o.id} value={o.id}>{o.name} (#{o.id})</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">interval</span>
          <input className="rounded border bg-background px-2 py-1 text-sm" value={interval} onChange={(e) => setInterval(e.target.value)} data-testid="deploy-interval" />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">trade (JSON; empty = the version's defaults)</span>
        <textarea className="rounded border bg-background px-2 py-1 font-mono text-xs" rows={3} value={trade} onChange={(e) => setTrade(e.target.value)} data-testid="deploy-trade" />
      </label>
      <div>
        <Button size="sm" disabled={busy} onClick={() => void deploy()} data-testid="deploy-submit">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : null} Deploy to approval
        </Button>
      </div>
      {error ? <p className="text-sm text-red-600" data-testid="deploy-error">{error}</p> : null}
    </div>
  );
}
