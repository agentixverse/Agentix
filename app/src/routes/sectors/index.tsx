import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useSectors, type Sector } from '../../sectors'
import { ApiError, client } from '../../api/client'
import { useApiError } from '../../api/use-api-error'

export const Route = createFileRoute('/sectors/')({ component: Sectors })

// The sector screens (9.1 A5, plan §3): rename (PATCH /sectors/:id) and archive
// (POST /sectors/:id/archive). Create lives in the sidebar's modal — one create
// path, not two. Refusals show the server's sentence verbatim: the host answers
// for the dweller's own question, never a generic headline.
function Row({ sector }: { sector: Sector }) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(sector.name)
  const [renaming, setRenaming] = useState(false)
  const apiError = useApiError()

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['sectors'] })
  }

  const rename = useMutation({
    mutationFn: () => client.request(`/sectors/${sector.id}`, { method: 'PATCH', body: { name: name.trim() } }),
    onSuccess: () => {
      setRenaming(false)
      invalidate()
    },
    onError: apiError.set,
  })

  const archive = useMutation({
    mutationFn: () => client.request(`/sectors/${sector.id}/archive`, { method: 'POST' }),
    onSuccess: invalidate,
    onError: apiError.set,
  })

  return (
    <li className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex items-center justify-between">
        <div>
          <p className="font-medium">{sector.name}</p>
          <p className="text-xs text-neutral-500">
            {sector.mode}
            {sector.state === 'archived' ? ' · archived' : ''}
          </p>
        </div>
        {sector.state === 'active' && (
          <div className="flex gap-2">
            <button onClick={() => setRenaming((r) => !r)} className="text-sm text-neutral-500 hover:underline">
              Rename
            </button>
            <button onClick={() => archive.mutate()} className="text-sm text-red-600 hover:underline">
              Archive
            </button>
          </div>
        )}
      </div>
      {renaming && (
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) rename.mutate()
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="flex-1 rounded-md border border-neutral-300 px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
          <button type="submit" className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900">
            Save
          </button>
        </form>
      )}
      {apiError.value && <p className="mt-2 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </li>
  )
}

function Sectors() {
  const { data: sectors, isLoading, error } = useSectors()
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Sectors</h1>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
        Rename a sector, or archive it once its orbs are archived. Nothing is deleted;
        the record stays readable.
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
            <Row key={s.id} sector={s} />
          ))}
        </ul>
      )}
    </main>
  )
}
