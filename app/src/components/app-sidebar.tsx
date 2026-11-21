// The frame's sidebar (9.1 A4, plan Q7, Tailwind per the manager): the sector
// switcher at the top (with the create modal), an Orbs link, a Settings link.
// Cut from the old sidebar: Dashboard/History/Observatory items (later screens),
// trades actions (9.2a), the user footer (no accounts in 9.1).
import { Link } from "@tanstack/react-router";
import { Settings, Orbit, SlidersHorizontal, OctagonX, Boxes, ChartNoAxesColumn, FlaskConical } from "lucide-react";
import { useActiveSector } from "../sectors/selection";
import SectorSwitcher from "./sector-switcher";
import MissionList from "./missions-in-sidebar";

const linkClass = (active: boolean) =>
  `flex items-center gap-2 rounded-md px-3 py-2 text-sm ${
    active
      ? "bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900"
      : "text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
  }`;

export default function AppSidebar() {
  const activeId = useActiveSector();
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-950">
      <SectorSwitcher />
      <nav className="flex flex-col gap-1 p-3">
        {activeId !== null && (
          <Link to="/sectors/$id/orbs" params={{ id: String(activeId) }} className={linkClass(false)}>
            <Orbit className="h-4 w-4" /> Orbs
          </Link>
        )}
        <Link to="/settings" className={linkClass(false)}>
          <Settings className="h-4 w-4" /> Settings
        </Link>
        {/* 9.3 control screens: one small block, the merge anchor. */}
        <Link to="/controls/policy" className={linkClass(false)}>
          <SlidersHorizontal className="h-4 w-4" /> Policy
        </Link>
        <Link to="/controls/kills" className={linkClass(false)}>
          <OctagonX className="h-4 w-4" /> Kills
        </Link>
        <Link to="/controls/threads" className={linkClass(false)}>
          <Boxes className="h-4 w-4" /> Threads
        </Link>
        <Link to="/controls/price-source" className={linkClass(false)}>
          <ChartNoAxesColumn className="h-4 w-4" /> Price source
        </Link>
        <Link to="/controls/agx" className={linkClass(false)}>
          <FlaskConical className="h-4 w-4" /> agx reports
        </Link>
      </nav>
      <MissionList />
      <div className="mt-auto p-3 text-[11px] leading-relaxed text-neutral-400">
        Agentix, local. The host signs every answer with your token.
      </div>
    </aside>
  );
}
