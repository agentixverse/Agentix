import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { client } from '../../api/client'
import { useApiError } from '../../api/use-api-error'
import { canFlattenLater, canRevoke, confirmedRevoke, priceSentence, revokeBody, waitingLines, type PendingRevoke, type ReleaseRow } from '../../controls/threads'

export const Route = createFileRoute('/controls/threads')({ component: Threads })

// The threads screen (9.3 C5): the releases (`GET /threads`). A release in
// state `installed` or `superseded` can be revoked (state-machine.mdx:386-387);
// the button without `flatten` posts `{}`. A revoking release lists the orbs it
// waits on (Q5). The price source is read before and after a revoke (Q6, exact
// wording in controls/threads.ts). `flatten: true` closes positions through
// `exitScope` (revoking.ts:37) and posts only after the confirm step names the
// release (kill-switch.mdx:85, :89).
function Threads() {
  const queryClient = useQueryClient()
  const apiError = useApiError()
  // `before` travels through the mutation result into the sentence (Q6).
  const [sentence, setSentence] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingRevoke | null>(null)

  const threads = useQuery({
    queryKey: ['threads'],
    queryFn: async () => (await client.request('/threads')) as ReleaseRow[],
  })
  const source = useQuery({
    queryKey: ['price_source'],
    queryFn: async () => (await client.request('/price_source')) as { thread: string | null },
  })

  const revoke = useMutation({
    mutationFn: async ({ r, flatten }: { r: ReleaseRow; flatten: boolean }) => {
      const before = (source.data ?? {}).thread ?? null
      await client.request(`/threads/${r.hash}/revoke`, { method: 'POST', body: revokeBody(flatten) })
      return { name: r.name, before }
    },
    onSuccess: ({ name, before }) => {
      apiError.clear()
      setPending(null)
      void (async () => {
        const { thread: after } = (await client.request('/price_source')) as { thread: string | null }
        setSentence(priceSentence(before, after, name))
        await queryClient.invalidateQueries({ queryKey: ['threads'] })
        await queryClient.invalidateQueries({ queryKey: ['price_source'] })
      })()
    },
    onError: apiError.set,
  })

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Threads</h1>
      <p className="text-sm text-neutral-500">
        price source: {source.data?.thread ?? 'none'} — valuation needs one: nothing is priced in USD without it (
        valuation.ts:61).
      </p>
      {(threads.data ?? []).length === 0 ? (
        <p className="text-sm text-neutral-500">No releases.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {(threads.data ?? []).map((r) => (
            <li
              key={r.hash}
              className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="text-sm">
                  <p className="font-medium">
                    {r.name} {r.version}
                  </p>
                  <p className="text-xs text-neutral-500">{r.state}</p>
                  {r.state === 'revoking' &&
                    (waitingLines(r).length === 0 ? (
                      <p className="mt-1 text-xs text-neutral-500">Nothing it waits on — it can finish.</p>
                    ) : (
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {waitingLines(r).map((line) => (
                          <li key={line} className="text-xs text-neutral-500">
                            {line}
                          </li>
                        ))}
                      </ul>
                    ))}
                </div>
                {canRevoke(r) && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => revoke.mutate({ r, flatten: false })}
                      disabled={revoke.isPending}
                      className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900"
                    >
                      Revoke
                    </button>
                    <button
                      onClick={() => setPending({ hash: r.hash, name: r.name, version: r.version, later: false })}
                      className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700"
                    >
                      Revoke & flatten
                    </button>
                  </div>
                )}
                {canFlattenLater(r) && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => setPending({ hash: r.hash, name: r.name, version: r.version, later: true })}
                      className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700"
                    >
                      Flatten now
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {pending && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950">
          <h3 className="font-medium">{pending.later ? `Flatten ${pending.name} ${pending.version} now?` : `Revoke ${pending.name} ${pending.version} and flatten?`}</h3>
          <p className="mt-1 text-sm">
            It is final — a fixed version comes as a new release the user trusts (docs/reference/laws/kill-switch.mdx:85).
            Flatten closes everything on every orb running it now (:89 — Send `{'{ "flatten": true }'}` to close everything on those orbs now. Its sandbox stays up only to close, until nothing is open on any orb running it (:89).)
          </p>
          <div className="mt-3 flex gap-2">
            <button
              onClick={() => {
                const body = confirmedRevoke(pending, true)
                if (body) revoke.mutate({ r: { ...pending, state: 'installed' } as ReleaseRow, flatten: true })
              }}
              disabled={revoke.isPending}
              className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              Revoke and flatten now
            </button>
            <button
              onClick={() => setPending(null)}
              className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {sentence && (
        <p className="rounded-lg border border-neutral-200 bg-white p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          {sentence}
        </p>
      )}
      {apiError.value && <p className="text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </main>
  )
}
