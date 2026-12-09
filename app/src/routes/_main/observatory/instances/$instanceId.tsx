import * as React from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";

import { getApiErrorMessage } from "@/api/client";
import { getDataThreadCredentialFields, useSectorThreads, useUninstallSectorThread } from "@/api/hooks/use-thread-registry";
import { Button } from "@/components/atoms/button";
import { Skeleton } from "@/components/atoms/skeleton";
import { PaneToggles } from "@/components/molecules/header";
import { RightPane } from "@/components/molecules/right-pane";
import { ThreadSurface } from "@/components/molecules/thread-panel";
import { InstanceConsumersPanel } from "@/components/strategy-builder/wiring-inspector";
import { InstanceCredentialsForm } from "@/components/threads/instance-credentials-form";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { useInstanceSurfacesStore } from "@/stores/instance-surfaces-store";
import { useSectorStore } from "@/stores/sector-store";
import { displayName } from "@/threads/catalog";

export const Route = createFileRoute("/_main/observatory/instances/$instanceId")({
  component: InstancePage,
});

/**
 * An installed data thread, opened from its sector in the sidebar: its own panel fills the page (the same
 * pipeline an orb's uses), and the host's own controls (credentials, who uses it, uninstall) sit in the right
 * pane, outside the panel. A panel's `connect` ask opens that pane.
 */
function InstancePage() {
  const { instanceId: raw } = Route.useParams();
  const instanceId = Number(raw);
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const rowsQuery = useSectorThreads(sectorId);
  const row = rowsQuery.data?.find((r) => r.instance_id === instanceId && r.installed);
  const { open: paneOpen, setOpen: setPaneOpen } = useInstanceSurfacesStore();
  const uninstall = useUninstallSectorThread(sectorId);
  const navigate = useNavigate();
  const credsRef = React.useRef<HTMLInputElement | null>(null);
  const [surfaceVersion, setSurfaceVersion] = React.useState(0);
  const refreshSurface = React.useCallback(() => setSurfaceVersion((n) => n + 1), []);

  const openCredentials = React.useCallback(() => {
    setPaneOpen(true);
    window.setTimeout(() => credsRef.current?.focus(), 0);
  }, [setPaneOpen]);

  if (rowsQuery.isLoading) {
    return (
      <div className="space-y-3 p-6" data-testid="instance-skeleton">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!row) {
    return (
      <div className="p-6 text-sm text-muted-foreground" data-testid="instance-missing">
        This thread isn&rsquo;t installed in the current sector.{" "}
        <Link to="/observatory/threads" className="underline underline-offset-4 hover:text-foreground">
          Browse threads
        </Link>
      </div>
    );
  }

  const release = row.release;
  const name = displayName(release);

  return (
    <div className="flex h-[calc(100svh-2.75rem)] min-h-0 flex-col" data-testid="instance-page" data-thread-name={row.name}>
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border/60 px-4">
        <ThreadIcon name={release.name} label={name} icon={release.icon} size={22} />
        <span className="truncate text-[13px] font-medium">{name}</span>
        <span className="text-xs text-muted-foreground">v{release.version}</span>
      </div>
      <div className="min-h-0 flex-1">
        <ThreadSurface key={`${release.hash}:${surfaceVersion}`} fill hash={release.hash} instanceId={instanceId} ui={release.ui} onAsk={openCredentials} />
      </div>

      {paneOpen ? (
        <RightPane label="Thread settings" testId="instance-pane" toggles={<PaneToggles />} title={<span className="truncate text-[13px] font-medium">{name}</span>}>
          <div className="min-h-0 flex-1 space-y-8 overflow-y-auto p-4 slick-scrollbar">
            {release.permissions.includes("secrets") ? (
              <section className="space-y-3" data-testid="instance-credentials-section">
                <h2 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Credentials</h2>
                <InstanceCredentialsForm
                  instanceId={instanceId}
                  fields={getDataThreadCredentialFields(release)}
                  firstInputRef={credsRef}
                  onSaved={refreshSurface}
                  onDeleted={refreshSurface}
                />
              </section>
            ) : null}
            <section className="space-y-3">
              <h2 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Consumers</h2>
              <InstanceConsumersPanel instanceId={instanceId} />
            </section>
            <section className="flex flex-col items-start gap-3 border-t border-border/60 pt-5">
              <Link
                to="/observatory/threads/$id"
                params={{ id: release.hash }}
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <ExternalLink className="size-3.5" /> Store details
              </Link>
              <Button
                size="sm"
                variant="outline"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={uninstall.isPending}
                onClick={() =>
                  uninstall.mutate(row.name, {
                    onSuccess: () => {
                      toast.success(`${name} uninstalled`);
                      void navigate({ to: "/observatory/threads" });
                    },
                    onError: (e) => toast.error(getApiErrorMessage(e, `Could not uninstall ${name}.`)),
                  })
                }
              >
                Uninstall
              </Button>
            </section>
          </div>
        </RightPane>
      ) : null}
    </div>
  );
}
