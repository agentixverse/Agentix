import {
  Archive,
  BookOpen,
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

import api, { client, getApiErrorMessage } from "@/api/client";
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
  useSidebar,
} from "@/components/atoms/sidebar";
import { NavMain, type NavItem } from "@/components/molecules/nav-main";
import { SectorCreateModal } from "@/components/organisms/sector-create-modal";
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
import type { Sector } from "@/types/sector";
import { cn } from "@/utils";
import {
  createSpaceSwipeState,
  evaluateTouchMove,
  evaluateTouchSwipe,
  feedWheelEvent,
  lerpRgb,
} from "@/utils/space-swipe";

import MissionList, { type MissionRow } from "./missions-in-sidebar";
import PinnedIssues from "./pinned-issues";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_EXPO_CSS = "cubic-bezier(0.16, 1, 0.3, 1)";

const SPACE_PANE_VARIANTS = {
  enter: (dir: number) => ({
    opacity: 0,
    x: dir === 0 ? 0 : dir * 40,
  }),
  center: {
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.3,
      delay: 0.15,
      ease: EASE_OUT_EXPO,
    },
  },
  exit: (dir: number) => ({
    opacity: 0,
    x: dir === 0 ? 0 : dir * -40,
    transition: {
      duration: 0.3,
      ease: EASE_OUT_EXPO,
    },
  }),
};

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

function isSwipeBlockedTarget(target: EventTarget | null): boolean {
  if (typeof document !== "undefined") {
    if (document.querySelector('[data-radix-popper-content-wrapper], [role="dialog"]')) {
      return true;
    }
  }
  if (target instanceof HTMLElement) {
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable) return true;
  }
  return false;
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const navigate = useNavigate();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const prefersReducedMotion = useReducedMotion();
  const { state: sidebarState } = useSidebar();
  const isCollapsed = sidebarState === "collapsed";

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
    if (rect) setFlyoutTop(Math.max(56, Math.min(rect.top, window.innerHeight - 300)));
    setFlyoutOpen(true);
  }, [isCollapsed]);

  const scheduleCloseFlyout = React.useCallback(() => {
    if (flyoutTimerRef.current !== null) window.clearTimeout(flyoutTimerRef.current);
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
  const { activeSectorId, setActiveSector } = useSectorStore();
  const createSector = useCreateSector();
  const [createOpen, setCreateOpen] = React.useState(false);

  // Space customization & dialogs
  const { prefs, pinnedMissionIds, settledMissionIds, setSectorIcon, setSectorTint } = useSectorSpaceStore();
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [renameValue, setRenameValue] = React.useState("");
  const [renaming, setRenaming] = React.useState(false);
  const [customizeOpen, setCustomizeOpen] = React.useState(false);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [archiving, setArchiving] = React.useState(false);

  // Swipe direction & live gesture-linked scrub progress (`[-1, 1]`)
  const [swipeDir, setSwipeDir] = React.useState<-1 | 0 | 1>(0);
  const [dragProgress, setDragProgress] = React.useState(0);
  const [isScrubbing, setIsScrubbing] = React.useState(false);
  const paneRef = React.useRef<HTMLDivElement>(null);
  const flyoutRef = React.useRef<HTMLDivElement>(null);
  const wheelStateRef = React.useRef(createSpaceSwipeState());
  const wheelIdleTimerRef = React.useRef<number | null>(null);
  const touchStartRef = React.useRef<{ x: number; y: number } | null>(null);

  // Auto-select first sector when settled and none selected
  React.useEffect(() => {
    if (sectorsState.status !== "ready" || sectorsState.isFetching) return;
    if (sectors.length === 0) return;
    if (activeSectorId === null || !sectors.some((s) => s.id === activeSectorId)) {
      setActiveSector(sectors[0]!.id);
    }
  }, [sectorsState.status, sectorsState.isFetching, sectors, activeSectorId, setActiveSector]);

  const activeIndex = React.useMemo(() => {
    const idx = sectors.findIndex((s) => s.id === activeSectorId);
    return idx >= 0 ? idx : 0;
  }, [sectors, activeSectorId]);

  const activeSector = sectors[activeIndex];

  const switchToIndex = React.useCallback(
    (nextIndex: number, dir: -1 | 0 | 1) => {
      const target = sectors[nextIndex];
      if (!target) return;
      setSwipeDir(dir);
      setActiveSector(target.id);
    },
    [sectors, setActiveSector],
  );

  // Non-passive capture-phase horizontal wheel & touch swipe listeners on the entire sidebar pane.
  // CRITICAL for macOS Chromium/Arc/Safari: if the VERY FIRST frame of a horizontal two-finger
  // swipe (even deltaX = 1) is not preventDefault()'d, the browser commits the entire gesture
  // to Back/Forward history navigation. So we trap ALL horizontal-dominant wheel/touchmove events
  // on the sidebar unconditionally, while leaving vertical scrolling untouched.
  // Capture-phase non-passive horizontal wheel & touch scrub listeners on both the sidebar pane AND collapsed flyout
  React.useEffect(() => {
    const targets = [paneRef.current, flyoutRef.current].filter((el): el is HTMLDivElement => el !== null);
    if (targets.length === 0) return;

    const resetScrub = () => {
      setIsScrubbing(false);
      setDragProgress(0);
    };

    const onWheel = (e: WheelEvent) => {
      if (isSwipeBlockedTarget(e.target)) return;
      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      if (absX > 0 && absX >= absY) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (sectors.length <= 1) return;
      const res = feedWheelEvent(
        wheelStateRef.current,
        { deltaX: e.deltaX, deltaY: e.deltaY, now: Date.now() },
        sectors.length,
        activeIndex,
      );
      if (res.handled) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (res.nextIndex !== null) {
        if (wheelIdleTimerRef.current !== null) {
          window.clearTimeout(wheelIdleTimerRef.current);
          wheelIdleTimerRef.current = null;
        }
        resetScrub();
        switchToIndex(res.nextIndex, res.direction);
      } else if (res.handled && res.dragProgress !== 0) {
        setIsScrubbing(true);
        setDragProgress(res.dragProgress);
        if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current);
        wheelIdleTimerRef.current = window.setTimeout(() => {
          wheelStateRef.current.accum = 0;
          resetScrub();
          wheelIdleTimerRef.current = null;
        }, 90);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (isSwipeBlockedTarget(e.target) || e.touches.length !== 1) {
        touchStartRef.current = null;
        return;
      }
      const t = e.touches[0]!;
      touchStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const onTouchMove = (e: TouchEvent) => {
      const start = touchStartRef.current;
      if (!start || e.touches.length !== 1) return;
      const t = e.touches[0]!;
      const rawDx = t.clientX - start.x;
      const rawDy = t.clientY - start.y;
      if (Math.abs(rawDx) > 4 && Math.abs(rawDx) > Math.abs(rawDy)) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (sectors.length <= 1) return;
      const res = evaluateTouchMove({ dx: rawDx, dy: rawDy }, sectors.length, activeIndex);
      if (res.handled) {
        setIsScrubbing(true);
        setDragProgress(res.dragProgress);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      resetScrub();
      if (!start || e.changedTouches.length !== 1 || sectors.length <= 1) return;
      const t = e.changedTouches[0]!;
      const res = evaluateTouchSwipe(
        { dx: t.clientX - start.x, dy: t.clientY - start.y },
        sectors.length,
        activeIndex,
      );
      if (res.nextIndex !== null) {
        switchToIndex(res.nextIndex, res.direction);
      }
    };

    for (const el of targets) {
      el.addEventListener("wheel", onWheel, { passive: false, capture: true });
      el.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
      el.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });
      el.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
    }
    return () => {
      if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current);
      for (const el of targets) {
        el.removeEventListener("wheel", onWheel, { capture: true });
        el.removeEventListener("touchstart", onTouchStart, { capture: true });
        el.removeEventListener("touchmove", onTouchMove, { capture: true });
        el.removeEventListener("touchend", onTouchEnd, { capture: true });
      }
    };
  }, [sectors.length, activeIndex, switchToIndex, flyoutOpen]);

  const activeMode = activeSector?.mode === "live" ? "live" : "paper";
  const activeIconKey = getSectorIconKey(prefs, activeSector?.id, activeMode);
  const ActiveIcon = getSectorIconComponent(activeIconKey);
  const activeTint = getSectorTint(prefs, activeSector?.id, activeMode, activeIndex);

  // Live RGB color lerping toward the neighbor sector while scrubbing
  const liveRgb = React.useMemo(() => {
    if (dragProgress === 0 || sectors.length <= 1) return activeTint.rgb;
    const neighborIndex = dragProgress > 0 ? activeIndex + 1 : activeIndex - 1;
    const neighbor = sectors[neighborIndex];
    if (!neighbor) return activeTint.rgb;
    const nMode = neighbor.mode === "live" ? "live" : "paper";
    const neighborTint = getSectorTint(prefs, neighbor.id, nMode, neighborIndex);
    return lerpRgb(activeTint.rgb, neighborTint.rgb, Math.abs(dragProgress));
  }, [dragProgress, sectors, activeIndex, prefs, activeTint.rgb]);

  const [lr, lg, lb] = liveRgb;
  const colorTransition = isScrubbing
    ? "none"
    : `background 0.3s ${EASE_OUT_EXPO_CSS}, background-color 0.3s ${EASE_OUT_EXPO_CSS}, box-shadow 0.3s ${EASE_OUT_EXPO_CSS}`;
  const headerGradientStyle: React.CSSProperties = {
    background: `linear-gradient(90deg, rgba(${lr}, ${lg}, ${lb}, 0.16) 0%, rgba(${lr}, ${lg}, ${lb}, 0.06) 60%, transparent 100%)`,
    transition: colorTransition,
  };
  const ambientTintStyle: React.CSSProperties = {
    backgroundColor: `rgba(${lr}, ${lg}, ${lb}, 0.045)`,
    transition: colorTransition,
  };
  const activePillStyle: React.CSSProperties = {
    backgroundColor: `rgba(${lr}, ${lg}, ${lb}, 0.18)`,
    boxShadow: `inset 0 0 0 1px rgba(${lr}, ${lg}, ${lb}, 0.32)`,
    transition: colorTransition,
  };

  // Missions for collapsed hover flyout (shares cache with MissionList)
  const flyoutMissionsQuery = useQuery({
    queryKey: ["missions", activeSector?.id ?? null],
    queryFn: async () =>
      ((await client.request(`/sectors/${activeSector?.id}/missions`)) as MissionRow[]) ?? [],
    enabled: isCollapsed && flyoutOpen && activeSector?.id != null,
  });

  const flyoutMissions = React.useMemo(() => {
    if (!activeSector) return [];
    const rows = flyoutMissionsQuery.data ?? [];
    const settledSet = new Set(settledMissionIds[activeSector.id] ?? []);
    const pinnedSet = new Set(pinnedMissionIds[activeSector.id] ?? []);
    const visible = rows.filter((r) => !settledSet.has(r.id));
    return [
      ...visible.filter((r) => pinnedSet.has(r.id)),
      ...visible.filter((r) => !pinnedSet.has(r.id)),
    ];
  }, [activeSector, flyoutMissionsQuery.data, settledMissionIds, pinnedMissionIds]);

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
    setSwipeDir(0);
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
      <div
        ref={paneRef}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className="flex h-full w-full min-h-0 flex-1 flex-col overscroll-x-none touch-pan-y"
      >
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
                title={isCollapsed ? undefined : (activeSector?.name ?? "Active Sector")}
              >
                <ActiveIcon className={cn("size-4 shrink-0", activeTint.pillText)} strokeWidth={1.75} />
                <span className="truncate text-sm font-medium text-foreground group-data-[collapsible=icon]:hidden">
                  {activeSector?.name ?? (sectorsState.status === "loading" ? "Loading…" : "No Sector")}
                </span>
                {activeSector && (
                  <span
                    className={cn(
                      "ml-0.5 shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider uppercase group-data-[collapsible=icon]:hidden",
                      activeMode === "live"
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-slate-500/15 text-slate-600 dark:text-slate-300",
                    )}
                  >
                    {activeMode}
                  </span>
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

            {/* Exact tabs.html cross-slide (`easeOutExpo`, 40px, 0.3s out / 0.3s+0.15s in) + live 60fps scrub layer */}
            <div
              className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
              style={
                prefersReducedMotion
                  ? undefined
                  : {
                      transform: dragProgress !== 0 ? `translateX(${-dragProgress * 40}px)` : "translateX(0px)",
                      opacity: dragProgress !== 0 ? 1 - Math.abs(dragProgress) * 0.35 : 1,
                      transition: isScrubbing
                        ? "none"
                        : `transform 0.28s cubic-bezier(0.22, 1.35, 0.36, 1), opacity 0.24s ${EASE_OUT_EXPO_CSS}`,
                    }
              }
            >
              <AnimatePresence mode="popLayout" custom={swipeDir} initial={false}>
                <motion.div
                  key={activeSector?.id ?? "none"}
                  custom={swipeDir}
                  variants={prefersReducedMotion ? undefined : SPACE_PANE_VARIANTS}
                  initial={prefersReducedMotion ? { opacity: 0.92 } : "enter"}
                  animate={prefersReducedMotion ? { opacity: 1 } : "center"}
                  exit={prefersReducedMotion ? { opacity: 0 } : "exit"}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  {/* Pinned Open Issues + Pinned Missions + Main Missions + Settled Drawer */}
                  <PinnedIssues />
                  <MissionList />
                </motion.div>
              </AnimatePresence>
            </div>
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

            {/* Center: Space Dots / Active Icon Pill (hidden when collapsed) */}
            <div
              className="flex min-w-0 items-center justify-center gap-1 overflow-x-auto px-1 group-data-[collapsible=icon]:hidden"
              role="tablist"
              aria-label="Sector Spaces"
            >
              {sectors.map((s, idx) => {
                const sMode = s.mode === "live" ? "live" : "paper";
                const sIconKey = getSectorIconKey(prefs, s.id, sMode);
                const SIcon = getSectorIconComponent(sIconKey);
                const sTint = getSectorTint(prefs, s.id, sMode, idx);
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
                    onClick={() => switchToIndex(idx, idx > activeIndex ? 1 : idx < activeIndex ? -1 : 0)}
                    style={isCurrent ? activePillStyle : undefined}
                    className={cn(
                      "relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg transition-[transform,color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.96]",
                      isCurrent
                        ? sTint.pillText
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

            {/* Right: New Sector (+) (hidden when collapsed) */}
            <button
              type="button"
              title="New Sector"
              aria-label="New Sector"
              data-testid="rail-new-sector-btn"
              onClick={() => setCreateOpen(true)}
              className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-sidebar-accent/70 hover:text-foreground active:scale-[0.96] group-data-[collapsible=icon]:hidden"
            >
              <Plus className="size-4" strokeWidth={1.75} />
            </button>
          </div>
        </SidebarFooter>
      </div>

      {/* Collapsed Sector Hover Flyout (side="right", origin-left, safe 150ms hover bridge) */}
      <AnimatePresence initial={false}>
        {isCollapsed && flyoutOpen && activeSector && (
          <motion.div
            ref={flyoutRef}
            key="collapsed-space-flyout"
            data-testid="collapsed-space-flyout"
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseEnter={openFlyout}
            onMouseLeave={scheduleCloseFlyout}
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, translateX: -4 }}
            animate={{ opacity: 1, scale: 1, translateX: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, translateX: -4 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            style={{ top: flyoutTop }}
            className="fixed left-[calc(var(--sidebar-width-icon)+8px)] z-50 w-60 origin-left overflow-hidden rounded-xl border border-border/80 bg-popover text-popover-foreground shadow-[0_4px_16px_-4px_rgba(0,0,0,0.28),0_1px_2px_rgba(0,0,0,0.08)] overscroll-x-none touch-pan-y"
          >
            {/* Header with live RGB color lerp */}
            <div style={headerGradientStyle} className="flex items-center gap-2 border-b border-border/60 px-3 py-2.5">
              <ActiveIcon className={cn("size-4 shrink-0", activeTint.pillText)} strokeWidth={1.75} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{activeSector.name}</span>
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider uppercase",
                  activeMode === "live"
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-slate-500/15 text-slate-600 dark:text-slate-300",
                )}
              >
                {activeMode}
              </span>
            </div>

            {/* Body: Pinned + non-settled missions with tabs.html cross-slide + live scrub */}
            <div
              style={{
                ...ambientTintStyle,
                ...(prefersReducedMotion
                  ? {}
                  : {
                      transform: dragProgress !== 0 ? `translateX(${-dragProgress * 40}px)` : "translateX(0px)",
                      opacity: dragProgress !== 0 ? 1 - Math.abs(dragProgress) * 0.35 : 1,
                      transition: isScrubbing
                        ? "none"
                        : `transform 0.28s cubic-bezier(0.22, 1.35, 0.36, 1), opacity 0.24s ${EASE_OUT_EXPO_CSS}, background-color 0.3s ${EASE_OUT_EXPO_CSS}`,
                    }),
              }}
              className="relative max-h-56 overflow-x-hidden overflow-y-auto p-1.5"
            >
              <AnimatePresence mode="popLayout" custom={swipeDir} initial={false}>
                <motion.div
                  key={activeSector.id}
                  custom={swipeDir}
                  variants={prefersReducedMotion ? undefined : SPACE_PANE_VARIANTS}
                  initial={prefersReducedMotion ? { opacity: 0.92 } : "enter"}
                  animate={prefersReducedMotion ? { opacity: 1 } : "center"}
                  exit={prefersReducedMotion ? { opacity: 0 } : "exit"}
                >
                  {flyoutMissions.length === 0 ? (
                    <p className="px-2.5 py-3 text-center text-xs text-muted-foreground">No active missions</p>
                  ) : (
                    <ul className="flex flex-col gap-0.5">
                      {flyoutMissions.map((m) => {
                        const s = sign(m);
                        const MIcon = s === "up" ? TrendingUp : s === "down" ? TrendingDown : MapIcon;
                        const iconColor =
                          s === "up" ? "text-emerald-500" : s === "down" ? "text-red-500" : "text-muted-foreground";
                        const sym = m.pair ? m.pair.split("/")[0]?.trim() : null;
                        return (
                          <li key={m.id}>
                            <Link
                              to="/actions/$actionId"
                              params={{ actionId: String(m.id) }}
                              onClick={() => setFlyoutOpen(false)}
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
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            {/* Bottom Space dots inside flyout */}
            {sectors.length > 1 && (
              <div className="flex items-center justify-center gap-1 border-t border-border/60 bg-muted/25 px-2 py-1.5">
                {sectors.map((s, idx) => {
                  const sMode = s.mode === "live" ? "live" : "paper";
                  const sIconKey = getSectorIconKey(prefs, s.id, sMode);
                  const SIcon = getSectorIconComponent(sIconKey);
                  const sTint = getSectorTint(prefs, s.id, sMode, idx);
                  const isCurrent = s.id === activeSector.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      title={`${s.name} (${sMode.toUpperCase()})`}
                      aria-label={`Switch to ${s.name}`}
                      onClick={() => switchToIndex(idx, idx > activeIndex ? 1 : idx < activeIndex ? -1 : 0)}
                      style={isCurrent ? activePillStyle : undefined}
                      className={cn(
                        "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md transition-[transform,color] duration-150 active:scale-[0.96]",
                        isCurrent
                          ? sTint.pillText
                          : "text-muted-foreground/60 hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {isCurrent ? (
                        <SIcon className="size-3.5" strokeWidth={1.85} />
                      ) : (
                        <span className="size-1.5 rounded-full bg-current" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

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
