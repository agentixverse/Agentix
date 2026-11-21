import { createFileRoute } from "@tanstack/react-router";
import { useParams } from "@/hooks/navigation";

import { useTemplates } from "@/api/hooks/use-templates";
import { useSectorStore } from "@/stores/sector-store";
import { DeploymentsPanel } from "@/components/organisms/deployment-lifecycle";
import { StudioEditor } from "@/components/studio/studio-editor";

export const Route = createFileRoute("/_main/observatory/strategies/$strategyId")({
  component: StrategyStudioPage,
});

/**
 * The studio for one strategy file (9.2e M1), addressed by its file hash.
 * The file and its instruments arrive with the list entry; the editor holds
 * only the draft and re-checks it on every edit.
 */
function StrategyStudioPage() {
  const params = useParams();
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  const state = useTemplates(activeSectorId ?? undefined);

  if (state.status === "loading") {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8">
        <p className="text-muted-foreground text-sm">Loading…</p>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8" data-testid="strategy-error">
        <p className="text-sm font-medium">{state.message}</p>
        {state.detail ? <p className="text-muted-foreground text-xs">{state.detail}</p> : null}
        <button type="button" className="mt-2 w-fit rounded border px-2 py-1 text-xs" onClick={state.retry}>
          Retry
        </button>
      </div>
    );
  }

  const entry = state.data.find((e) => e.hash === params.strategyId);
  if (!entry) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8" data-testid="strategy-missing">
        <p className="text-sm">No strategy with that file hash in this tradespace.</p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">{entry.name || "Strategy"}</h1>
      </header>
      <StudioEditor
        key={entry.hash}
        initialText={JSON.stringify(entry.file, null, 2)}
        instruments={entry.instruments}
        name={entry.name}
        sectorId={activeSectorId ?? entry.sectors[0]}
        templateId={entry.template_id}
      />
      <DeploymentsPanel sectorId={activeSectorId ?? entry.sectors[0]} fileName={entry.name} file={entry.file} />
    </div>
  );
}

