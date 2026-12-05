/**
 * The archive dialog (9.2d) — "Archive asks first" (decision 39).
 *
 * The orb can't be archived with a mission open (state-machine.mdx, Orb:
 * `connected --> archived: no open mission or action in flight`; the host
 * refuses 409 with the count). So the dialog says what is still open and
 * offers:
 *   1. `Liquidate them first` — for each open mission a `POST /sectors/:id/kill`
 *      flatten on the orb, then Archive proceeds now; if the host still
 *      refuses, its refusal is shown verbatim.
 *   2. `Ask me before I archive` — the user just closes this: the orb stays
 *      open until they press Archive again.
 *
 * Copy is the user's only: a refusal is the host's sentence, verbatim.
 */

import * as React from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Button } from "@/components/atoms/button";
import { Skeleton } from "@/components/atoms/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import {
  useOrbOpenMissions,
  flattenOrbRequest,
  archiveOrbRequest,
  type OrbMission,
} from "@/api/hooks/use-orbs";
import { useDeployments, type HostDeployment } from "@/api/hooks/use-deployments";
import { getApiErrorMessage } from "@/api/client";

/** A deployment's strategy name, read off its file (the file is its wire identity). */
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

export function ArchiveOrbDialog({
  orbId,
  sectorId,
  open,
  onOpenChange,
}: {
  orbId: number;
  sectorId: number | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const openMissions = useOrbOpenMissions(orbId);
  const missions: OrbMission[] = openMissions.status === "ready" ? openMissions.data : [];
  // The strategies of THIS orb that archiving stops, listed by name before the
  // operator confirms. One deployments read, filtered by orb.
  const deployments = useDeployments(sectorId);
  const stopping = deployments.status === "ready"
    ? deployments.data.filter((d) => d.orb_id === orbId && d.state !== "stopped")
    : [];
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [message, setMessage] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const finish = () => {
    void queryClient.invalidateQueries({ queryKey: ["orb", orbId] });
    void queryClient.invalidateQueries({ queryKey: ["orbs"] });
    onOpenChange(false);
    void navigate({ to: "/observatory/orbs" });
  };

  const closeFirst = async () => {
    setMessage(null);
    setBusy("flatten");
    try {
      // ONE flatten on the orb: it orders the close of every open mission of
      // the orb (server dedupes by kill id). One request per mission repeats
      // the same order N times — the loop here used to do exactly that.
      if (sectorId !== undefined) {
        await flattenOrbRequest(sectorId, orbId);
      }
      void queryClient.invalidateQueries({ queryKey: ["orb-open-missions", orbId] });
      if (sectorId !== undefined) void queryClient.invalidateQueries({ queryKey: ["sector-kills", sectorId] });
      // then Archive proceeds now (decision 39: archive asks first) — the
      // host may still refuse; if it does, its refusal is shown verbatim.
      setBusy("archive");
      await archiveOrbRequest(orbId);
      finish();
    } catch (e: unknown) {
      setMessage(getApiErrorMessage(e, "Could not close the open missions."));
      void queryClient.invalidateQueries({ queryKey: ["orb-open-missions", orbId] });
      setBusy(null);
    }
  };

  const archive = async () => {
    setMessage(null);
    setBusy("archive");
    try {
      await archiveOrbRequest(orbId);
      finish();
    } catch (e: unknown) {
      setMessage(getApiErrorMessage(e, "The host refused the archive."));
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="archive-dialog">
        <DialogHeader>
          <DialogTitle>Archive this orb?</DialogTitle>
          <DialogDescription>
            An orb can&apos;t be archived with a mission open. Nothing on this page is a copy of the archive itself —
            the host decides, and says why if it refuses.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {openMissions.status === "loading" ? (
            <div className="space-y-2 rounded-md border border-border/50 p-3" aria-label="Loading open missions">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : openMissions.status === "error" ? (
            <p className="text-sm text-destructive">{openMissions.message}</p>
          ) : missions.length === 0 ? (
            <p className="text-sm" data-testid="archive-open-none">
              Nothing is open on this orb. Archive proceeds when you say so.
            </p>
          ) : (
            <div>
              <p className="text-sm" data-testid="archive-open-list">
                Still open on this orb:
              </p>
              <ul className="mt-2 flex flex-col gap-1">
                {missions.map((m) => (
                  <li key={m.id} className="flex items-center justify-between rounded-md border p-2 text-sm">
                    <span>Mission {m.id}</span>
                    <span className="text-xs text-muted-foreground">{m.state}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {deployments.status === "error" ? (
            <p className="text-sm text-destructive" data-testid="archive-strategies-error">{deployments.message}</p>
          ) : stopping.length > 0 ? (
            <div>
              <p className="text-sm" data-testid="archive-stop-list">
                These strategies of this orb will stop:
              </p>
              <ul className="mt-2 flex flex-col gap-1">
                {stopping.map((d) => (
                  <li key={d.id} className="flex items-center justify-between rounded-md border p-2 text-sm">
                    <span>{fileNameOf(d)}</span>
                    <span className="text-xs text-muted-foreground">{d.state}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {message ? (
            <p className="rounded-md border p-3 text-sm" data-testid="archive-message">
              {message}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => onOpenChange(false)}
          >
            Ask me before I archive
          </Button>
          {missions.length > 0 ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => void closeFirst()}
            >
              {busy === "flatten" ? "Liquidating…" : "Liquidate them first"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="destructive"
            disabled={busy !== null || missions.length > 0}
            onClick={() => void archive()}
          >
            {busy === "archive" ? "Archiving…" : "Archive"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
