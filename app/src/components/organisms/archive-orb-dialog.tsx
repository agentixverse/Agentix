/**
 * The archive dialog (9.2d) — "Archive asks first" (decision 39).
 *
 * The orb can't be archived with a mission open (state-machine.mdx, Orb:
 * `connected --> archived: no open mission or action in flight`; the host
 * refuses 409 with the count). So the dialog says what is still open and
 * offers:
 *   1. `Close them first` — for each open mission a `POST /sectors/:id/kill`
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
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import {
  useOrbOpenMissions,
  flattenOrbRequest,
  archiveOrbRequest,
  type OrbMission,
} from "@/api/hooks/use-orbs";
import { getApiErrorMessage } from "@/api/client";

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
      // one flatten on the orb per open mission (server dedupes by kill id).
      for (const m of missions) {
        if (sectorId === undefined) break;
        await flattenOrbRequest(sectorId, orbId);
        void m;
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
            <p className="text-sm text-muted-foreground">Reading what is open…</p>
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
              {busy === "flatten" ? "Closing…" : "Close them first"}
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
