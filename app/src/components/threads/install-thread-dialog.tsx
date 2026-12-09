import * as React from "react";
import { ArrowLeft, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { getApiErrorMessage } from "@/api/client";
import { useSectors } from "@/api/hooks/use-sectors";
import { useInstallSectorThread, useSectorThreads } from "@/api/hooks/use-thread-registry";
import { Button } from "@/components/atoms/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/atoms/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/atoms/select";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { getSectorIconComponent, getSectorIconKey, getSectorTint, useSectorSpaceStore } from "@/stores/sector-space-store";
import { displayName } from "@/threads/catalog";
import type { PublicRelease } from "@/threads/install";
import { cn } from "@/utils";

export interface InstallThreadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  release: PublicRelease;
  /** The sector it opens on; the user can pick another of theirs. */
  sectorId: number;
}

/**
 * Add a thread to a sector, Arc-style: the sector on the left, the thread joining it on the right. The same
 * dialog explains a refusal: when the picked sector can't take the thread (the host's `incompatible_reason`),
 * it says why and Install stays off, and the user can pick a sector that can.
 */
export function InstallThreadDialog({ open, onOpenChange, release, sectorId }: InstallThreadDialogProps) {
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data.filter((s) => s.state === "active") : [];
  const [target, setTarget] = React.useState(sectorId);
  React.useEffect(() => {
    if (open) setTarget(sectorId);
  }, [open, sectorId]);

  const rows = useSectorThreads(target);
  const row = rows.data?.find((r) => r.name === release.name);
  const install = useInstallSectorThread(target);
  const sectorIndex = sectors.findIndex((s) => s.id === target);
  const sector = sectors[sectorIndex];
  const { prefs } = useSectorSpaceStore();
  const SectorIcon = getSectorIconComponent(getSectorIconKey(prefs, target, sector?.mode));
  const tint = getSectorTint(prefs, target, sector?.mode, Math.max(0, sectorIndex));

  const name = displayName(release);
  const sectorName = sector?.name ?? `sector ${target}`;
  const reason = row?.incompatible_reason ?? null;
  const installed = Boolean(row?.installed);
  const blocked = reason !== null;

  const confirm = () => {
    if (blocked || installed || install.isPending) return;
    install.mutate(release.name, {
      onSuccess: () => {
        toast.success(`${name} added to ${sectorName}`);
        onOpenChange(false);
      },
      onError: (e) => toast.error(getApiErrorMessage(e, `Could not add ${name}.`)),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="install-thread-dialog"
        data-blocked={blocked ? "true" : "false"}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.defaultPrevented && (e.target as HTMLElement).tagName !== "BUTTON") confirm();
        }}
      >
        <div className="flex items-center justify-center gap-3 pt-2">
          <div className="flex flex-col items-center gap-1.5">
            <span className={cn("grid size-14 place-items-center rounded-2xl ring-1 ring-inset", tint.pillBg, tint.ring)}>
              <SectorIcon className={cn("size-6", tint.pillText)} />
            </span>
            <span
              className={cn(
                "rounded-full px-1.5 text-[10px] font-semibold tracking-wider uppercase",
                sector?.mode === "live" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground",
              )}
            >
              {sector?.mode ?? "…"}
            </span>
          </div>
          <span className={cn("grid size-8 place-items-center rounded-full", blocked ? "bg-destructive/10 text-destructive" : "text-muted-foreground")} aria-hidden>
            {blocked ? <X className="size-4" /> : <ArrowLeft className="size-4" />}
          </span>
          <ThreadIcon name={release.name} label={name} icon={release.icon} size={56} className={cn(blocked && "opacity-60 grayscale")} />
        </div>

        <DialogHeader className="text-center sm:text-center">
          <DialogTitle className="text-balance">
            {blocked ? `Can't add "${name}" to ${sectorName}` : installed ? `"${name}" is in ${sectorName}` : `Add "${name}" to ${sectorName}?`}
          </DialogTitle>
          <DialogDescription className="text-pretty">
            {blocked ? reason : release.account ?? "It runs in its own sandbox and reaches only what it declares."}
          </DialogDescription>
        </DialogHeader>

        {sectors.length > 1 ? (
          <Select value={String(target)} onValueChange={(v) => setTarget(Number(v))}>
            <SelectTrigger className="w-full" aria-label="Sector">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sectors.map((s) => (
                <SelectItem key={s.id} value={String(s.id)}>
                  {s.name} · {s.mode}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {!blocked ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-muted/50 px-4 py-3 text-xs">
            <dt className="text-muted-foreground">Reaches</dt>
            <dd className="min-w-0 truncate font-mono">{release.hosts.length ? release.hosts.join(", ") : "nothing outside"}</dd>
            <dt className="text-muted-foreground">Permissions</dt>
            <dd className="min-w-0 truncate font-mono">{release.permissions.length ? release.permissions.join(", ") : "none"}</dd>
          </dl>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel <kbd className="ml-1 text-[10px] text-muted-foreground">Esc</kbd>
          </Button>
          <Button onClick={confirm} disabled={blocked || installed || install.isPending || !row} data-testid="install-thread-confirm">
            {install.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            {installed ? "Installed" : "Install"} <kbd className="ml-1 text-[10px] opacity-70">Enter</kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
