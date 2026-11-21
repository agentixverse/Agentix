import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, client } from '../../../api/client'
import { useApiError } from '../../../api/use-api-error'

export const Route = createFileRoute('/sectors/$id/orbs')({ component: Orbs })

// The orb list and form (9.1 A5, plan §3): GET /sectors/:id/orbs lists the
// sector's orbs; POST /orbs creates one, which returns the orb in state
// `created` (orb.mdx:53: created → connected → archived). A paper orb needs its
// starting money — the host refuses one without it, and the refusal is shown
// verbatim. The orb's own page is 9.2d.
type Orb = {
  id: number
  sector_id: number
  name: string
  network: string
  state: string
}

function Orbs() {
  const { id: sectorId } = Route.useParams()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('100000000000')
  const apiError = useApiError()

  const orbs = useQuery({
    queryKey: ['orbs', sectorId],
    queryFn: async () => {
      return (await client.request(`/sectors/${Number(sectorId)}/orbs`)) as Orb[]
    },
  })

  const create = useMutation({
    mutationFn: async () => {
      const out = await client.request('/orbs', {
        method: 'POST',
        body: {
          command_id: crypto.randomUUID(),
          sector_id: Number(sectorId),
          name: name.trim(),
          network: 'paper-net',
          starting: [{ amount: amount.trim(), asset: 'paper:usdc', decimals: 6 }],
        },
      })
      return out as Orb
    },
    onSuccess: () => {
      setName('')
      void queryClient.invalidateQueries({ queryKey: ['orbs', sectorId] })
    },
    onError: apiError.set,
  })

  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Orbs</h1>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">An orb holds its money and its threads.</p>

      <form
        className="mt-6 rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) create.mutate()
        }}
      >
        <h2 className="text-sm font-semibold">New orb</h2>
        <label className="mt-3 block text-xs text-neutral-600 dark:text-neutral-400">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>
        <label className="mt-3 block text-xs text-neutral-600 dark:text-neutral-400">
          Starting amount (paper:usdc, smallest units)
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="numeric"
            className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>
        <button
          type="submit"
          disabled={create.isPending}
          className="mt-4 rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900"
        >
          {create.isPending ? 'Creating…' : 'Create orb'}
        </button>
        {apiError.value && <p className="mt-3 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
      </form>

      {orbs.isLoading ? (
        <p className="mt-8 text-sm text-neutral-500">Loading orbs…</p>
      ) : orbs.error ? (
        <p className="mt-8 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {orbs.error instanceof ApiError ? (orbs.error.detail ?? orbs.error.message) : 'The orb read failed.'}
        </p>
      ) : !orbs.data || orbs.data.length === 0 ? (
        <p className="mt-8 rounded-md border border-dashed border-neutral-300 p-6 text-sm text-neutral-500 dark:border-neutral-700">
          No orbs in this sector yet.
        </p>
      ) : (
        <ul className="mt-8 flex flex-col gap-2">
          {orbs.data.map((o) => (
            <li key={o.id} className="flex items-center justify-between rounded-lg border border-neutral-200 bg-white px-4 py-3 dark:border-neutral-800 dark:bg-neutral-900">
              <span className="font-medium">{o.name}</span>
              <span className="text-xs text-neutral-500">
                {o.network} · {o.state}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
