import { AlertTriangle, ChevronsUpDown, Plus } from "lucide-react";
import * as React from "react";
import Avatar from "boring-avatars";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/atoms/sidebar";
import { Skeleton } from "@/components/atoms/skeleton";
import { getSectorAvatarProps } from "@/utils/sector-icons";
import { useOpenIssues } from "@/api/hooks/use-issues";
import type { Sector } from "@/types/sector";

interface SectorSwitcherProps {
  sectors: Sector[];
  /**
   * The stored selection. Distinct from `activeSector` on purpose: this is
   * what the user chose, that is what the current list can resolve. During a
   * refetch the second can be empty while the first is perfectly definite.
   */
  activeSectorId: number | null;
  activeSector?: Sector;
  onSectorChange?: (sector: Sector) => void;
  /**
   * Opens in-app sector creation.
   *
   * Both "New Sector" affordances previously called
   * `router.push("/onboarding/sector")`, and that path is not in the route
   * tree — creating a second sector was advertised twice and possible zero
   * times. Sending an established user back through onboarding would be the
   * wrong fix even if the route existed.
   */
  onNewSector?: () => void;
  isLoading?: boolean;
  /**
   * A refetch is in flight.
   *
   * Load-bearing: it is the only thing separating "this sector no longer
   * exists" from "the list I am holding is momentarily out of date". Without
   * it, healing a dead selection and stomping a fresh one are the same code.
   */
  isFetching?: boolean;
  /**
   * The sectors read FAILED. Distinct from `sectors: []`, which means the
   * tradespace is genuinely empty.
   *
   * Without this the switcher had one branch for both, and it chose the
   * cheerful one: a host that did not answer rendered "No Sectors — create
   * your first sector", inviting someone to rebuild a tradespace that was
   * never lost. R6's founding bug, surviving in the app's most load-bearing
   * read until rotation #19 lined the hooks up side by side.
   */
  errorMessage?: string | null;
}

export function SectorSwitcher({
  sectors,
  activeSectorId,
  activeSector,
  onSectorChange,
  onNewSector,
  isLoading,
  isFetching,
  errorMessage,
}: SectorSwitcherProps) {
  const { isMobile, state } = useSidebar();
  // 9.2c (app/screens.12): open issues by sector, for the count and the mark.
  const openIssues = useOpenIssues({ refetchInterval: 30_000 });
  const reviewsBySector = React.useMemo(() => {
    const counts = new Map<number, { count: number; red: boolean }>();
    if (openIssues.status !== "ready") return counts;
    const now = Date.now();
    for (const i of openIssues.data) {
      const cur = counts.get(i.sector_id) ?? { count: 0, red: false };
      cur.count += 1;
      if ((now - i.opened_at) / 3_600_000 >= 24) cur.red = true;
      counts.set(i.sector_id, cur);
    }
    return counts;
  }, [openIssues]);
  // 9.2c (GPT round 1): the trigger mark is global — any sector's count,
  // red once any issue reaches 24h (plan rule 12: shown on every switcher).
  const openAll = openIssues.status === "ready" ? openIssues.data : [];
  const globalCount = openAll.length;
  const globalRed = openAll.some((i) => (Date.now() - i.opened_at) / 3_600_000 >= 24);

  /*
    ONE source of truth for "which sector am I in".

    This component used to mirror `activeSector` into local state and reconcile
    the two in an effect. Two copies of a fact, kept in step by a hook that runs
    after render — so for one frame after any change the sidebar and the
    dashboard could disagree about which sector the user was looking at, and the
    auto-select branch wrote to the store from inside a render effect.

    The store is now read directly. Selection lives in exactly one place, and
    the auto-select rule below is the only thing that writes it.
  */
  // Falls back to the first sector so a momentarily unresolvable selection
  // shows sector chrome rather than the "No Sectors" empty state — the same
  // conflation as above, one branch further down: an unresolved lookup is not
  // an empty tradespace.
  const selectedSector = activeSector ?? sectors[0];

  /*
    Adopt the first sector only when NOTHING IS CHOSEN — which is a fact about
    the stored id, not about whether the list currently contains a match.

    Those are different, and conflating them ate a freshly created sector.
    Creating one sets the active id immediately; the `sectors` query has not
    refetched yet, so the lookup `sectors.find(id)` comes back undefined for a
    moment. Keyed off that, this effect concluded "nothing is selected" and
    helpfully switched the user back to sector #1 — so the brand new sector
    appeared for one frame and vanished, and the next thing they created would
    have landed in the wrong place.

    `activeSectorId` is the selection. `activeSector` is a lookup that can be
    transiently empty. Only the former decides.
  */
  React.useEffect(() => {
    if (activeSectorId === null && sectors.length > 0) {
      onSectorChange?.(sectors[0]);
    }
  }, [activeSectorId, sectors, onSectorChange]);

  /*
    ── A SELECTION CAN ALSO DIE ──────────────────────────────────────────────
    R9 fixed auto-select stomping a live choice by keying it off "is anything
    chosen" rather than "does the lookup resolve". Correct — and it left the
    opposite hole: an id that will NEVER resolve again heals never.

    Found on the operator's cleared-db restart. `activeSectorId: 9` persisted in
    localStorage; the real list is `[2]`. Every sector-scoped surface then
    reads `/api/orbs/9` and shows "Could not load orbs for this sector. / Sector
    not found", permanently, with a Retry button that cannot ever succeed. The
    sidebar meanwhile displayed a DIFFERENT sector, because the chrome falls
    back to `sectors[0]` — so the app was showing one sector's name over another
    sector's error.

    The discriminator is settledness, not emptiness. While a fetch is in flight
    the list is not evidence of anything: right after creating a sector the
    cached list legitimately lacks the new id, and healing there would re-break
    exactly what R9 fixed. Once the query has SETTLED and the id is still
    absent, the selection is genuinely gone and adopting the first is the only
    way out that does not require the user to know about localStorage.
  */
  React.useEffect(() => {
    if (isLoading || isFetching) return;
    if (activeSectorId === null || sectors.length === 0) return;
    const stillExists = sectors.some((sector) => sector.id === activeSectorId);
    if (!stillExists) onSectorChange?.(sectors[0]);
  }, [isLoading, isFetching, activeSectorId, sectors, onSectorChange]);

  /*
    ⌘1…⌘9 were already PRINTED beside each sector and bound to nothing. A
    keyboard hint that does nothing is a capability claim the software does not
    honour, so either the hint goes or the binding arrives. The binding is nine
    lines and this is the round about switching sectors, so: it arrives.
  */
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) return;
      const index = Number(event.key) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= sectors.length) return;
      event.preventDefault();
      onSectorChange?.(sectors[index]);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sectors, onSectorChange]);

  const handleSectorChange = (sector: Sector) => {
    onSectorChange?.(sector);
  };

  const handleNewSector = () => {
    onNewSector?.();
  };

  // Show loading skeleton while fetching sectors
  if (isLoading) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" disabled>
            <Skeleton className="size-8 rounded-lg" />
            <div className="grid flex-1 gap-1.5">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-16" />
            </div>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  /*
    Checked BEFORE the empty state, because "we could not ask" outranks "the
    answer was none". The order is the whole fix: with the empty branch first,
    an error would still land in it.
  */
  if (errorMessage) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" disabled data-testid="sectors-unavailable">
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg border border-dashed border-destructive/50">
              <AlertTriangle className="size-4 text-destructive" />
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">Sectors unavailable</span>
              <span className="text-muted-foreground truncate text-xs">
                {errorMessage}
              </span>
            </div>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  // Show empty state if no sectors or selectedSector is undefined
  if (!sectors || sectors.length === 0 || !selectedSector) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            size="lg"
            onClick={handleNewSector}
            className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
          >
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
              <Plus className="size-4" />
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">No Sectors</span>
              <span className="truncate text-xs">Create your first sector</span>
            </div>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  /*
    The word "Sector" used to be appended to every name here — three sites,
    plus the collapsed tooltip. The sectors people actually create are called
    things like "Experimental Sector", so the sidebar read:

        Experimental Sector Sector

    Caught by copying this pattern into another component during rotation #13
    and reading the result on screen. Sanding a rule onto the end ("only append
    when the name does not already end in Sector") would make the doubling
    disappear while keeping the thing that caused it. The word was decoration
    from the start: the user named the sector, the dropdown is already labelled
    "Sectors", and the type line beneath says LIVE or SIM. Dropped everywhere.
  */
  const avatarProps = getSectorAvatarProps(selectedSector.name);
  const sectorCode = selectedSector.mode === "live" ? "LIVE" : "PAPER";
  const isCollapsed = state === "collapsed";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              tooltip={isCollapsed ? selectedSector.name : undefined}
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg overflow-hidden">
                <Avatar {...avatarProps} />
              </div>
              {isCollapsed && globalCount > 0 ? (
                <span
                  className={`absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full text-[9px] font-semibold text-white ${
                    globalRed ? "bg-red-500" : "bg-amber-500"
                  }`}
                  data-testid="sector-reviews-mark"
                >
                  {globalCount}
                </span>
              ) : null}
              {!isCollapsed && (
                <>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{selectedSector.name}</span>
                    {/*
                      Was `{sectorCode || "---"}`. `SectorType` is exactly
                      `"live" | "simulated"` (checked against the host's zod
                      enum), so the ternary above always yields "LIVE" or "PAPER"
                      and the fallback could never render. A dead `||` branch
                      is a small thing, but it says the code can be missing
                      when it cannot — and the next reader has to prove that
                      themselves before deleting it.
                    */}
                    <span className="truncate text-xs text-muted-foreground">
                      {sectorCode}
                    </span>
                    {globalCount > 0 ? (
                      <span
                        className={`truncate text-[10px] font-semibold ${
                          globalRed ? "text-red-500" : "text-amber-600 dark:text-amber-400"
                        }`}
                        data-testid="sector-reviews-mark"
                      >
                        {globalCount} compliance review{globalCount === 1 ? "" : "s"} across sectors
                      </span>
                    ) : null}
                  </div>
                  <ChevronsUpDown className="ml-auto" />
                </>
              )}
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-[--radix-dropdown-menu-trigger-width] min-w-56 rounded-lg"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Sectors
            </DropdownMenuLabel>
            {sectors.map((sector, index) => {
              const props = getSectorAvatarProps(sector.name);
              const code = sector.mode === "live" ? "LIVE" : "PAPER";
              return (
                <DropdownMenuItem
                  key={sector.id}
                  onClick={() => handleSectorChange(sector)}
                  className="gap-2 p-2"
                >
                  <div className="flex size-6 items-center justify-center rounded-sm overflow-hidden border">
                    <Avatar {...props} size={24} />
                  </div>
                  <div className="flex flex-col flex-1">
                    <span className="text-sm font-medium">{sector.name}</span>
                    <span className="text-xs text-muted-foreground">{code}</span>
                  </div>
                  {reviewsBySector.get(sector.id) ? (
                    <span
                      className={`text-[10px] font-semibold tabular-nums ${
                        reviewsBySector.get(sector.id)!.red ? "text-red-500" : "text-amber-600 dark:text-amber-400"
                      }`}
                      data-testid={`sector-reviews-${sector.id}`}
                    >
                      {reviewsBySector.get(sector.id)!.count} compliance review{reviewsBySector.get(sector.id)!.count === 1 ? "" : "s"}
                    </span>
                  ) : null}
                  <DropdownMenuShortcut>⌘{index + 1}</DropdownMenuShortcut>
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2 p-2" onClick={handleNewSector}>
              <div className="flex size-6 items-center justify-center rounded-md border bg-background">
                <Plus className="size-4" />
              </div>
              <div className="font-medium text-muted-foreground">New Sector</div>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
