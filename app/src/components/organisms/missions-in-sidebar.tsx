import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CircleHelp, Map, Snowflake, TrendingDown, TrendingUp, type LucideIcon } from 'lucide-react'
import { ApiError, client } from '@/api/client'
import { sign, type MissionRow as SignRow } from '@/journal/sign'
import { useSectorStore } from '@/stores/sector-store'

export type MissionRow = SignRow & {
  by: string | null;
  asks_user?: boolean;
  strategy_name?: string | null;
  pair?: string | null;
};

const GLYPH: Record<ReturnType<typeof sign>, { Icon: LucideIcon; label: string; className: string }> = {
  up: { Icon: TrendingUp, label: 'Won', className: 'text-emerald-500' },
  down: { Icon: TrendingDown, label: 'Lost', className: 'text-red-500' },
  working: { Icon: Map, label: 'Working', className: '' },
};

function missionStatusMeta(row: MissionRow): { label: string; dotClass: string; badgeClass: string } {
  if (row.asks_user) {
    return {
      label: 'Needs OK',
      dotClass: 'bg-amber-500',
      badgeClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    };
  }
  if (row.state === 'live' || row.state === 'closing') {
    return {
      label: 'In trade',
      dotClass: 'bg-emerald-500 animate-pulse',
      badgeClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    };
  }
  if (row.state === 'exploring') {
    return {
      label: 'Watching',
      dotClass: 'bg-emerald-500 animate-pulse',
      badgeClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
    };
  }
  return {
    label: 'Closed',
    dotClass: 'bg-neutral-400',
    badgeClass: 'bg-neutral-500/15 text-neutral-500 dark:text-neutral-400',
  };
}

function Row({ row }: { row: MissionRow }) {
  const s = sign(row);
  const { Icon, label, className } = GLYPH[s];
  const status = missionStatusMeta(row);
  const [showWhy, setShowWhy] = useState(false);
  const title =
    row.pair && row.strategy_name
      ? `${row.pair} · ${row.strategy_name}`
      : row.strategy_name || row.pair || `#${row.id}`;

  return (
    <li>
      <Link
        to="/actions/$actionId"
        params={{ actionId: String(row.id) }}
        className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
        title={`Mission #${row.id}${row.strategy_name ? ` — ${row.strategy_name}` : ''}`}
      >
        {s === 'working' ? (
          <span className={`size-2 shrink-0 rounded-full ${status.dotClass}`} aria-label={status.label} />
        ) : (
          <Icon className={`h-3.5 w-3.5 shrink-0 ${className}`} aria-label={label} />
        )}
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${status.badgeClass}`}>
          {status.label}
        </span>
        {row.frozen_why && (
          <button
            onClick={(e) => {
              e.preventDefault();
              setShowWhy((v) => !v);
            }}
            className="flex shrink-0 items-center gap-1 text-xs text-sky-600 dark:text-sky-400"
          >
            <Snowflake className="h-3.5 w-3.5" aria-label="Frozen" />
          </button>
        )}
        {row.asks_user && <CircleHelp className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="A block asks you" data-testid="asks-user-mark" />}
      </Link>
      {row.frozen_why && showWhy && <p className="px-3 pb-1 text-xs text-neutral-500">{row.frozen_why}</p>}
    </li>
  );
}

// The sector's missions in the sidebar (9.2a B2, plan §3): sign, id, frozen
// mark with `why` a click away, each linking to the mission screen. No cap.
export default function MissionList() {
  // 9.1b P4: the rendered shell writes the old store, and nothing in the
  // rendered shell writes the module singleton, so rows read the store.
  const activeId = useSectorStore((s) => s.activeSectorId);

  const missions = useQuery({
    queryKey: ['missions', activeId],
    queryFn: async () => {
      return ((await client.request(`/sectors/${activeId}/missions`)) as MissionRow[]) ?? [];
    },
    enabled: activeId !== null,
  });

  if (activeId === null) return null;

  const rows = missions.data;

  return (
    <section className="border-t border-neutral-200 dark:border-neutral-800">
      <h2 className="px-3 pt-3 text-[11px] font-medium uppercase tracking-wide text-neutral-500">Missions</h2>
      {missions.isLoading ? (
        <p className="px-3 py-2 text-xs text-neutral-500">Loading missions…</p>
      ) : missions.error ? (
        <p className="px-3 py-2 text-xs text-red-600">
          {missions.error instanceof ApiError ? (missions.error.detail ?? missions.error.message) : 'The mission read failed.'}
        </p>
      ) : !rows || rows.length === 0 ? (
        <p className="px-3 py-2 text-xs text-neutral-500">No actions yet.</p>
      ) : (
        <ul className="flex flex-col gap-0.5 p-3">
          {rows.map((r) => (
            <Row key={r.id} row={r} />
          ))}
        </ul>
      )}
    </section>
  );
}
