import { useEffect, useState } from 'react'
import { KILL_LEVELS } from '@/controls/kills'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSectorStore } from '@/stores/sector-store'
import { client } from '@/api/client'
import { useApiError } from '@/api/use-api-error'
import { Button } from '@/components/atoms/button'
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from '@/components/molecules/page-header'
import {
  OFFLINE_SENTENCE,
  POLICY_FIELDS,
  buildPolicyBody,
  buildTradespacePolicyBody,
  fieldText,
  policyThresholds,
  type Layer,
  type PolicyThreshold,
} from '@/controls/policy'

export const Route = createFileRoute('/_main/observatory/policy')({ component: Policy })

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
      if (layer === 'sector') {
        void queryClient.invalidateQueries({ queryKey: ['sectors'] })
      }
    },
    onError: apiError.set,
  })

  return (
    <section className={PAGE_CARD}>
      <h2 className="font-outfit text-lg font-semibold tracking-tight">{title}</h2>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate()
        }}
      >
        {fields.map((field) => (
          <label key={field.key} className="grid grid-cols-[minmax(0,1fr)_12rem] items-center gap-3 text-sm">
            <span className="text-muted-foreground">
              {field.label}
            </span>
            {field.kind === 'usd' ? (
              <div className="relative w-full">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                  $
                </span>
                <input
                  value={values[field.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
                  placeholder="e.g. 500"
                  inputMode="decimal"
                  className="w-full rounded-md border border-input bg-background pl-6 pr-2.5 py-1.5 text-sm"
                />
              </div>
            ) : (
              <input
                value={values[field.key] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
              />
            )}
          </label>
        ))}
        <div>
          <Button type="submit" size="sm" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
      {apiError.value && <p className="mt-2 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </section>
  )
}

function TradespaceForm({ policy }: { policy: Policy }) {
  const queryClient = useQueryClient()
  const apiError = useApiError()
  const [maxAtRisk, setMaxAtRisk] = useState(() => fieldText(policy, 'max_at_risk_usd'))
  const [thresholds, setThresholds] = useState<PolicyThreshold[]>(() => policyThresholds(policy))

  useEffect(() => {
    setMaxAtRisk(fieldText(policy, 'max_at_risk_usd'))
    setThresholds(policyThresholds(policy))
  }, [policy])

  const save = useMutation({
    mutationFn: () =>
      client.request('/tradespace/policy', {
        method: 'PUT',
        body: buildTradespacePolicyBody(policy, maxAtRisk, thresholds),
      }),
    onSuccess: () => {
      apiError.clear()
      void queryClient.invalidateQueries({ queryKey: ['policy', 'tradespace'] })
    },
    onError: apiError.set,
  })

  return (
    <section
      data-testid="tradespace-policy-section"
      className={PAGE_CARD}
    >
      <h2 className="font-outfit text-lg font-semibold tracking-tight">Tradespace policy</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Applies across every live sector. Paper sectors do not count against tradespace limits.
      </p>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate()
        }}
      >
        <label className="grid grid-cols-[minmax(0,1fr)_12rem] items-center gap-3 text-sm">
          <span className="text-muted-foreground">Max at risk (USD)</span>
          <div className="relative w-full">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
              $
            </span>
            <input
              data-testid="tradespace-max-at-risk"
              value={maxAtRisk}
              onChange={(e) => setMaxAtRisk(e.target.value)}
              placeholder="e.g. 5000"
              inputMode="decimal"
              className="w-full rounded-md border border-input bg-background pl-6 pr-2.5 py-1.5 text-sm"
            />
          </div>
        </label>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">Thresholds</span>
            <button
              type="button"
              data-testid="tradespace-add-threshold"
              onClick={() => setThresholds((prev) => [...prev, { id: '', code: '', effect: 'reduce' }])}
              className="rounded-md border border-input px-2 py-1 text-xs "
            >
              Add threshold
            </button>
          </div>
          {thresholds.map((t, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-xs">
              <input
                value={t.id}
                placeholder="id"
                onChange={(e) =>
                  setThresholds((prev) => prev.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)))
                }
                className="w-28 rounded-md border border-input px-2 py-1  bg-background"
              />
              <input
                value={t.code}
                placeholder="CEL expression"
                onChange={(e) =>
                  setThresholds((prev) => prev.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))
                }
                className="min-w-40 flex-1 rounded-md border border-input px-2 py-1 font-mono  bg-background"
              />
              <select
                value={t.effect}
                onChange={(e) =>
                  setThresholds((prev) =>
                    prev.map((x, j) => (j === i ? { ...x, effect: e.target.value as 'reduce' | 'flatten' } : x)),
                  )
                }
                className="rounded-md border border-input px-2 py-1  bg-background"
              >
                <option value="reduce">{KILL_LEVELS.reduce.label}</option>
                <option value="flatten">{KILL_LEVELS.flatten.label}</option>
              </select>
              <button
                type="button"
                onClick={() => setThresholds((prev) => prev.filter((_, j) => j !== i))}
                className="rounded-md border border-input px-2 py-1 text-red-600 "
              >
                Remove
              </button>
            </div>
          ))}
        </div>
        <div>
          <Button type="submit" size="sm" data-testid="tradespace-policy-save" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
      {apiError.value && <p className="mt-2 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </section>
  )
}

function Policy() {
  const sectorId = useSectorStore((s) => s.activeSectorId)
  const [orbId, setOrbId] = useState<number | null>(null)

  useEffect(() => {
    setOrbId(null)
  }, [sectorId])

  const tradespace = useQuery({
    queryKey: ['policy', 'tradespace'],
    queryFn: async () => (await client.request('/tradespace/policy')) as Policy,
  })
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

  return (
    <main className={PAGE_CONTAINER} data-testid="policy-page">
      <PageHeader
        title="Policy"
        subtitle={OFFLINE_SENTENCE}
      />
      <div className="grid max-w-3xl gap-6">
      {tradespace.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading tradespace policy…</p>
      ) : (
        tradespace.data !== undefined && <TradespaceForm policy={tradespace.data} />
      )}
      {sectorId === null ? (
        <p className="text-sm text-muted-foreground">Choose a sector to edit sector and orb policies.</p>
      ) : (
        <>
          {sector.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading sector policy…</p>
          ) : (
            sector.data?.policy !== undefined && (
              <Form layer="sector" title="Sector policy" policy={sector.data.policy} path={`/sectors/${sectorId}/policy`} />
            )
          )}
      <section className={PAGE_CARD}>
        <h2 className="font-outfit text-lg font-semibold tracking-tight">Orb policy</h2>
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_12rem] items-center gap-3 text-sm">
          <span className="text-muted-foreground">Orb</span>
          <select
            value={orbId ?? ''}
            onChange={(e) => setOrbId(e.target.value ? Number(e.target.value) : null)}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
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
        </>
      )}
      {tradespace.error && (
        <p className="text-xs text-red-600">
          {(tradespace.error as { detail?: string; message?: string })?.detail ??
            (tradespace.error as Error).message}
        </p>
      )}
      </div>
    </main>
  )
}
