import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Layers, Loader2, Orbit, Plus, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { getApiErrorMessage } from "@/api/client";
import { useCreateOrb, useOrbs } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import { createTemplateRequest, useTemplates } from "@/api/hooks/use-templates";
import { useSectorThreads, useThreadRegistry } from "@/api/hooks/use-thread-registry";
import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { Skeleton } from "@/components/atoms/skeleton";
import { PageHeader, PAGE_CONTAINER } from "@/components/molecules/page-header";
import { OrbCreateModal } from "@/components/organisms/orb-create-modal";
import {
  createBlankStrategy,
  createStarterStrategy,
  defaultPairForNetwork,
} from "@/components/strategy-builder/types";
import { useSectorStore } from "@/stores/sector-store";
import type { CreateOrbDto, Orb } from "@/types/orb";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/strategies/new")({
  component: NewStrategyPage,
});

const THREAD_ONLY_VALUE = "__thread_only__";

function toSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function NewStrategyPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const activeSectorId = useSectorStore((s) => s.activeSectorId);

  const sectorsState = useSectors();
  const sector = useMemo(() => {
    if (sectorsState.status !== "ready") return undefined;
    return sectorsState.data.find((s) => s.id === activeSectorId) ?? sectorsState.data[0];
  }, [sectorsState, activeSectorId]);

  const sectorId = sector?.id;
  const orbsState = useOrbs(sectorId);
  const templatesState = useTemplates(sectorId);
  const sectorThreadsQuery = useSectorThreads(sectorId);
  const registryQuery = useThreadRegistry();
  const createOrb = useCreateOrb();

  const activeOrbs = useMemo<Orb[]>(() => {
    if (orbsState.status !== "ready") return [];
    return orbsState.data.filter((o) => o.state !== "archived");
  }, [orbsState]);

  const defaultDataThread = useMemo(() => {
    const installedNames = new Set(
      (sectorThreadsQuery.data ?? []).filter((t) => t.installed).map((t) => t.name),
    );
    const dataThread = (registryQuery.data ?? []).find(
      (t) => t.kind !== "network" && t.state === "installed" && (installedNames.size === 0 || installedNames.has(t.name)),
    );
    return dataThread?.name ?? "indicators";
  }, [sectorThreadsQuery.data, registryQuery.data]);

  const [name, setName] = useState("");
  const [selectedOrbValue, setSelectedOrbValue] = useState<string>("");
  const [threadOnlyOptIn, setThreadOnlyOptIn] = useState(false);
  const [baseAsset, setBaseAsset] = useState("");
  const [quoteAsset, setQuoteAsset] = useState("");
  const [startingPoint, setStartingPoint] = useState<"blank" | "starter">("blank");
  const [orbModalOpen, setOrbModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Auto-select first active orb when orbs load and user hasn't picked one yet
  useEffect(() => {
    if (threadOnlyOptIn) return;
    if (selectedOrbValue && selectedOrbValue !== THREAD_ONLY_VALUE) {
      if (activeOrbs.some((o) => String(o.id) === selectedOrbValue)) return;
    }
    if (activeOrbs.length > 0 && selectedOrbValue !== THREAD_ONLY_VALUE) {
      setSelectedOrbValue(String(activeOrbs[0]!.id));
    }
  }, [activeOrbs, selectedOrbValue, threadOnlyOptIn]);

  const selectedOrb = useMemo(() => {
    if (threadOnlyOptIn || selectedOrbValue === THREAD_ONLY_VALUE) return null;
    return activeOrbs.find((o) => String(o.id) === selectedOrbValue) ?? null;
  }, [activeOrbs, selectedOrbValue, threadOnlyOptIn]);

  // Sync default pair whenever selected orb changes
  useEffect(() => {
    if (!selectedOrb) {
      setBaseAsset("");
      setQuoteAsset("");
      if (startingPoint === "starter") setStartingPoint("blank");
      return;
    }
    const [b, q] = defaultPairForNetwork(selectedOrb.network);
    setBaseAsset(b);
    setQuoteAsset(q);
  }, [selectedOrb?.id, selectedOrb?.network]);

  const slug = useMemo(() => toSlug(name), [name]);
  const existingNames = useMemo(() => {
    if (templatesState.status !== "ready") return new Set<string>();
    return new Set(templatesState.data.map((t) => t.name.toLowerCase()));
  }, [templatesState]);
  const isDuplicateName = Boolean(slug && existingNames.has(slug));

  const isLoading =
    sectorsState.status === "loading" ||
    (sectorId !== undefined && orbsState.status === "loading") ||
    sectorThreadsQuery.isLoading ||
    registryQuery.isLoading;

  const handleCreateOrb = async (dto: CreateOrbDto) => {
    const created = await createOrb.mutateAsync(dto);
    setThreadOnlyOptIn(false);
    setSelectedOrbValue(String(created.orb.id));
    if (!created.orb.address) setOrbModalOpen(false);
    return created;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const pair: [string, string] | undefined =
        selectedOrb && baseAsset.trim() && quoteAsset.trim()
          ? [baseAsset.trim(), quoteAsset.trim()]
          : undefined;

      const doc =
        startingPoint === "starter" && selectedOrb
          ? createStarterStrategy(name, selectedOrb, registryQuery.data ?? [], pair)
          : createBlankStrategy({
              name,
              orb: selectedOrb,
              thread: selectedOrb ? undefined : defaultDataThread,
              pair,
            });

      const saved = await createTemplateRequest({ name: slug, file: doc });
      await queryClient.invalidateQueries({ queryKey: ["templates"] });
      void navigate({ to: "/observatory/strategies/$id", params: { id: String(saved.id) } });
    } catch (err) {
      setSubmitError(getApiErrorMessage(err, "Could not create strategy."));
      setSubmitting(false);
    }
  };

  return (
    <div className={PAGE_CONTAINER}>
      <div className="mb-4">
        <Link
          to="/observatory/strategies"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          Back to Strategies
        </Link>
      </div>

      <PageHeader
        title="New Strategy"
        subtitle="Name your strategy, choose an orb and asset pair, and open it in Studio."
      />

      {isLoading ? (
        <div className="max-w-xl space-y-5 rounded-xl border border-border/60 bg-card/40 p-6" aria-label="Loading strategy setup">
          <div className="space-y-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-9 w-full rounded-lg" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
          <Skeleton className="h-9 w-36 rounded-lg" />
        </div>
      ) : activeOrbs.length === 0 && !threadOnlyOptIn ? (
        <div
          className="max-w-xl rounded-xl border border-border/60 bg-card/40 p-6 space-y-4"
          data-testid="new-strategy-no-orbs"
        >
          <div className="flex items-start gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
              <Orbit className="size-4" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-foreground">No active orbs in this sector</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Strategies trade through an orb connected to a network in this sector. Create an orb first, or start a
                thread-only draft without an orb.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button type="button" onClick={() => setOrbModalOpen(true)} data-testid="new-strategy-create-orb">
              <Plus className="mr-1.5 size-3.5" />
              New Orb
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => {
                setThreadOnlyOptIn(true);
                setSelectedOrbValue(THREAD_ONLY_VALUE);
              }}
              data-testid="new-strategy-thread-only"
            >
              Start without an orb (thread-only)
            </Button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="max-w-xl space-y-6 rounded-xl border border-border/60 bg-card/40 p-6"
          data-testid="new-strategy-form"
        >
          {/* Name */}
          <div className="space-y-2">
            <Label htmlFor="strategy-name">Name</Label>
            <Input
              id="strategy-name"
              placeholder="sol-momentum"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSubmitError(null);
              }}
              autoFocus
            />
            {name.trim() ? (
              <p className="text-xs text-muted-foreground">
                Slug: <span className="font-mono text-foreground">{slug || "—"}</span>
                {isDuplicateName ? (
                  <span className="ml-2 text-amber-600 dark:text-amber-400">
                    A strategy named &ldquo;{slug}&rdquo; already exists in this sector.
                  </span>
                ) : null}
              </p>
            ) : null}
          </div>

          {/* Orb picker */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="strategy-orb">Orb</Label>
              <button
                type="button"
                onClick={() => setOrbModalOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <Plus className="size-3" />
                New Orb
              </button>
            </div>
            <Select
              value={threadOnlyOptIn || selectedOrbValue === THREAD_ONLY_VALUE ? THREAD_ONLY_VALUE : selectedOrbValue}
              onValueChange={(val) => {
                if (val === THREAD_ONLY_VALUE) {
                  setThreadOnlyOptIn(true);
                  setSelectedOrbValue(THREAD_ONLY_VALUE);
                } else {
                  setThreadOnlyOptIn(false);
                  setSelectedOrbValue(val);
                }
              }}
            >
              <SelectTrigger id="strategy-orb">
                <SelectValue placeholder="Select an orb" />
              </SelectTrigger>
              <SelectContent>
                {activeOrbs.map((orb) => (
                  <SelectItem key={orb.id} value={String(orb.id)}>
                    <span className="font-medium">{orb.name}</span>
                    <span className="ml-2 font-mono text-xs text-muted-foreground">{orb.network}</span>
                  </SelectItem>
                ))}
                <SelectItem value={THREAD_ONLY_VALUE}>
                  <span className="text-muted-foreground">None (thread-only · {defaultDataThread})</span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Pair (when orb selected) */}
          {selectedOrb ? (
            <div className="space-y-2">
              <Label>Pair</Label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">Base asset</span>
                  <Input
                    value={baseAsset}
                    onChange={(e) => setBaseAsset(e.target.value)}
                    placeholder="Base asset"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <span className="text-[11px] text-muted-foreground">Quote asset</span>
                  <Input
                    value={quoteAsset}
                    onChange={(e) => setQuoteAsset(e.target.value)}
                    placeholder="Quote asset"
                    className="font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          ) : null}

          {/* Starting point */}
          <div className="space-y-2">
            <Label>Starting point</Label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setStartingPoint("blank")}
                className={cn(
                  "flex cursor-pointer flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition-colors",
                  startingPoint === "blank"
                    ? "border-primary bg-primary/5"
                    : "border-border/60 hover:border-border hover:bg-muted/30",
                )}
              >
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Layers className="size-3.5 text-muted-foreground" />
                  Blank
                </span>
                <span className="text-[11px] leading-relaxed text-muted-foreground">
                  Minimal 1-step strategy ready to build in Studio.
                </span>
              </button>

              <button
                type="button"
                disabled={!selectedOrb}
                onClick={() => {
                  if (selectedOrb) setStartingPoint("starter");
                }}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition-colors",
                  !selectedOrb
                    ? "cursor-not-allowed border-border/40 opacity-50"
                    : startingPoint === "starter"
                      ? "cursor-pointer border-primary bg-primary/5"
                      : "cursor-pointer border-border/60 hover:border-border hover:bg-muted/30",
                )}
              >
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Sparkles className="size-3.5 text-muted-foreground" />
                  Spot Pullback
                </span>
                <span className="text-[11px] leading-relaxed text-muted-foreground">
                  {selectedOrb
                    ? "Starter template adapted to your chosen orb & pair."
                    : "Select an orb to use the spot pullback starter."}
                </span>
              </button>
            </div>
          </div>

          {submitError ? (
            <p className="text-xs text-destructive" role="alert">
              {submitError}
            </p>
          ) : null}

          <div className="flex items-center gap-3 pt-1">
            <Button type="submit" disabled={!slug || submitting} data-testid="new-strategy-submit">
              {submitting ? (
                <>
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  Creating…
                </>
              ) : (
                "Create strategy"
              )}
            </Button>
          </div>
        </form>
      )}

      {sectorId !== undefined ? (
        <OrbCreateModal
          open={orbModalOpen}
          onOpenChange={setOrbModalOpen}
          onSubmit={handleCreateOrb}
          sectorId={sectorId}
          sectorMode={sector?.mode}
          isCreating={createOrb.isPending}
        />
      ) : null}
    </div>
  );
}
