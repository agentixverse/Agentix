import {
  Archive,
  BookOpen,
  ChevronRight,
  CircleMinus,
  History,
  LayoutDashboard,
  Map as MapIcon,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Settings,
  Shield,
  ShieldAlert,
  Telescope,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { toast } from "sonner";

import api, { getApiErrorMessage } from "@/api/client";
import { useOpenIssues } from "@/api/hooks/use-issues";
import { useCreateSector, useSectors } from "@/api/hooks/use-sectors";
import { Button } from "@/components/atoms/button";
import { Skeleton } from "@/components/atoms/skeleton";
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
  useSidebar,
} from "@/components/atoms/sidebar";
import { NavMain, type NavItem } from "@/components/molecules/nav-main";
import { SpaceCarousel } from "@/components/molecules/space-carousel";
import { usePathname } from "@/hooks/navigation";
import { sign } from "@/journal/sign";
import {
  SPACE_ICONS,
  SPACE_TINT_LIST,
  getSectorIconComponent,
  getSectorIconKey,
  getSectorTint,
  useSectorSpaceStore,
} from "@/stores/sector-space-store";
import { useSectorStore } from "@/stores/sector-store";
import { getDataThreadCredentialFields, isDataThreadWithCredentials, useInstanceSecrets, useSectorThreads, type SectorThreadRow } from "@/api/hooks/use-thread-registry";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { displayName } from "@/threads/catalog";
import type { Sector } from "@/types/sector";
import { cn } from "@/utils";
import type { RgbTuple } from "@/utils/space-scroll";

import MissionList, { missionsQuery } from "./missions-in-sidebar";
import PinnedIssues from "./pinned-issues";

const EXTERNAL_DOCS_URL = "https://github.com/agentixverse/Agentix/tree/main/docs";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_EXPO_CSS = "cubic-bezier(0.16, 1, 0.3, 1)";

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
        { title: "Treasury", url: "/observatory/treasury" },
        { title: "Agents", url: "/observatory/agents" },
        { title: "Guardrails", url: "/observatory/guardrails" },
      ],
    },
    {
      title: "History",
      url: "/history",
      icon: History,
    },
    {
      title: "Documentation",
      url: EXTERNAL_DOCS_URL,
      icon: BookOpen,
    },
  ],
};

/**
 * One sector's pane: its pinned issues, then its missions. Memoised on the sector, so the sidebar re-rendering (a
 * swipe crossing halfway, a sector settling) never re-renders every pane's lists.
 */
const SectorPane = React.memo(function SectorPane({
  sectorId,
}: {
  sectorId: number;
}) {
  return (
    <>
      <SectorDataThreads sectorId={sectorId} />
      <MissionList sectorId={sectorId} issues={<PinnedIssues sectorId={sectorId} />} />
    </>
  );
});

/** The sector's installed data threads: each opens its own page, its bundled UI (observatory/instances/$instanceId). */
function SectorDataThreads({ sectorId }: { sectorId: number }) {
  const rows = (useSectorThreads(sectorId).data ?? []).filter((r) => r.installed && r.release.kind === "data" && r.instance_id !== null);
  const [open, setOpen] = React.useState(true);
  if (rows.length === 0) return null;
  return (
    <section className="border-b border-sidebar-border/60 px-2 py-2 group-data-[collapsible=icon]:hidden" data-testid="sector-data-threads">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-7 w-full items-center justify-between px-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase hover:text-foreground"
      >
        <span>Threads</span>
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <ul className="flex flex-col gap-0.5">
          {rows.map((row) => (
            <SectorDataThreadRow key={row.name} row={row} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function SectorDataThreadRow({ row }: { row: SectorThreadRow }) {
  const pathname = usePathname();
  const needsCreds = isDataThreadWithCredentials(row.release);
  const secrets = useInstanceSecrets(row.instance_id, needsCreds);
  const stored = secrets.data?.secrets ?? [];
  const fields = getDataThreadCredentialFields(row.release);
  const requiredFields = fields.filter((f) => !/\boptional\b/i.test(f.label));
  const missing =
    needsCreds &&
    secrets.isSuccess &&
    (requiredFields.length > 0 ? !requiredFields.every((f) => stored.includes(f.name)) : stored.length === 0);
  const name = displayName(row.release);
  const active = pathname === `/observatory/instances/${row.instance_id}`;
  return (
    <li>
      <Link
        to="/observatory/instances/$instanceId"
        params={{ instanceId: String(row.instance_id) }}
        data-testid="sector-data-thread"
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors",
          active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground/90 hover:bg-sidebar-accent/60",
        )}
      >
        <ThreadIcon name={row.name} label={name} icon={row.release.icon} size={18} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {missing ? <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="Credentials needed" aria-label="Credentials needed" /> : null}
      </Link>
    </li>
  );
}

/** One sector's pinned, then open missions, for the collapsed hover flyout (it shares MissionList's cache). */
const FlyoutMissions = React.memo(function FlyoutMissions({
  sectorId,
  onPick,
}: {
  sectorId: number;
  onPick: () => void;
}) {
  const { pinnedMissionIds, settledMissionIds } = useSectorSpaceStore();
  const missions = useQuery(missionsQuery(sectorId));
  const rows = React.useMemo(() => {
    const settled = new Set(settledMissionIds[sectorId] ?? []);
    const pinned = new Set(pinnedMissionIds[sectorId] ?? []);
    const visible = (missions.data ?? []).filter((r) => !settled.has(r.id));
    return [
      ...visible.filter((r) => pinned.has(r.id)),
      ...visible.filter((r) => !pinned.has(r.id)),
    ];
  }, [missions.data, sectorId, settledMissionIds, pinnedMissionIds]);

  if (rows.length === 0) {
    return (
      <p className="px-2.5 py-3 text-center text-xs text-muted-foreground">
        No active missions
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-0.5">
      {rows.map((m) => {
        const s = sign(m);
        const MIcon =
          s === "up"
            ? TrendingUp
            : s === "down"
              ? TrendingDown
              : s === "closed"
                ? CircleMinus
                : MapIcon;
        const iconColor =
          s === "up" || s === "working_up"
            ? "text-emerald-500"
            : s === "down" || s === "working_down"
              ? "text-red-500"
              : s === "closed"
                ? "text-muted-foreground/60"
                : "text-muted-foreground";
        const sym = m.pair ? m.pair.split("/")[0]?.trim() : null;
        return (
          <li key={m.id}>
            <Link
              to="/missions/$missionId"
              params={{ missionId: String(m.id) }}
              onClick={onPick}
              className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground/85 transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <MIcon className={cn("size-4 shrink-0", iconColor)} />
              <span className="tabular-nums">#{m.id}</span>
              {sym && (
                <span className="ml-auto rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {sym}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
});

/** A sector's mode, as the header and the flyout show it. */
function ModeBadge({
  mode,
  className,
}: {
  mode: "live" | "paper";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider uppercase",
        mode === "live"
          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
          : "bg-slate-500/15 text-slate-600 dark:text-slate-300",
        className,
      )}
    >
      {mode}
    </span>
  );
}

const SPACE_DOT_SPRING = {
  type: "spring" as const,
  stiffness: 520,
  damping: 32,
  mass: 0.7,
};

/** One sector's dot in a switcher: liquid spring morph between bare dot and tinted icon, with a gliding ambient tint bloom. */
function SpaceDot({
  sector,
  index,
  current,
  showIcon,
  hasIssues = false,
  compact = false,
  reducedMotion = false,
  glowLayoutId,
  onPick,
  onHover,
}: {
  sector: Sector;
  index: number;
  current: boolean;
  showIcon: boolean;
  hasIssues?: boolean;
  /** The flyout's smaller dots. */
  compact?: boolean;
  reducedMotion?: boolean;
  glowLayoutId: string;
  onPick: (index: number) => void;
  onHover: (sectorId: number | null) => void;
}) {
  const { prefs } = useSectorSpaceStore();
  const mode = sector.mode === "live" ? "live" : "paper";
  const Icon = getSectorIconComponent(getSectorIconKey(prefs, sector.id, mode));
  const tint = getSectorTint(prefs, sector.id, mode, index);
  const [r, g, b] = tint.rgb;
  const name = `${sector.name} (${mode.toUpperCase()})`;
  const transition = reducedMotion ? { duration: 0.08 } : SPACE_DOT_SPRING;

  return (
    <button
      type="button"
      role="tab"
      aria-selected={current}
      aria-label={name}
      title={name}
      data-testid={compact ? undefined : `space-dot-${sector.id}`}
      onClick={() => {
        onHover(null);
        onPick(index);
      }}
      onMouseEnter={() => onHover(sector.id)}
      onFocus={() => onHover(sector.id)}
      onBlur={() => onHover(null)}
      className={cn(
        "relative grid shrink-0 cursor-pointer place-items-center transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.92] focus-visible:outline-none",
        compact ? "size-6" : "size-7",
      )}
    >
      {/* Gliding soft ambient tint bloom — zero box/border, pure spatial continuity between dots */}
      {showIcon && (
        <motion.span
          layoutId={glowLayoutId}
          aria-hidden="true"
          transition={transition}
          style={{
            backgroundColor: `rgba(${r}, ${g}, ${b}, 0.32)`,
          }}
          className={cn(
            "pointer-events-none absolute rounded-full blur-[6px]",
            compact ? "size-4" : "size-5",
          )}
        />
      )}

      {/* Persistent icon layer — blooms cleanly out of the dot center */}
      <motion.span
        aria-hidden={!showIcon}
        initial={false}
        animate={
          showIcon
            ? { opacity: 1, scale: 1, filter: "blur(0px)" }
            : reducedMotion
              ? { opacity: 0, scale: 1, filter: "blur(0px)" }
              : { opacity: 0, scale: 0.4, filter: "blur(2.5px)" }
        }
        transition={transition}
        className={cn(
          "pointer-events-none absolute inset-0 grid place-items-center transition-colors duration-200",
          tint.pillText,
        )}
      >
        <Icon className={compact ? "size-3.5" : "size-4"} strokeWidth={1.85} />
      </motion.span>

      {/* Persistent dot layer — expands into the icon on reveal, contracts back cleanly */}
      <motion.span
        aria-hidden={showIcon}
        initial={false}
        animate={
          showIcon
            ? reducedMotion
              ? { opacity: 0, scale: 1 }
              : { opacity: 0, scale: 1.85 }
            : { opacity: 1, scale: 1 }
        }
        transition={transition}
        className={cn(
          "pointer-events-none size-1.5 rounded-full bg-current transition-colors duration-200",
          current ? "text-foreground/65" : "text-muted-foreground/50",
        )}
      />

      {hasIssues && !showIcon && (
        <span
          className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500 ring-1 ring-sidebar"
          aria-label="Has open issue"
        />
      )}
    </button>
  );
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const navigate = useNavigate();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const prefersReducedMotion = useReducedMotion();
  const { state: sidebarState } = useSidebar();
  const isCollapsed = sidebarState === "collapsed";

  const [hoveredSpaceId, setHoveredSpaceId] = React.useState<number | null>(null);
  const [flyoutHoveredSpaceId, setFlyoutHoveredSpaceId] = React.useState<number | null>(null);

  // Collapsed hover flyout state with 150ms safe close bridge
  const [flyoutOpen, setFlyoutOpen] = React.useState(false);
  const [flyoutTop, setFlyoutTop] = React.useState(180);
  const flyoutTimerRef = React.useRef<number | null>(null);
  const spaceHeaderRef = React.useRef<HTMLDivElement>(null);

  const openFlyout = React.useCallback(() => {
    if (!isCollapsed) return;
    if (flyoutTimerRef.current !== null) {
      window.clearTimeout(flyoutTimerRef.current);
      flyoutTimerRef.current = null;
    }
    const rect = spaceHeaderRef.current?.getBoundingClientRect();
    if (rect)
      setFlyoutTop(Math.max(56, Math.min(rect.top, window.innerHeight - 300)));
    setFlyoutOpen(true);
  }, [isCollapsed]);

  const closeFlyout = React.useCallback(() => setFlyoutOpen(false), []);

  const scheduleCloseFlyout = React.useCallback(() => {
    if (flyoutTimerRef.current !== null)
      window.clearTimeout(flyoutTimerRef.current);
    flyoutTimerRef.current = window.setTimeout(() => {
      setFlyoutOpen(false);
      flyoutTimerRef.current = null;
    }, 150);
  }, []);

  React.useEffect(() => {
    if (!isCollapsed) setFlyoutOpen(false);
  }, [isCollapsed]);

  const sectorsState = useSectors();
  const sectors = React.useMemo(
    () => (sectorsState.status === "ready" ? sectorsState.data : []),
    [sectorsState],
  );
  const { activeSectorId, setActiveSector, clearActiveSector } = useSectorStore();
  const createSector = useCreateSector();
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newSectorName, setNewSectorName] = React.useState("");
  const [newSectorType, setNewSectorType] = React.useState<"simulated" | "live">("simulated");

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
    if (sectors.length === 0) {
      // No sectors at all: a persisted id is stale (another account, a reset host), so drop it.
      if (activeSectorId !== null) clearActiveSector();
      return;
    }
    if (
      activeSectorId === null ||
      !sectors.some((s) => s.id === activeSectorId)
    ) {
      setActiveSector(sectors[0]!.id);
    }
  }, [
    sectorsState.status,
    sectorsState.isFetching,
    sectors,
    activeSectorId,
    setActiveSector,
    clearActiveSector,
  ]);

  const activeIndex = React.useMemo(() => {
    const idx = sectors.findIndex((s) => s.id === activeSectorId);
    return idx >= 0 ? idx : 0;
  }, [sectors, activeSectorId]);

  const activeSector = sectors[activeIndex];
  // The sector in view, for what is shown (the title, its icon and badge, the lit dot): it follows a swipe the
  // moment the pane crosses halfway, ahead of the settle, so they keep pace with the pane. Actions (rename,
  // archive, customise) stay on the settled `activeSector`.
  const [viewIndex, setViewIndex] = React.useState<number | null>(null);
  const shownIndex =
    viewIndex !== null && viewIndex < sectors.length ? viewIndex : activeIndex;
  const shownSector = sectors[shownIndex];

  // Each sector's tint, in order: the carousels blend them live while a swipe is between two.
  const tints = React.useMemo<RgbTuple[]>(
    () =>
      sectors.map(
        (s, i) =>
          getSectorTint(prefs, s.id, s.mode === "live" ? "live" : "paper", i)
            .rgb,
      ),
    [sectors, prefs],
  );
  /** Make the sector at `index` the active one: a swipe came to rest there, or a dot picked it. */
  const switchTo = React.useCallback(
    (index: number) => {
      const target = sectors[index];
      setViewIndex(null);
      if (target && target.id !== activeSectorId) {
        void navigate({ to: (useSectorSpaceStore.getState().lastRouteBySector[target.id] ?? "/dashboard") as never });
        setActiveSector(target.id);
      }
    },
    [sectors, setActiveSector, activeSectorId, navigate],
  );

  const shownMode = shownSector?.mode === "live" ? "live" : "paper";
  const ShownIcon = getSectorIconComponent(
    getSectorIconKey(prefs, shownSector?.id, shownMode),
  );
  const shownTint = getSectorTint(
    prefs,
    shownSector?.id,
    shownMode,
    shownIndex,
  );
  // The customise dialog edits the settled sector, so it reads that sector's own icon and tint.
  const activeMode = activeSector?.mode === "live" ? "live" : "paper";
  const activeIconKey = getSectorIconKey(prefs, activeSector?.id, activeMode);
  const activeTintKey = getSectorTint(
    prefs,
    activeSector?.id,
    activeMode,
    activeIndex,
  ).key;

  // The tint is `--space-rgb`, painted by the carousels from where the motion is (so a swipe blends it frame by
  // frame); the shown sector's own is the fallback before they paint.
  const [lr, lg, lb] = shownTint.rgb;
  const tint = (alpha: number) =>
    `rgba(var(--space-rgb, ${lr}, ${lg}, ${lb}), ${alpha})`;
  // A picked sector fades its tint in; a swipe turns this off so the blend follows the fingers (`SpaceCarousel`).
  const colorTransition = `var(--space-tint-transition, background 0.3s ${EASE_OUT_EXPO_CSS}, background-color 0.3s ${EASE_OUT_EXPO_CSS}, box-shadow 0.3s ${EASE_OUT_EXPO_CSS})`;
  const headerGradientStyle: React.CSSProperties = {
    background: `linear-gradient(90deg, ${tint(0.16)} 0%, ${tint(0.06)} 60%, transparent 100%)`,
    transition: colorTransition,
  };
  const ambientTintStyle: React.CSSProperties = {
    backgroundColor: tint(0.045),
    transition: colorTransition,
  };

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
    void navigate({ to: "/dashboard" });
    setActiveSector(sector.id);
    setNewSectorName("");
    setNewSectorType("simulated");
    setCreateOpen(false);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSector || !renameValue.trim()) return;
    setRenaming(true);
    try {
      await api.patch(`/sectors/${activeSector.id}`, {
        name: renameValue.trim(),
      });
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

  const isSettingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");

  return (
    <Sidebar collapsible="icon" {...props} className={cn("z-40", props.className)}>
      <div
        className="flex h-full w-full min-h-0 flex-1 flex-col"
      >
        {/* A. Theme-Adaptive Brand Header — exact h-11 (44px) to align hairline with main header */}
        <SidebarHeader className="flex h-11 shrink-0 flex-row items-center justify-center border-b border-sidebar-border/60 px-3 py-0">
          <Link
            to="/dashboard"
            className="flex items-center justify-center gap-2 rounded-lg transition-opacity duration-150 hover:opacity-85 group-data-[collapsible=icon]:justify-center"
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

        <SidebarContent className="gap-0 overflow-x-hidden">
          {/* B. Global Platform Navigation (no redundant "Platform" label) */}
          <NavMain items={navData.platform} />

          {/* C. Sector Space Band + Tinted Lower Sector Workspace */}
          <div
            style={ambientTintStyle}
            className="flex min-h-0 flex-1 flex-col border-t border-sidebar-border/70"
          >
            {/* Calm non-switching Space Header: <Icon> <SectorName> [PAPER|LIVE] ••• */}
            <div
              ref={spaceHeaderRef}
              onMouseEnter={openFlyout}
              onMouseLeave={scheduleCloseFlyout}
              style={headerGradientStyle}
              className="flex items-center gap-1.5 border-b border-sidebar-border/60 px-3 py-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-1"
              data-testid="sector-space-header"
            >
              <div
                className="flex min-w-0 flex-1 items-center gap-2 select-none group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:justify-center"
                title={
                  isCollapsed
                    ? undefined
                    : (shownSector?.name ?? "Active Sector")
                }
              >
                <ShownIcon
                  className={cn("size-4 shrink-0", shownTint.pillText)}
                  strokeWidth={1.75}
                />
                {shownSector ? (
                  <span className="truncate text-sm font-medium text-foreground group-data-[collapsible=icon]:hidden">
                    {shownSector.name}
                  </span>
                ) : sectorsState.status === "loading" ? (
                  <Skeleton className="h-4 w-24 group-data-[collapsible=icon]:hidden" />
                ) : (
                  <span className="truncate text-sm font-medium text-foreground group-data-[collapsible=icon]:hidden">
                    No Sector
                  </span>
                )}
                {shownSector && (
                  <ModeBadge
                    mode={shownMode}
                    className="ml-0.5 group-data-[collapsible=icon]:hidden"
                  />
                )}
              </div>

              {/* ••• Space Options Menu (the ONLY menu in the Space header) */}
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
                    <DropdownMenuItem
                      onClick={() => setCustomizeOpen(true)}
                      className="gap-2"
                    >
                      <Palette className="size-3.5" />
                      <span>Change icon &amp; theme</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() =>
                        void navigate({ to: "/observatory/guardrails", search: { tab: "policy" } })
                      }
                      className="gap-2"
                    >
                      <Shield className="size-3.5" />
                      <span>Sector Policy</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        void navigate({ to: "/observatory/guardrails", search: { tab: "kills" } })
                      }
                      className="gap-2"
                    >
                      <ShieldAlert className="size-3.5" />
                      <span>Kill Switch</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setCreateOpen(true)}
                      className="gap-2"
                    >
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

            {/* The sectors side by side, swiped one at a time. Mounted once the sectors have loaded, so it starts
                on the saved sector rather than the first. */}
            {createOpen && (
              <form
                className="space-y-2 border-b border-sidebar-border/60 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newSectorName.trim()) {
                    createSector.mutate(
                      { name: newSectorName.trim(), type: newSectorType },
                      { onSuccess: handleCreated },
                    );
                  }
                }}
              >
                <label htmlFor="inline-sector-name" className="text-xs font-medium">New sector</label>
                <Input
                  id="inline-sector-name"
                  autoFocus
                  value={newSectorName}
                  onChange={(e) => setNewSectorName(e.target.value)}
                  placeholder="Sector name"
                />
                <div
                  className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-0.5"
                  role="radiogroup"
                  aria-label="Sector mode"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={newSectorType === "simulated"}
                    onClick={() => setNewSectorType("simulated")}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors",
                      newSectorType === "simulated"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Paper
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={newSectorType === "live"}
                    onClick={() => setNewSectorType("live")}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors",
                      newSectorType === "live"
                        ? "bg-emerald-500/15 text-emerald-600 shadow-xs dark:text-emerald-400"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Live
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {newSectorType === "live"
                    ? "Real networks and wallet-backed orbs."
                    : "Paper trading with simulated balances."}
                </p>
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={!newSectorName.trim() || createSector.isPending}>
                    Create
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setCreateOpen(false);
                      setNewSectorType("simulated");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
            {sectors.length > 0 && (
              <SpaceCarousel
                items={sectors}
                activeIndex={activeIndex}
                tints={tints}
                onSettle={switchTo}
                onView={setViewIndex}
                reducedMotion={!!prefersReducedMotion}
                className="min-h-0 flex-1"
                paneClassName="slick-scrollbar flex min-h-0 flex-col overflow-x-hidden overflow-y-auto"
                renderPane={(s) => <SectorPane sectorId={s.id} />}
              />
            )}
          </div>
        </SidebarContent>

        {/* G. Bottom Space Switcher Rail: ⚙   • ● •   + (collapsed shows ONLY ⚙) */}
        <SidebarFooter className="border-t border-sidebar-border/70 p-2">
          <div
            className="flex items-center justify-between gap-1 group-data-[collapsible=icon]:justify-center"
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

            {/* Center: Space Dots / Active Icon (hover peeks hovered dot's icon & hides current) */}
            <div
              onMouseLeave={() => setHoveredSpaceId(null)}
              className="flex min-w-0 items-center justify-center gap-1 overflow-x-auto px-1 group-data-[collapsible=icon]:hidden"
              role="tablist"
              aria-label="Sector Spaces"
            >
              {sectors.map((s, idx) => {
                const isCurrent = s.id === shownSector?.id;
                const showIcon =
                  hoveredSpaceId !== null ? hoveredSpaceId === s.id : isCurrent;
                return (
                  <SpaceDot
                    key={s.id}
                    sector={s}
                    index={idx}
                    current={isCurrent}
                    showIcon={showIcon}
                    hasIssues={(openIssueSectors.get(s.id) ?? 0) > 0}
                    reducedMotion={!!prefersReducedMotion}
                    glowLayoutId="space-rail-glow-footer"
                    onPick={switchTo}
                    onHover={setHoveredSpaceId}
                  />
                );
              })}
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="Create" data-testid="rail-new-sector-btn" className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground group-data-[collapsible=icon]:hidden"><Plus className="size-4" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="w-56">
                <DropdownMenuItem onSelect={() => setCreateOpen(true)}>New Sector</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void navigate({ to: "/observatory/strategies/new" })}>New Study / Exploration</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void navigate({ to: "/observatory/strategies/new" })}>New Mission</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </SidebarFooter>
      </div>

      {/* Collapsed Sector Hover Flyout (side="right", origin-left, safe 150ms hover bridge) */}
      <AnimatePresence initial={false}>
        {isCollapsed && flyoutOpen && activeSector && (
          <motion.div
            key="collapsed-space-flyout"
            data-testid="collapsed-space-flyout"
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseEnter={openFlyout}
            onMouseLeave={scheduleCloseFlyout}
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.97, translateX: -4 }
            }
            animate={{ opacity: 1, scale: 1, translateX: 0 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.97, translateX: -4 }
            }
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            style={{ top: flyoutTop }}
            className="fixed left-[calc(var(--sidebar-width-icon)+8px)] z-50 w-60 origin-left overflow-hidden rounded-xl border border-border/80 bg-popover text-popover-foreground shadow-[0_4px_16px_-4px_rgba(0,0,0,0.28),0_1px_2px_rgba(0,0,0,0.08)]"
          >
            {/* Header with live RGB color lerp */}
            <div
              style={headerGradientStyle}
              className="flex items-center gap-2 border-b border-border/60 px-3 py-2.5"
            >
              <ShownIcon
                className={cn("size-4 shrink-0", shownTint.pillText)}
                strokeWidth={1.75}
              />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {shownSector?.name}
              </span>
              <ModeBadge mode={shownMode} />
            </div>

            {/* Body: each sector's pinned and open missions, side by side, swiped like the sidebar */}
            <div style={ambientTintStyle}>
              <SpaceCarousel
                items={sectors}
                activeIndex={activeIndex}
                tints={tints}
                onSettle={switchTo}
                onView={setViewIndex}
                reducedMotion={!!prefersReducedMotion}
                paneClassName="slick-scrollbar max-h-56 overflow-x-hidden overflow-y-auto p-1.5"
                renderPane={(s) => (
                  <FlyoutMissions sectorId={s.id} onPick={closeFlyout} />
                )}
              />
            </div>

            {/* Bottom Space dots inside flyout */}
            {sectors.length > 1 && (
              <div
                role="tablist"
                aria-label="Sector Spaces"
                onMouseLeave={() => setFlyoutHoveredSpaceId(null)}
                className="flex items-center justify-center gap-1 border-t border-border/60 bg-muted/25 px-2 py-1.5"
              >
                {sectors.map((s, idx) => {
                  const isCurrent = s.id === shownSector?.id;
                  const showIcon =
                    flyoutHoveredSpaceId !== null
                      ? flyoutHoveredSpaceId === s.id
                      : isCurrent;
                  return (
                    <SpaceDot
                      key={s.id}
                      sector={s}
                      index={idx}
                      current={isCurrent}
                      showIcon={showIcon}
                      compact
                      reducedMotion={!!prefersReducedMotion}
                      glowLayoutId="space-rail-glow-flyout"
                      onPick={switchTo}
                      onHover={setFlyoutHoveredSpaceId}
                    />
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <SidebarRail />

      {/* Modals */}
      {/* Rename Sector Dialog */}
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="sm:max-w-sm">
          <form onSubmit={handleRenameSubmit}>
            <DialogHeader>
              <DialogTitle>Rename Sector</DialogTitle>
              <DialogDescription>
                Give this sector space a new name.
              </DialogDescription>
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
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameOpen(false)}
              >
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
              Pick an icon and subtle theme tint for{" "}
              {activeSector?.name ?? "this sector"}.
            </DialogDescription>
          </DialogHeader>
          {activeSector && (
            <div className="space-y-4 py-2">
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">
                  Icon
                </div>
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
                <div className="text-xs font-medium text-muted-foreground">
                  Theme tint
                </div>
                <div className="flex items-center gap-2">
                  {SPACE_TINT_LIST.map((preset) => {
                    const selected = activeTintKey === preset.key;
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        title={preset.label}
                        aria-label={preset.label}
                        onClick={() =>
                          setSectorTint(activeSector.id, preset.key)
                        }
                        className={cn(
                          "grid size-8 cursor-pointer place-items-center rounded-full border transition-transform duration-150 active:scale-[0.94]",
                          selected
                            ? "border-foreground ring-2 ring-foreground/20"
                            : "border-transparent hover:scale-105",
                        )}
                      >
                        <span
                          className={cn("size-5 rounded-full", preset.swatch)}
                        />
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
              Archiving hides this sector from your active spaces. Sectors with
              open orbs cannot be archived.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setArchiveOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={archiving}
              onClick={handleArchiveConfirm}
            >
              {archiving ? "Archiving…" : "Archive"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Sidebar>
  );
}
