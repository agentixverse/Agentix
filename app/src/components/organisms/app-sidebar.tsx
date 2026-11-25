import {
  Archive,
  BookOpen,
  Check,
  ChevronDown,
  History,
  LayoutDashboard,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Settings,
  Shield,
  ShieldAlert,
  Telescope,
} from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import api, { getApiErrorMessage } from "@/api/client";
import { useDeployments } from "@/api/hooks/use-deployments";
import { useOpenIssues } from "@/api/hooks/use-issues";
import { useCreateSector, useSectors } from "@/api/hooks/use-sectors";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import { Input } from "@/components/atoms/input";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/atoms/sidebar";
import { NavMain, type NavItem } from "@/components/molecules/nav-main";
import { SectorCreateModal } from "@/components/organisms/sector-create-modal";
import { usePathname } from "@/hooks/navigation";
import {
  SPACE_ICONS,
  SPACE_TINT_LIST,
  getSectorIconComponent,
  getSectorIconKey,
  getSectorTint,
  useSectorSpaceStore,
} from "@/stores/sector-space-store";
import { useSectorStore } from "@/stores/sector-store";
import type { Sector } from "@/types/sector";
import { cn } from "@/utils";

import MissionList from "./missions-in-sidebar";
import PinnedIssues from "./pinned-issues";

const navData: { platform: NavItem[] } = {
  platform: [
    {
      title: "Dashboard",
      url: "/dashboard",
      icon: LayoutDashboard,
    },
    {
      title: "Observatory",
      icon: Telescope,
      items: [
        { title: "Orbs", url: "/observatory/orbs" },
        { title: "Strategies", url: "/observatory/strategies" },
        { title: "Threads", url: "/observatory/threads" },
        { title: "Agents", url: "/observatory/agents" },
        { title: "Policy", url: "/observatory/policy" },
        { title: "Kills", url: "/observatory/kills" },
      ],
    },
    {
      title: "History",
      url: "/history",
      icon: History,
    },
    {
      title: "Documentation",
      url: "/documentation",
      icon: BookOpen,
    },
  ],
};

function deploymentDisplayName(file: string | null, id: number): string {
  if (file) {
    try {
      const parsed = JSON.parse(file) as { name?: string };
      if (typeof parsed.name === "string" && parsed.name.trim()) return parsed.name.trim();
    } catch {
      // ignore
    }
  }
  return `Deployment #${id}`;
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const navigate = useNavigate();
  const pathname = usePathname();
  const queryClient = useQueryClient();

  const sectorsState = useSectors();
  const sectors = React.useMemo(
    () => (sectorsState.status === "ready" ? sectorsState.data : []),
    [sectorsState],
  );
  const { activeSectorId, setActiveSector } = useSectorStore();
  const createSector = useCreateSector();
  const [createOpen, setCreateOpen] = React.useState(false);

  // Space customization & dialogs
  const { prefs, setSectorIcon, setSectorTint } = useSectorSpaceStore();
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [renameValue, setRenameValue] = React.useState("");
  const [renaming, setRenaming] = React.useState(false);
  const [customizeOpen, setCustomizeOpen] = React.useState(false);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [archiving, setArchiving] = React.useState(false);

  // Auto-select first sector when settled and none selected
  React.useEffect(() => {
    if (sectorsState.status !== "ready" || sectorsState.isFetching) return;
    if (sectors.length === 0) return;
    if (activeSectorId === null || !sectors.some((s) => s.id === activeSectorId)) {
      setActiveSector(sectors[0]!.id);
    }
  }, [sectorsState.status, sectorsState.isFetching, sectors, activeSectorId, setActiveSector]);

  const activeSector = React.useMemo(
    () => sectors.find((s: Sector) => s.id === activeSectorId) ?? sectors[0],
    [sectors, activeSectorId],
  );

  const activeMode = activeSector?.mode === "live" ? "live" : "paper";
  const activeIconKey = getSectorIconKey(prefs, activeSector?.id, activeMode);
  const ActiveIcon = getSectorIconComponent(activeIconKey);
  const activeTint = getSectorTint(prefs, activeSector?.id, activeMode);

  // Pinned live deployments (max 3)
  const deploymentsState = useDeployments(activeSector?.id);
  const pinnedDeployments = React.useMemo(() => {
    if (deploymentsState.status !== "ready") return [];
    return deploymentsState.data
      .filter((d) => d.state === "deployed" || d.state === "awaiting_approval")
      .slice(0, 3);
  }, [deploymentsState]);

  // Cross-sector open issues for bottom Space Switcher dot badges
  const openIssuesState = useOpenIssues();
  const openIssueSectors = React.useMemo(() => {
    const map = new Map<number, number>();
    if (openIssuesState.status === "ready") {
      for (const issue of openIssuesState.data) {
        map.set(issue.sector_id, (map.get(issue.sector_id) ?? 0) + 1);
      }
    }
    return map;
  }, [openIssuesState]);

  const handleCreated = (sector: Sector) => {
    setActiveSector(sector.id);
    setCreateOpen(false);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSector || !renameValue.trim()) return;
    setRenaming(true);
    try {
      await api.patch(`/sectors/${activeSector.id}`, { name: renameValue.trim() });
      await queryClient.invalidateQueries({ queryKey: ["sectors"] });
      toast.success(`Renamed sector to ${renameValue.trim()}`);
      setRenameOpen(false);
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not rename sector."));
    } finally {
      setRenaming(false);
    }
  };

  const handleArchiveConfirm = async () => {
    if (!activeSector) return;
    setArchiving(true);
    try {
      await api.post(`/sectors/${activeSector.id}/archive`, {});
      await queryClient.invalidateQueries({ queryKey: ["sectors"] });
      toast.success(`${activeSector.name} archived`);
      setArchiveOpen(false);
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not archive sector."));
    } finally {
      setArchiving(false);
    }
  };

  const isSettingsActive = pathname === "/settings" || pathname.startsWith("/settings/");

  return (
    <Sidebar collapsible="icon" {...props}>
      {/* A. Theme-Adaptive Brand Header */}
      <SidebarHeader className="border-b border-sidebar-border/60 px-3 py-2.5">
        <Link
          to="/dashboard"
          className="flex items-center justify-center gap-2 rounded-lg py-0.5 transition-opacity duration-150 hover:opacity-85 group-data-[collapsible=icon]:justify-center"
          data-testid="sidebar-brand-header"
        >
          <span
            aria-hidden="true"
            className="size-5 shrink-0 bg-foreground"
            style={{
              maskImage: "url('/agentix-mark.png')",
              WebkitMaskImage: "url('/agentix-mark.png')",
              maskSize: "contain",
              WebkitMaskSize: "contain",
              maskRepeat: "no-repeat",
              WebkitMaskRepeat: "no-repeat",
              maskPosition: "center",
              WebkitMaskPosition: "center",
            }}
          />
          <span className="font-semibold tracking-tight text-sm text-foreground group-data-[collapsible=icon]:hidden">
            Agentix
          </span>
        </Link>
      </SidebarHeader>

      <SidebarContent className="gap-0">
        {/* B. Global Platform Navigation (no redundant "Platform" label) */}
        <NavMain items={navData.platform} />

        {/* C. Sector Space Band + Tinted Lower Sector Workspace */}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col border-t border-sidebar-border/70 transition-colors duration-200",
            activeTint.ambientBg,
          )}
        >
          {/* Space Header: ⌄ <Icon> <SectorName> [PAPER|LIVE] ••• */}
          <div
            className={cn(
              "flex items-center gap-1.5 border-b border-sidebar-border/60 px-2.5 py-2 transition-colors duration-200 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-1",
              activeTint.headerBg,
            )}
            data-testid="sector-space-header"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-1 py-0.5 text-left transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-sidebar-accent/60 active:scale-[0.98] group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:justify-center"
                  title={activeSector?.name ?? "Select Sector"}
                >
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />
                  <ActiveIcon className={cn("size-4 shrink-0", activeTint.pillText)} strokeWidth={1.75} />
                  <span className="truncate text-sm font-medium text-foreground group-data-[collapsible=icon]:hidden">
                    {activeSector?.name ?? (sectorsState.status === "loading" ? "Loading…" : "No Sector")}
                  </span>
                  {activeSector && (
                    <span
                      className={cn(
                        "ml-1 shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider uppercase group-data-[collapsible=icon]:hidden",
                        activeMode === "live"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-slate-500/15 text-slate-600 dark:text-slate-300",
                      )}
                    >
                      {activeMode}
                    </span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                {sectors.map((s) => {
                  const sMode = s.mode === "live" ? "live" : "paper";
                  const sIconKey = getSectorIconKey(prefs, s.id, sMode);
                  const SIcon = getSectorIconComponent(sIconKey);
                  const sTint = getSectorTint(prefs, s.id, sMode);
                  const isCurrent = s.id === activeSector?.id;
                  const issueCount = openIssueSectors.get(s.id) ?? 0;
                  return (
                    <DropdownMenuItem
                      key={s.id}
                      onClick={() => setActiveSector(s.id)}
                      className="flex items-center gap-2"
                    >
                      <SIcon className={cn("size-4 shrink-0", sTint.pillText)} strokeWidth={1.75} />
                      <span className="flex-1 truncate font-medium">{s.name}</span>
                      {issueCount > 0 && (
                        <span className="size-1.5 rounded-full bg-amber-500" title={`${issueCount} open issue(s)`} />
                      )}
                      {isCurrent && <Check className="size-3.5 text-primary" />}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setCreateOpen(true)} className="gap-2">
                  <Plus className="size-4" />
                  <span>New Sector…</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* ••• Space Menu */}
            {activeSector && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Space options"
                    data-testid="sector-space-menu-trigger"
                    className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-sidebar-accent hover:text-foreground active:scale-[0.96] group-data-[collapsible=icon]:hidden"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem
                    onClick={() => {
                      setRenameValue(activeSector.name);
                      setRenameOpen(true);
                    }}
                    className="gap-2"
                  >
                    <Pencil className="size-3.5" />
                    <span>Rename Sector…</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setCustomizeOpen(true)} className="gap-2">
                    <Palette className="size-3.5" />
                    <span>Change Icon &amp; Theme Color…</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => void navigate({ to: "/observatory/policy" })}
                    className="gap-2"
                  >
                    <Shield className="size-3.5" />
                    <span>Sector Policy</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => void navigate({ to: "/observatory/kills" })}
                    className="gap-2"
                  >
                    <ShieldAlert className="size-3.5" />
                    <span>Kill Switch</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setCreateOpen(true)} className="gap-2">
                    <Plus className="size-3.5" />
                    <span>New Sector…</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => setArchiveOpen(true)}
                    className="gap-2 text-destructive focus:text-destructive"
                  >
                    <Archive className="size-3.5" />
                    <span>Archive Sector</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          {/* D. Pinned Sector Slots (Open Issues + up to 3 Live Deployments; collapses cleanly when empty) */}
          <PinnedIssues />
          {pinnedDeployments.length > 0 && (
            <div
              className="flex flex-col gap-1 border-b border-sidebar-border/60 px-2.5 py-2 group-data-[collapsible=icon]:hidden"
              data-testid="pinned-deployments"
            >
              {pinnedDeployments.map((d) => (
                <Link
                  key={d.id}
                  to="/observatory/strategies/$id"
                  params={{ id: String(d.id) }}
                  search={{ mode: "live" }}
                  className="flex items-center gap-2 rounded-lg border border-sidebar-border/70 bg-background/60 px-2.5 py-1.5 text-xs font-medium text-foreground/90 transition-[background-color,border-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:border-primary/40 hover:bg-background active:scale-[0.98]"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
                  <span className="min-w-0 flex-1 truncate">{deploymentDisplayName(d.file, d.id)}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{d.interval}</span>
                </Link>
              ))}
            </div>
          )}

          {/* E & F. Active Missions + Collapsible Settled Drawer */}
          <MissionList />
        </div>
      </SidebarContent>

      {/* G. Bottom Space Switcher Rail: ⚙   • ● •   + */}
      <SidebarFooter className="border-t border-sidebar-border/70 p-2">
        <div
          className="flex items-center justify-between gap-1 group-data-[collapsible=icon]:flex-col"
          data-testid="space-switcher-rail"
        >
          {/* Left: Settings Gear */}
          <Link
            to="/settings"
            title="Settings"
            aria-label="Settings"
            data-testid="rail-settings-btn"
            className={cn(
              "grid size-8 shrink-0 place-items-center rounded-lg transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.96]",
              isSettingsActive
                ? "bg-sidebar-accent text-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground",
            )}
          >
            <Settings className="size-4" strokeWidth={1.75} />
          </Link>

          {/* Center: Space Dots / Active Icon Pill */}
          <div
            className="flex min-w-0 items-center justify-center gap-1 overflow-x-auto px-1 group-data-[collapsible=icon]:flex-col"
            role="tablist"
            aria-label="Sector Spaces"
          >
            {sectors.map((s) => {
              const sMode = s.mode === "live" ? "live" : "paper";
              const sIconKey = getSectorIconKey(prefs, s.id, sMode);
              const SIcon = getSectorIconComponent(sIconKey);
              const sTint = getSectorTint(prefs, s.id, sMode);
              const isCurrent = s.id === activeSector?.id;
              const hasIssues = (openIssueSectors.get(s.id) ?? 0) > 0;

              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={isCurrent}
                  aria-label={`${s.name} (${sMode.toUpperCase()})`}
                  title={`${s.name} (${sMode.toUpperCase()})`}
                  data-testid={`space-dot-${s.id}`}
                  onClick={() => setActiveSector(s.id)}
                  className={cn(
                    "relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.96]",
                    isCurrent
                      ? cn(sTint.pillBg, sTint.pillText, "ring-1", sTint.ring)
                      : "text-muted-foreground/60 hover:bg-sidebar-accent/70 hover:text-foreground",
                  )}
                >
                  {isCurrent ? (
                    <SIcon className="size-4" strokeWidth={1.85} />
                  ) : (
                    <span className="size-2 rounded-full bg-current transition-transform duration-150" />
                  )}
                  {hasIssues && !isCurrent && (
                    <span
                      className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500 ring-1 ring-sidebar"
                      aria-label="Has open issue"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Right: New Sector (+) */}
          <button
            type="button"
            title="New Sector"
            aria-label="New Sector"
            data-testid="rail-new-sector-btn"
            onClick={() => setCreateOpen(true)}
            className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-sidebar-accent/70 hover:text-foreground active:scale-[0.96]"
          >
            <Plus className="size-4" strokeWidth={1.75} />
          </button>
        </div>
      </SidebarFooter>

      <SidebarRail />

      {/* Modals */}
      <SectorCreateModal
        open={createOpen}
        onOpenChange={setCreateOpen}
        isCreating={createSector.isPending}
        onSubmit={(input) => createSector.mutate(input, { onSuccess: handleCreated })}
      />

      {/* Rename Sector Dialog */}
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="sm:max-w-sm">
          <form onSubmit={handleRenameSubmit}>
            <DialogHeader>
              <DialogTitle>Rename Sector</DialogTitle>
              <DialogDescription>Give this sector space a new name.</DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <Input
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                placeholder="Sector name"
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!renameValue.trim() || renaming}>
                {renaming ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Customize Icon & Theme Color Dialog */}
      <Dialog open={customizeOpen} onOpenChange={setCustomizeOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Customize Space</DialogTitle>
            <DialogDescription>
              Pick an icon and subtle theme tint for {activeSector?.name ?? "this sector"}.
            </DialogDescription>
          </DialogHeader>
          {activeSector && (
            <div className="space-y-4 py-2">
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">Icon</div>
                <div className="grid grid-cols-4 gap-2">
                  {SPACE_ICONS.map(({ key, label, Icon }) => {
                    const selected = activeIconKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSectorIcon(activeSector.id, key)}
                        className={cn(
                          "flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2.5 text-xs transition-[background-color,border-color,transform] duration-150 active:scale-[0.96]",
                          selected
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border/70 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                        )}
                      >
                        <Icon className="size-4" strokeWidth={1.75} />
                        <span className="text-[10.5px]">{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">Theme tint</div>
                <div className="flex items-center gap-2">
                  {SPACE_TINT_LIST.map((preset) => {
                    const selected = activeTint.key === preset.key;
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        title={preset.label}
                        aria-label={preset.label}
                        onClick={() => setSectorTint(activeSector.id, preset.key)}
                        className={cn(
                          "grid size-8 cursor-pointer place-items-center rounded-full border transition-transform duration-150 active:scale-[0.94]",
                          selected ? "border-foreground ring-2 ring-foreground/20" : "border-transparent hover:scale-105",
                        )}
                      >
                        <span className={cn("size-5 rounded-full", preset.swatch)} />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setCustomizeOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive Sector Confirmation Dialog */}
      <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Archive {activeSector?.name}?</DialogTitle>
            <DialogDescription>
              Archiving hides this sector from your active spaces. Sectors with open orbs cannot be archived.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setArchiveOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={archiving} onClick={handleArchiveConfirm}>
              {archiving ? "Archiving…" : "Archive"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Sidebar>
  );
}
