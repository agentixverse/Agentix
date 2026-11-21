import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useActiveSector } from '../../sectors/selection'
import { client } from '../../api/client'
import { useApiError } from '../../api/use-api-error'
import { OFFLINE_SENTENCE, POLICY_FIELDS, buildPolicyBody, fieldText, type Layer } from '../../controls/policy'

export const Route = createFileRoute('/controls/policy')({ component: Policy })

// The policy screen (9.3 C2): one form per layer the GET returns (plan Q1) —
// the active sector's policy, and, for a chosen orb, its policy. Save PUTs
// the loaded policy plus the edit (functions in src/controls/policy, never partial).
// Refusals show the server's sentence verbatim.
type Policy = Record<string, unknown>

function Form({
  layer,
  title,
  policy,
  path,
}: {
  layer: Layer
  title: string
  policy: Policy
  path: string
}) {
  const queryClient = useQueryClient()
  const apiError = useApiError()
  const fields = POLICY_FIELDS[layer]
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const f of fields) initial[f.key] = fieldText(policy, f.key)
    return initial
  })

  useEffect(() => {
    const initial: Record<string, string> = {}
    for (const f of fields) initial[f.key] = fieldText(policy, f.key)
    setValues(initial)
  }, [policy])

  const save = useMutation({
    mutationFn: () => client.request(path, { method: 'PUT', body: buildPolicyBody(policy, values, fields) }),
    onSuccess: () => {
      apiError.clear()
      void queryClient.invalidateQueries({ queryKey: ['policy'] })
    },
    onError: apiError.set,
  })

  return (
    <section className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="font-medium">{title}</h2>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate()
        }}
      >
        {fields.map((field) => (
          <label key={field.key} className="flex items-center justify-between gap-3 text-sm">
            <span className="text-neutral-500">
              {field.label} <span className="text-xs">{field.mark}</span>
            </span>
            <input
              value={values[field.key] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
              className="w-48 rounded-md border border-neutral-300 px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
            />
          </label>
        ))}
        <div>
          <button type="submit" className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900">
            Save
          </button>
        </div>
      </form>
      {apiError.value && <p className="mt-2 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </section>
  )
}

function Policy() {
  const sectorId = useActiveSector()
  const [orbId, setOrbId] = useState<number | null>(null)

  const sector = useQuery({
    queryKey: ['policy', 'sector', sectorId],
    queryFn: async () => (await client.request(`/sectors/${sectorId}`)) as { policy?: Policy },
    enabled: sectorId !== null,
  })
  const orbs = useQuery({
    queryKey: ['policy', 'orbs', sectorId],
    queryFn: async () => (await client.request(`/sectors/${sectorId}/orbs`)) as { id: number; name: string }[],
    enabled: sectorId !== null,
  })
  const orb = useQuery({
    queryKey: ['policy', 'orb', orbId],
    queryFn: async () => (await client.request(`/orbs/${orbId}`)) as { policy?: Policy },
    enabled: orbId !== null,
  })

  if (sectorId === null) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <p className="text-sm text-neutral-500">Choose a sector first.</p>
      </main>
    )
  }

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Policy</h1>
      <p className="text-sm text-neutral-500">{OFFLINE_SENTENCE}</p>
      {sector.data?.policy !== undefined && (
        <Form layer="sector" title="Sector policy" policy={sector.data.policy} path={`/sectors/${sectorId}/policy`} />
      )}
      <section className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <h2 className="font-medium">Orb policy</h2>
        <div className="mt-2 flex items-center gap-2 text-sm">
          <span className="text-neutral-500">Orb</span>
          <select
            value={orbId ?? ''}
            onChange={(e) => setOrbId(e.target.value ? Number(e.target.value) : null)}
            className="rounded-md border border-neutral-300 px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          >
            <option value="">Choose an orb</option>
            {(orbs.data ?? []).map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>
      </section>
      {orbId !== null && orb.data?.policy !== undefined && (
        <Form layer="orb" title="Orb policy" policy={orb.data.policy} path={`/orbs/${orbId}/policy`} />
      )}
      {(sector.error || orbs.error || orb.error) && (
        <p className="text-xs text-red-600">
          {((sector.error ?? orbs.error ?? orb.error) as { detail?: string; message?: string })?.detail ??
            ((sector.error ?? orbs.error ?? orb.error) as Error).message}
        </p>
      )}
    </main>
  )
}
