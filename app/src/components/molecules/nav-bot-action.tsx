import { MoreHorizontal } from "lucide-react";
import Link from "@/components/atoms/link";
import { usePathname } from "@/hooks/navigation";

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/atoms/sidebar";
import { MissionIcon } from "@/components/molecules/mission-icon";
import type { MissionState } from "@/api/types";

/**
 * The sector's recent actions — happening and past, in one bounded list.
 *
 * ── FOUR MORE INERT ITEMS (R22) ───────────────────────────────────────────
 * Every row carried a hover "…" menu with four entries — View Action, Star
 * Action, Share Action, Archive Action — and not one of them had a handler.
 * They are shadcn's `nav-projects` template menu (View / Share / Delete
 * Project) with the noun swapped, and the swap is what made them plausible:
 * "Archive Action" sounds like something this system does. There is no
 * starring, no sharing, and no archiving anywhere in Agentix.
 *
 * ── AND THE LIST WAS ANSWERING THE WRONG QUESTION (operator, R31) ─────────
 * It filtered to ANALYZING / EXECUTING, so it showed only what was in flight.
 * In-flight statuses are transient, which is why the operator saw two rows
 * here beside a long Actions page and read it as truncation.
 *
 * It is not a live-activity feed. It is the recent actions, live and done
 * together, bounded — and which is which is the ICON's job, not a filter's
 * and not a status line's. That is the whole point of `MissionIcon`: chart
 * while a mission is live, outcome arrow once it has closed.
 */

/**
 * How many rows before the rest fold into "More".
 *
 * A layout budget — this group competes with the platform nav for vertical
 * space — not a statement about the data.
 */
const MAX_VISIBLE = 5;

export interface NavAction {
  id: number;
  name: string;
  url: string;
  missionState: MissionState;
  /** Realized P&L — decides the won/lost arrow. Absent until A's join lands. */
  realized?: number | null;
}

export function NavBotActions({ actions }: { actions: NavAction[] }) {
  /*
    These rows had no active state either, so opening `/actions/26` from the
    sidebar left the sidebar showing nothing selected — the same "where am I"
    silence `nav-main` had, found by walking to a nested route after fixing it.
  */
  const pathname = usePathname();

  const visible = actions.slice(0, MAX_VISIBLE);
  const hidden = actions.length - visible.length;

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>Actions</SidebarGroupLabel>
      <SidebarMenu>
        {actions.length === 0 && (
          <SidebarMenuItem>
            {/*
              No actions, so nothing to link to and nothing to say about what
              the agent is doing — just the fact of the empty list.
            */}
            <p
              className="text-muted-foreground px-2 py-1 text-xs"
              data-testid="no-actions"
            >
              No actions yet.
            </p>
          </SidebarMenuItem>
        )}

        {visible.map((item) => (
          <SidebarMenuItem key={item.id}>
            <SidebarMenuButton asChild isActive={pathname === item.url}>
              <Link href={item.url}>
                {/* Live or done reads from the icon, per the operator. */}
                <MissionIcon missionState={item.missionState} realized={item.realized} />
                <span>{item.name}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}

        {/*
          Only when the cap actually hid something. "More" over an empty list,
          or over a list that is already complete, offers to reveal nothing.
        */}
        {hidden > 0 && (
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              isActive={pathname === "/actions"}
              className="text-sidebar-foreground/70"
            >
              <Link href={"/actions"}>
                <MoreHorizontal className="text-sidebar-foreground/70" />
                <span>{hidden} more</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
    </SidebarGroup>
  );
}
