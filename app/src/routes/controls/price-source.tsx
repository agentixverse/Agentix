import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { client } from '../../api/client'
import { useApiError } from '../../api/use-api-error'
import { isChoice, noneText, putBody } from '../../controls/price-source'

export const Route = createFileRoute('/controls/price-source')({ component: PriceSource })

// The price-source screen (9.3 C6): prices come from your price source
// (docs/reference/laws/valuation.mdx:34 rule 4). The choices are releases whose
// capabilities include quotes; choosing one posts `PUT /price_source`
// `{ thread }` (setting it writes no journal — valuation.ts:47-51). A 409 from
// the host is the row's text, shown verbatim.
function PriceSource() {
  const queryClient = useQueryClient()
  const apiError = useApiError()
  const [thread, setThread] = useState('')

  const source = useQuery({
    queryKey: ['price_source'],
    queryFn: async () => (await client.request('/price_source')) as { thread: string | null },
  })
  const threads = useQuery({
    queryKey: ['threads'],
    queryFn: async () =>
      (await client.request('/threads')) as { name: string; capabilities?: { market_data?: { quotes?: boolean } } }[],
  })

  const choose = useMutation({
    mutationFn: (name: string) => client.request('/price_source', { method: 'PUT', body: putBody(name) }),
    onSuccess: () => {
      apiError.clear()
      setThread('')
      void queryClient.invalidateQueries({ queryKey: ['price_source'] })
    },
    onError: apiError.set,
  })

  const current = source.data?.thread ?? null
  const choices = (threads.data ?? []).filter(isChoice)

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Price source</h1>
      <p className="text-sm text-neutral-500">{current ? `Prices come from ${current}.` : `${noneText()} Nothing is priced in USD until one is.`}</p>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (thread.trim()) choose.mutate(thread.trim())
        }}
      >
        <select
          value={thread}
          onChange={(e) => setThread(e.target.value)}
          className="flex-1 rounded-md border border-neutral-300 px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
        >
          <option value="">Choose a thread</option>
          {choices.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={choose.isPending || !thread}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900"
        >
          Choose
        </button>
      </form>
      {apiError.value && <p className="text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </main>
  )
}
