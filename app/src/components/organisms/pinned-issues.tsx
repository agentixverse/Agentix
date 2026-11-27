import { Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowRight } from "lucide-react";

import { useSectorIssues } from "@/api/hooks/use-issues";
import { usePathname } from "@/hooks/navigation";
import { cn } from "@/utils";
import { issueTitle } from "@/utils/issue-format";

const MAX_SIDEBAR_ISSUES = 3;

/**
 * The sector's open compliance issues, capped to the top 3 most urgent so
 * Missions always stays visible below. Once resolved, issues automatically
 * leave this list and appear under History → Issues.
 */
export default function PinnedIssues({ sectorId }: { sectorId: number }) {
  const pathname = usePathname();
  const issuesState = useSectorIssues(sectorId);
  const issues = issuesState.status === "ready" ? issuesState.data : null;

  if (!issues || issues.length === 0) return null;

  const now = Date.now();
  // Most overdue (oldest opened_at) first so urgent issues surface at the top.
  const sorted = [...issues].sort((a, b) => a.opened_at - b.opened_at);
  const visible = sorted.slice(0, MAX_SIDEBAR_ISSUES);
  const overflow = sorted.length - visible.length;

  return (
    <section
      className="border-b border-sidebar-border/60 px-2 py-2 group-data-[collapsible=icon]:hidden"
      data-testid="pinned-issues"
    >
      <div className="flex items-center justify-between px-2 pb-1.5">
        <h2 className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          Compliance review
        </h2>
        {sorted.length > MAX_SIDEBAR_ISSUES && (
          <span className="font-mono text-[10px] tabular-nums text-muted-foreground/80">
            {sorted.length}
          </span>
        )}
      </div>
      <ul className="flex flex-col gap-0.5">
        {visible.map((i) => {
          const hours = (now - i.opened_at) / 3_600_000;
          const overdue = hours >= 1;
          const veryOverdue = hours >= 24;
          const isActive =
            pathname === `/issues/${i.id}` ||
            pathname.startsWith(`/issues/${i.id}/`);
          return (
            <li key={i.id}>
              <Link
                to="/issues/$id"
                params={{ id: String(i.id) }}
                data-active={isActive ? "true" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  isActive
                    ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                    : "text-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                )}
              >
                <AlertTriangle
                  className={cn(
                    "h-4 w-4 shrink-0",
                    veryOverdue
                      ? "text-red-500"
                      : overdue
                        ? "text-amber-500"
                        : "text-muted-foreground",
                  )}
                  aria-label={
                    veryOverdue
                      ? "Open over 24 hours"
                      : overdue
                        ? "Overdue over an hour"
                        : "Open"
                  }
                />
                <span className="truncate">
                  {issueTitle(i)}
                </span>
                <span
                  className={cn(
                    "ml-auto shrink-0 font-mono text-[10px] tabular-nums",
                    veryOverdue ? "text-red-500" : "text-muted-foreground/75",
                  )}
                  data-testid={overdue ? "pinned-overdue-mark" : undefined}
                >
                  {hours >= 1
                    ? `${Math.floor(hours)}h`
                    : `${Math.max(1, Math.round(hours * 60))}m`}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {overflow > 0 && (
        <Link
          to="/history"
          search={{ tab: "issues" }}
          className="mt-1 flex items-center justify-between rounded-md px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-sidebar-accent/70 hover:text-foreground"
        >
          <span>View all {sorted.length} in History</span>
          <ArrowRight className="size-3" />
        </Link>
      )}
    </section>
  );
}
