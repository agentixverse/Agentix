import { createFileRoute } from '@tanstack/react-router'
import { useSectors } from '../sectors'
import { useActiveSector, setActiveSector } from '../sectors/selection'
import { ApiError } from '../api/client'

export const Route = createFileRoute('/')({ component: Index })

// The frame's own index (9.1 A4): the sector list with its empty state and the
// server's sentence on error. Create/rename/archive screens are A5's.
function Index() {
  const { data: sectors, isLoading, error } = useSectors()
  const activeId = useActiveSector()
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Sectors</h1>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
        A sector holds a set of orbs. Choose one to work in.
      </p>
      {isLoading ? (
        <p className="mt-8 text-sm text-neutral-500">Loading sectors…</p>
      ) : error ? (
        <p className="mt-8 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {error instanceof ApiError ? (error.detail ?? error.message) : 'The sector read failed.'}
        </p>
      ) : !sectors || sectors.length === 0 ? (
        <p className="mt-8 rounded-md border border-dashed border-neutral-300 p-6 text-sm text-neutral-500 dark:border-neutral-700">
          No sectors — create your first with "New sector" in the sidebar.
        </p>
      ) : (
        <ul className="mt-8 flex flex-col gap-2">
          {sectors.map((s) => (
            <li key={s.id}>
              <button
                onClick={() => setActiveSector(s.id)}
                className={`flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left ${
                  s.id === activeId
                    ? 'border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900'
                    : 'border-neutral-200 bg-white hover:bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900 dark:hover:bg-neutral-800'
                }`}
              >
                <span className="font-medium">{s.name}</span>
                <span className="text-xs opacity-70">
                  {s.mode}
                  {s.state === 'archived' ? ' · archived' : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
