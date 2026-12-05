import * as React from "react";
import { ArrowUpRight, ChevronRight, GitCompare, PowerOff, UploadCloud } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { MissionRow } from "@/api/hooks/use-trades";
import { WiringInspector } from "@/components/strategy-builder/wiring-inspector";
import { cn } from "@/utils";

/**
 * The Live-mode right panel: "what is it doing right now?". The deployment, its orb, its missions and every
 * control over it (pause, upgrade, undeploy, kill) in one place (context/design/strategy-page-inventory.md).
 */
export interface LivePanelProps {
  deployment: HostDeployment | null;
  orb: { id: number; name: string; network: string } | null;
  missions: readonly MissionRow[];
  onPauseToggle: () => void;
  onOpenModal: (modal: "deploy" | "upgrade" | "undeploy") => void;
  onOpenPage: (page: "compare") => void;
  onSelectMission: (missionId: number) => void;
}

const STATE_TONE: Record<string, string> = {
  deployed: "bg-emerald-500",
  paused: "bg-amber-500",
  winding_down: "bg-amber-500",
  awaiting_approval: "bg-sky-500",
};

export function LivePanel(p: LivePanelProps) {
  const d = p.deployment;
  if (!d) {
    return (
      <div className="flex h-full flex-col gap-3 p-4 text-sm" data-testid="live-panel">
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
          This strategy isn't running. Deploy it on an orb, and its missions show up here as they open.
        </p>
      </div>
    );
  }

  const open = p.missions.filter((m) => m.state !== "closed");
  const closed = p.missions.length - open.length;

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4 text-sm" data-testid="live-panel">
      {/* 1. The deployment */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-outfit text-base font-semibold tracking-tight text-balance">Deployment #{d.id}</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] font-medium">
            <span className={cn("size-1.5 rounded-full", STATE_TONE[d.state] ?? "bg-muted-foreground/50")} />
            {d.state.replaceAll("_", " ")}
          </span>
        </div>
        <dl className="divide-y divide-border/50 overflow-hidden rounded-xl shadow-xs ring-1 ring-border/50 text-xs">
          <div className="flex items-center justify-between px-3 py-2">
            <dt className="text-muted-foreground">Orb</dt>
            <dd>
              {p.orb ? (
                <Link
                  to="/observatory/orbs/$orbId"
                  params={{ orbId: String(p.orb.id) }}
                  className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                >
                  {p.orb.name} <ArrowUpRight className="size-3" />
                </Link>
              ) : (
                <span className="font-mono">#{d.orb_id}</span>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <dt className="text-muted-foreground">Version</dt>
            <dd className="font-mono">v{d.version_id}</dd>
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <dt className="text-muted-foreground">Checks every</dt>
            <dd className="font-mono">{d.interval}</dd>
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <dt className="text-muted-foreground">Last bar</dt>
            <dd className="font-mono">{d.last_bar ? new Date(d.last_bar).toLocaleTimeString() : "—"}</dd>
          </div>
        </dl>

        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" variant="outline" onClick={() => p.onOpenModal("undeploy")}>
            <PowerOff className="size-3.5" /> Undeploy
          </Button>
          {d.upgrade ? (
            <Button size="sm" variant="outline" onClick={() => p.onOpenModal("upgrade")}>
              <UploadCloud className="size-3.5" /> Upgrade to v{d.upgrade.version}
            </Button>
          ) : null}
        </div>
      </section>

      {d.wiring ? (
        <section>
          <WiringInspector wiring={d.wiring} compact title="Wired handles" />
        </section>
      ) : null}

      {/* 2. Its missions */}
      <section className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <h3 className="text-xs font-semibold text-foreground">Missions</h3>
          <span className="text-[11px] text-muted-foreground">
            {open.length} open · {closed} closed
          </span>
        </div>
        {p.missions.length === 0 ? (
          <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
            None yet. A mission opens on the strategy's next schedule tick.
          </p>
        ) : (
          <ul className="divide-y divide-border/50 overflow-hidden rounded-xl shadow-xs ring-1 ring-border/50">
            {p.missions.slice(0, 12).map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <button
                  type="button"
                  onClick={() => p.onSelectMission(m.id)}
                  className="cursor-pointer font-mono text-foreground hover:underline"
                >
                  Mission #{m.id}
                </button>
                <span className="flex items-center gap-2">
                  <Badge variant={m.state === "closed" ? "outline" : "secondary"}>{m.state}</Badge>
                  <Link
                    to="/missions/$missionId"
                    params={{ missionId: String(m.id) }}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`Open mission ${m.id}`}
                  >
                    <ArrowUpRight className="size-3.5" />
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <nav className="-mx-4 mt-auto -mb-4 border-t border-sidebar-border">
        <button
          type="button"
          onClick={() => p.onOpenPage("compare")}
          data-testid="open-page-compare"
          className="flex h-10 w-full cursor-pointer items-center gap-2 px-4 text-left text-[13px] transition-colors hover:bg-sidebar-accent/50"
        >
          <GitCompare className="size-3.5 text-muted-foreground" />
          Compare scout
          <ChevronRight className="ml-auto size-3.5 text-muted-foreground" />
        </button>
      </nav>
    </div>
  );
}
