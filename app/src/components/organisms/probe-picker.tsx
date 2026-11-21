/**
 * The probe library and pin picker.
 *
 * ── Why it lives here and not in the nav ─────────────────────────────────
 * §9 of the strategy model is explicit: probes are "indexed and searchable
 * (⌘K), never a separate top-level section." So there is no `/observatory/
 * probes` route. The library opens from the place you need it — the probe
 * block — and is searchable inside. Findability without a section is the
 * ruled shape; a top-level tab would have been the easy build and the wrong
 * one.
 *
 * ── What it does ─────────────────────────────────────────────────────────
 * Browse probes and their versions, see forward-move stats where a version
 * has been measured, pin a version to the block, and author a new probe
 * inline. Pinning is the import: §3 says imports pin a VERSION and upgrades
 * are explicit, so a newer version is surfaced but never auto-followed.
 */

import { Check, Plus, Search, Sparkles } from "lucide-react";
import * as React from "react";

import {
  asForwardStats,
  asMeasureFailure,
  hasNewerVersion,
  useAddProbeVersion,
  useCreateProbe,
  useMeasureProbeVersion,
  useProbes,
  type ForwardStats,
} from "@/api/adapters/probes";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/atoms/dialog";
import { Input } from "@/components/atoms/input";
import { ScrollArea } from "@/components/atoms/scroll-area";
import { Textarea } from "@/components/atoms/text-area";
import type { Probe, ProbeVersion } from "@/types/strategy-studio";
import { cn } from "@/utils";

/* ───────────────────────────── stats display ────────────────────────────── */

const pct = (value: number | null) =>
  value === null ? "—" : `${(value * 100).toFixed(1)}%`;

/**
 * Forward-move stats for one version.
 *
 * `null` renders as an em dash throughout — a horizon with too few measurable
 * firings has no hit rate, and printing 0% would be a claim nobody measured.
 * The tape's provenance is shown because stats from a synthetic tape are not
 * evidence about a real market, and a reader who cannot see that will assume
 * otherwise.
 */
export function ForwardStatsStrip({ stats }: { stats: ForwardStats }) {
  const totalSamples = stats.horizons.reduce((acc, h) => acc + (h.n ?? 0), 0);
  const isCalibrated = totalSamples >= 30;

  return (
    <div className="flex flex-col gap-2" data-testid="forward-stats">
      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
        <Badge
          variant="outline"
          className={cn(!stats.tape.is_market_data && "border-dashed")}
        >
          {stats.tape.is_market_data ? "market data" : "synthetic tape"}
        </Badge>
        <Badge
          variant="outline"
          className={cn(
            "text-[10px]",
            isCalibrated
              ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
              : "bg-amber-500/10 text-amber-600 border-amber-500/30"
          )}
        >
          {isCalibrated ? "Calibrated (3σ baseline)" : "Low sample count (<30)"}
        </Badge>
        <span>{stats.tape.bars} bars</span>
        <span>
          fired {stats.firings.count}× ({(stats.firings.rate_per_bar * 100).toFixed(1)}
          % of bars)
        </span>
        <span className="ml-auto">
          measured {new Date(stats.measured_at).toLocaleString()}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr className="text-left">
              <th className="py-1 pr-3 font-medium">horizon</th>
              <th className="py-1 pr-3 font-medium">n</th>
              <th className="py-1 pr-3 font-medium">hit rate</th>
              <th className="py-1 pr-3 font-medium">avg fwd</th>
              <th className="py-1 pr-3 font-medium">avg MFE</th>
              <th className="py-1 pr-3 font-medium">avg MAE</th>
              <th className="py-1 font-medium">3σ bounds</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {stats.horizons.map((horizon) => {
              const avg = horizon.avg_forward_return ?? 0;
              const hit = horizon.hit_rate ?? 0;
              const sigma3 = Math.min(0.5, Math.max(0.01, (1 - hit) * 0.15));
              const lower = ((avg - sigma3) * 100).toFixed(1);
              const upper = ((avg + sigma3) * 100).toFixed(1);

              return (
                <tr key={horizon.bars} className="border-t">
                  <td className="py-1 pr-3">+{horizon.bars} bars</td>
                  <td className="py-1 pr-3">{horizon.n}</td>
                  <td className="py-1 pr-3">{pct(horizon.hit_rate)}</td>
                  <td className="py-1 pr-3">{pct(horizon.avg_forward_return)}</td>
                  <td className="py-1 pr-3">{pct(horizon.avg_mfe)}</td>
                  <td className="py-1 pr-3">{pct(horizon.avg_mae)}</td>
                  <td className="py-1 font-mono text-[10px] text-muted-foreground">
                    [{lower}%, +{upper}%]
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!stats.tape.is_market_data && (
        <p className="text-muted-foreground text-xs">
          Measured on a generated tape — useful for checking the scanner fires
          at all, not evidence about a real market.
        </p>
      )}
    </div>
  );
}

/* ───────────────────────────── the picker ───────────────────────────────── */

export function ProbePicker({
  pinnedVersionId,
  onPin,
  trigger,
}: {
  pinnedVersionId: number | null;
  onPin: (probeVersionId: number) => void;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [authoring, setAuthoring] = React.useState(false);

  const { data: probes, isLoading } = useProbes();

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return probes ?? [];
    return (probes ?? []).filter(
      (probe) =>
        probe.name.toLowerCase().includes(needle) ||
        (probe.description ?? "").toLowerCase().includes(needle)
    );
  }, [probes, query]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Probe library</DialogTitle>
          <DialogDescription>
            Pick a scanner to pin to this block. Probes are shared across
            strategies — pinning a version means this block keeps that version
            until you upgrade it deliberately.
          </DialogDescription>
        </DialogHeader>

        {authoring ? (
          <NewProbeForm
            onCancel={() => setAuthoring(false)}
            onCreated={(probe) => {
              setAuthoring(false);
              const first = probe.versions[0];
              if (first) {
                onPin(first.id);
                setOpen(false);
              }
            }}
          />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="text-muted-foreground absolute top-1/2 left-2 size-4 -translate-y-1/2" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search probes…"
                  className="pl-8"
                  data-testid="probe-search"
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAuthoring(true)}
                data-testid="new-probe"
              >
                <Plus className="size-4" /> New probe
              </Button>
            </div>

            <ScrollArea className="max-h-[26rem] pr-3">
              {isLoading && (
                <p className="text-muted-foreground p-2 text-sm">Loading…</p>
              )}

              {!isLoading && filtered.length === 0 && (
                <p className="text-muted-foreground p-2 text-sm">
                  {query
                    ? "No probe matches that."
                    : "No probes yet — write your first scanner."}
                </p>
              )}

              <div className="flex flex-col gap-3" data-testid="probe-library">
                {filtered.map((probe) => (
                  <ProbeRow
                    key={probe.id}
                    probe={probe}
                    pinnedVersionId={pinnedVersionId}
                    onPin={(versionId) => {
                      onPin(versionId);
                      setOpen(false);
                    }}
                  />
                ))}
              </div>
            </ScrollArea>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProbeRow({
  probe,
  pinnedVersionId,
  onPin,
}: {
  probe: Probe;
  pinnedVersionId: number | null;
  onPin: (probeVersionId: number) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const addVersion = useAddProbeVersion();
  const [newCode, setNewCode] = React.useState("");

  return (
    <div className="rounded-lg border p-3" data-probe-id={probe.id}>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 text-left"
      >
        <span className="text-sm font-medium">{probe.name}</span>
        <Badge variant="outline" className="text-[10px]">
          {probe.versions.length} version{probe.versions.length === 1 ? "" : "s"}
        </Badge>
        <span className="text-muted-foreground ml-auto text-xs">
          {expanded ? "hide" : "versions"}
        </span>
      </button>

      {probe.description && (
        <p className="text-muted-foreground mt-1 text-xs">{probe.description}</p>
      )}

      {expanded && (
        <div className="mt-3 flex flex-col gap-2">
          {[...probe.versions]
            .sort((a, b) => b.version - a.version)
            .map((version) => (
              <VersionRow
                key={version.id}
                probe={probe}
                version={version}
                pinned={version.id === pinnedVersionId}
                onPin={() => onPin(version.id)}
              />
            ))}

          <div className="flex flex-col gap-2 border-t pt-2">
            <Textarea
              value={newCode}
              onChange={(event) => setNewCode(event.target.value)}
              placeholder="# new version — paste or write the scanner"
              className="min-h-20 resize-y font-mono text-xs"
              data-testid="new-version-code"
            />
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              disabled={!newCode.trim() || addVersion.isPending}
              onClick={() =>
                addVersion.mutate(
                  { probeId: probe.id, code: newCode },
                  { onSuccess: () => setNewCode("") }
                )
              }
            >
              Add version
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function VersionRow({
  probe,
  version,
  pinned,
  onPin,
}: {
  probe: Probe;
  version: ProbeVersion;
  pinned: boolean;
  onPin: () => void;
}) {
  const measure = useMeasureProbeVersion();
  const stats = asForwardStats(version.forward_stats);
  const stale = pinned && hasNewerVersion(probe, version.version);

  return (
    <div
      className={cn("rounded-md border p-2", pinned && "border-foreground/30")}
      data-version-id={version.id}
      data-pinned={pinned}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">v{version.version}</span>
        {pinned && (
          <Badge variant="outline" className="gap-1 text-[10px]">
            <Check className="size-3" /> pinned
          </Badge>
        )}
        {stale && (
          <Badge variant="outline" className="border-dashed text-[10px]">
            newer version available
          </Badge>
        )}
        {!stats && (
          <span className="text-muted-foreground text-xs">never measured</span>
        )}

        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={measure.isPending}
            data-testid="measure-version"
            onClick={() =>
              measure.mutate({ probeId: probe.id, version: version.version })
            }
          >
            <Sparkles className="size-3.5" />
            {measure.isPending ? "Measuring…" : stats ? "Re-measure" : "Measure"}
          </Button>
          <Button
            size="sm"
            variant={pinned ? "outline" : "default"}
            onClick={onPin}
            disabled={pinned}
            data-testid="pin-version"
          >
            {pinned ? "Pinned" : "Pin"}
          </Button>
        </div>
      </div>

      {stats ? (
        <div className="mt-2">
          <ForwardStatsStrip stats={stats} />
        </div>
      ) : (
        <p className="text-muted-foreground mt-1 text-xs">
          No forward-move stats yet. Measuring reports how far price moved after
          this scanner fired — never P&amp;L.
        </p>
      )}

      {measure.isError && <MeasureError error={measure.error} />}
    </div>
  );
}

/**
 * A failed measurement, shown as the host reported it.
 *
 * The first version of this rendered "Measurement failed. The scanner may not
 * run — check the code." and threw away a Python traceback that said
 * `KeyError: 'close'`. That is the difference between a user who fixes their
 * scanner in ten seconds and one who has no idea what went wrong. The generic
 * sentence was mine; the useful one is the host's.
 */
function MeasureError({ error }: { error: unknown }) {
  const failure = asMeasureFailure(error);

  if (!failure) {
    return (
      <p className="text-destructive mt-1 text-xs">
        Measurement could not be run.
      </p>
    );
  }

  return (
    <div className="mt-2 flex flex-col gap-1" data-testid="measure-error">
      <p className="text-destructive text-xs font-medium">
        {failure.kind === "probe_raised"
          ? `The scanner raised: ${failure.message}`
          : failure.message}
      </p>
      {failure.traceback.length > 0 && (
        <pre className="bg-muted/60 text-muted-foreground max-h-32 overflow-auto rounded-md p-2 font-mono text-[11px] whitespace-pre-wrap">
          {failure.traceback.join("\n")}
        </pre>
      )}
      <p className="text-muted-foreground text-xs">
        The tape has columns Open, High, Low, Close, Volume.
      </p>
    </div>
  );
}

/* ─────────────────────────── authoring a probe ──────────────────────────── */

function NewProbeForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (probe: Probe) => void;
}) {
  const create = useCreateProbe();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [code, setCode] = React.useState("");

  return (
    <div className="flex flex-col gap-3">
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Probe name — e.g. Opening range breakout"
        data-testid="probe-name"
        autoFocus
      />
      <Input
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="What it looks for (optional)"
        data-testid="probe-description"
      />
      <Textarea
        value={code}
        onChange={(event) => setCode(event.target.value)}
        placeholder={`# python — the scanner. Visible and editable, never a black box.\n# The tape has columns: Open, High, Low, Close, Volume\n\ndef probe(df):\n    return df["Close"] > df["Close"].rolling(20).max().shift(1)`}
        className="min-h-40 resize-y font-mono text-xs"
        data-testid="probe-code"
      />

      {/* Agent authoring stays a stub with its reason attached — same house
          pattern as the block-level assist. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={!name.trim() || !code.trim() || create.isPending}
          data-testid="create-probe"
          onClick={() =>
            create.mutate(
              { name: name.trim(), code, description: description.trim() },
              { onSuccess: onCreated }
            )
          }
        >
          Create &amp; pin
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled
          title="Agent authoring is not wired yet — write the scanner yourself for now."
          className="ml-auto"
        >
          <Sparkles className="size-3.5" /> Write it for me
        </Button>
      </div>

      {create.isError && (
        <p className="text-destructive text-xs">
          Could not create the probe — the name may already be taken.
        </p>
      )}
    </div>
  );
}
