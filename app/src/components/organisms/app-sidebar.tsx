import {
  BookOpen,
  History,
  LayoutDashboard,
  Settings2,
  Telescope,
} from "lucide-react";
import * as React from "react";

import { useAuth } from "@/api/hooks/use-auth";
import { useCreateSector, useSectors } from "@/api/hooks/use-sectors";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/atoms/sidebar";
import MissionList from "./missions-in-sidebar";
import PinnedIssues from "./pinned-issues";
import { NavMain, type NavItem } from "@/components/molecules/nav-main";
import { NavUser } from "@/components/molecules/nav-user";
import { SectorSwitcher } from "@/components/molecules/sector-switcher";
import { SectorCreateModal } from "@/components/organisms/sector-create-modal";
import { useSectorStore } from "@/stores/sector-store";
import { Sector } from "@/types/sector";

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
      // No `url`. This is a group header, not a place — it used to carry
      // `url: "#"`, which the router resolved relative to wherever you were
      // standing and turned into a broken path. See nav-main for the whole
      // story.
      //
      // Policies are gone (operator-ruled): strategies replaced them, and a
      // nav entry for a retired concept teaches the wrong model. Threads and
      // Agents take their place — the extensions you install, and the agents
      // that run what you wrote.
      items: [
        {
          title: "Orbs",
          url: "/observatory/orbs",
        },
        {
          title: "Strategies",
          url: "/observatory/strategies",
        },
        {
          title: "Threads",
          url: "/observatory/threads",
        },
        {
          title: "Agents",
          url: "/observatory/agents",
        },
      ],
    },
    {
      title: "Controls",
      icon: Settings2,
      items: [
        {
          title: "Policy",
          url: "/controls/policy",
        },
        {
          title: "Kills",
          url: "/controls/kills",
        },
        {
          title: "Threads",
          url: "/controls/threads",
        },
        {
          title: "Price Source",
          url: "/controls/price-source",
        },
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
    {
      title: "Settings",
      url: "/settings",
      icon: Settings2,
    },
  ],
};

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  // 9.1b P2: no accounts (decision 37). `useAuth` carries no user.
  const user = null as unknown as { email: string };
  const sectorsState = useSectors();
  /*
    A failed `/sectors` used to arrive here as `undefined` and render the
    switcher's "No Sectors — create your first" empty state. Now the three
    cases are separate: loading shows the skeleton, error shows the error, and
    only a genuine `[]` says the tradespace is empty.
  */
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;
  const isLoading = sectorsState.status === "loading";
  const isFetching = sectorsState.isFetching;
  const { activeSectorId, setActiveSector } = useSectorStore();
  const createSector = useCreateSector();
  const [createOpen, setCreateOpen] = React.useState(false);

  const activeSector = React.useMemo(
    () => sectors?.find((s: Sector) => s.id === activeSectorId),
    [sectors, activeSectorId],
  );

  /*
    The footer used to fall back to `email: "loading@example.com"` and
    `avatar: "/avatars/shadcn.jpg"`.

    The email was a fabricated value in the one place a user looks to confirm
    WHICH ACCOUNT THEY ARE SIGNED IN AS — an invented address is a wrong answer
    to that question, not a placeholder for it. The avatar path is shadcn
    template residue; `public/avatars/` does not exist and `User` has no avatar
    field, so it was a 404 on every mount that Radix silently swallowed into
    the initial-letter fallback. The fallback was always the real rendering.

    Now the email is passed through as-is and the footer says "Signed in" until
    it arrives. No avatar prop, so there is no src that could be wrong.
  */
  const userData = {
    name: user?.email?.split("@")[0] ?? null,
    email: user?.email ?? null,
  };


  // The ?probeActions=N dummy-data probe that verified MissionIcon's three states lived
  // here during R30 and was removed at merge (master, 2026-08-23) — its receipts are in
  // the R30 addendum. Its own comment claimed "Removed before commit" while still present,
  // which is the self-falsifying-comment class; noting the removal here the honest way.

  const handleSectorChange = (sector: Sector) => {
    setActiveSector(sector.id);
  };

  /*
    Creating a sector switches to it. Anything else means the user asks for a
    new environment and is left standing in the old one — and the next thing
    they do (add an orb, write a strategy) would silently land in the wrong
    sector. That is the failure this whole round exists to prevent.
  */
  const handleCreated = (sector: Sector) => {
    setActiveSector(sector.id);
    setCreateOpen(false);
  };

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <SectorSwitcher
          sectors={sectors || []}
          activeSectorId={activeSectorId}
          activeSector={activeSector}
          onSectorChange={handleSectorChange}
          onNewSector={() => setCreateOpen(true)}
          isLoading={isLoading}
          isFetching={isFetching}
          errorMessage={
            sectorsState.status === "error" ? sectorsState.message : null
          }
        />
        <SectorCreateModal
          open={createOpen}
          onOpenChange={setCreateOpen}
          isCreating={createSector.isPending}
          onSubmit={(input) => createSector.mutate(input, { onSuccess: handleCreated })}
        />
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={navData.platform} />
        {/* 9.2c (app/screens.10): open issues pinned above the missions —
            never folded into them. */}
        <PinnedIssues />
        {/* 9.1b P4: the trades list is now the mission rows (9.2a's
            MissionList: sign + frozen mark, linking to the mission
            screen — the old actions screen drawing entries). */}
        <MissionList />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={userData} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
