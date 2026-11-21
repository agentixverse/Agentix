import { Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";

import { useSectorIssues } from "@/api/hooks/use-issues";
import { useSectorStore } from "@/stores/sector-store";

/**
 * The sector's open issues, pinned at the top of the sidebar (app/screens.10):
 * never folded into the missions below — a pinned issue is the one thing that
 * cannot wait for the ex goes stale. Same shape as the missions list, plus
 * the age and the 1-hour overdue tick (amber) and the 24-hour mark (redder).
 */
export default function PinnedIssues() {
  const activeId = useSectorStore((s) => s.activeSectorId);
  const issuesState = useSectorIssues(activeId, { refetchInterval: 30_000 });
  const issues = issuesState.status === "ready" ? issuesState.data : null;

  if (activeId === null || !issues || issues.length === 0) return null;

  const now = Date.now();
  return (
    <section className="border-b border-neutral-200 dark:border-neutral-800" data-testid="pinned-issues">
      <h2 className="px-3 pt-3 text-[11px] font-medium uppercase tracking-wide text-neutral-500">
        Compliance review
      </h2>
      <ul className="flex flex-col gap-0.5 p-3">
        {issues.map((i) => {
          const hours = (now - i.opened_at) / 3_600_000;
          const overdue = hours >= 1;
          const veryOverdue = hours >= 24;
          return (
            <li key={i.id}>
              <Link
                to="/issues/$id"
                params={{ id: String(i.id) }}
                className="flex items-center gap-2 rounded-md px-3 py-1.5 text-sm text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <AlertTriangle
                  className={`h-4 w-4 ${
                    veryOverdue ? "text-red-500" : overdue ? "text-amber-500" : "text-neutral-400"
                  }`}
                  aria-label={veryOverdue ? "Open over 24 hours" : overdue ? "Overdue over an hour" : "Open"}
                />
                <span className="truncate">
                  #{i.id} {i.kind}
                </span>
                <span
                  className={`ml-auto text-xs ${veryOverdue ? "text-red-500" : "text-neutral-500"}`}
                  data-testid={overdue ? "pinned-overdue-mark" : undefined}
                >
                  {hours >= 1 ? `${Math.floor(hours)}h` : `${Math.max(1, Math.round(hours * 60))}m`}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
