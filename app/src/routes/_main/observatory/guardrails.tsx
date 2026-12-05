import { useEffect, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSectorStore } from '@/stores/sector-store'
import { client } from '@/api/client'
import { useApiError } from '@/api/use-api-error'
import { ShieldOff } from 'lucide-react'
import { Button } from '@/components/atoms/button'
import { Badge } from '@/components/atoms/badge'
import { Skeleton } from '@/components/atoms/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/atoms/tabs'
import { EmptyState } from '@/components/molecules/empty-state'
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from '@/components/molecules/page-header'
import { cn } from '@/utils'
import { KILL_LEVELS, PRESSES, canLift, conditionLine, confirmedPress, liftBody, pressBody, scopeName, type KillRow, type PendingPress } from '@/controls/kills'
import {
  POLICY_FIELDS,
  buildPolicyBody,
  buildTradespacePolicyBody,
  fieldText,
  policyThresholds,
  type Layer,
  type PolicyThreshold,
} from '@/controls/policy'

type GuardrailsTab = 'kills' | 'policy'
type GuardrailsSearch = { tab?: GuardrailsTab }

export const Route = createFileRoute('/_main/observatory/guardrails')({
  component: Guardrails,
  validateSearch: (search: Record<string, unknown>): GuardrailsSearch => ({
    tab: search.tab === 'policy' ? 'policy' : 'kills',
  }),
})

const LEVEL_LABELS = KILL_LEVELS

type Scope = { kind: string; id?: number; hash?: string }

function Row({ kill, sectorId }: { kill: KillRow; sectorId: number }) {
  const queryClient = useQueryClient()
  const apiError = useApiError()
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['kills', sectorId] })
    void queryClient.invalidateQueries({ queryKey: ['sector-kills', sectorId] })
  }

  const lift = useMutation({
    mutationFn: () => client.request(`/sectors/${sectorId}/lift`, { method: 'POST', body: liftBody(kill.id) }),
    onSuccess: () => {
      apiError.clear()
      refresh()
    },
    // A 409 from the host is the row's text, not a second attempt (plan §3).
    onError: apiError.set,
  })

  return (
    <li className={PAGE_CARD}>
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm">
          <p className="font-medium">
            {kill.reason} · {LEVEL_LABELS[kill.level]?.label ?? kill.level}
          </p>
          <p className="text-xs text-muted-foreground">
            {kill.scope.kind}
            {kill.scope.id !== undefined ? ` ${kill.scope.id}` : kill.scope.hash ? ` ${kill.scope.hash}` : ''} · by{' '}
            {kill.by}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{kill.why}</p>
          {kill.lifter === 'condition' && <p className="mt-1 text-xs text-muted-foreground">{conditionLine(kill)}</p>}
        </div>
        {canLift(kill) && (
          <Button size="sm" variant="outline" onClick={() => lift.mutate()} disabled={lift.isPending}>
            Lift
          </Button>
        )}
      </div>
      {apiError.value && <p className="mt-2 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </li>
  )
}

function Press({ sectorId }: { sectorId: number }) {
  const queryClient = useQueryClient()
  const apiError = useApiError()
  const [level, setLevel] = useState('reduce')
  const [scopeKind, setScopeKind] = useState<'sector' | 'orb'>('sector')
  const [orbId, setOrbId] = useState('')
  const [why, setWhy] = useState('')
  const [pending, setPending] = useState<PendingPress | null>(null)

  // A sector switch keeps the form but clears orb selection and confirm: a stale prompt or foreign orb must never post.
  useEffect(() => {
    setPending(null)
    setOrbId('')
  }, [sectorId])

  const orbs = useQuery({
    queryKey: ['kills', 'orbs', sectorId],
    queryFn: async () => (await client.request(`/sectors/${sectorId}/orbs`)) as { id: number; name: string }[],
  })

  const press = useMutation({
    mutationFn: (body: { scope: unknown; level: string; why: string }) => client.request(`/sectors/${sectorId}/kill`, { method: 'POST', body }),
    onSuccess: () => {
      apiError.clear()
      setWhy('')
      setPending(null)
      void queryClient.invalidateQueries({ queryKey: ['kills', sectorId] })
      void queryClient.invalidateQueries({ queryKey: ['sector-kills', sectorId] })
    },
    onError: apiError.set,
  })

  const pressButton = PRESSES.find((p) => p.level === level)
  const canSend = why.trim().length > 0 && (scopeKind !== 'orb' || orbId !== '')
  const currentScope: Scope = scopeKind === 'sector' ? { kind: 'sector', id: sectorId } : { kind: 'orb', id: Number(orbId) }
  const edit = () => setPending(null) // fields changed: the old confirm is stale
  const send = () => {
    if (!canSend || !pressButton?.wired) return
    if (level === 'flatten') {
      setPending({ scope: currentScope, level, why }) // nothing posts until the confirm step
      return
    }
    press.mutate(pressBody(currentScope, level, why))
  }
  const confirm = () => {
    const body = confirmedPress(pending, true)
    if (body) press.mutate(body)
  }

  return (
    <section className={PAGE_CARD}>
      <h2 className="font-outfit text-lg font-semibold tracking-tight">Press</h2>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-3 text-sm">
          <span className="pt-2 text-muted-foreground">Level</span>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Kill level">
          {PRESSES.map((p) => (
            <button
              key={p.level}
              type="button"
              onClick={() => {
                setLevel(p.level)
                edit()
              }}
              disabled={!p.wired}
              role="radio"
              aria-checked={level === p.level}
              className={cn(
                'cursor-pointer rounded-xl px-3 py-2 text-left ring-1 ring-inset transition-[box-shadow,background-color] duration-150 disabled:cursor-not-allowed disabled:opacity-40',
                level === p.level
                  ? 'bg-primary/10 text-foreground ring-primary/60'
                  : 'bg-background ring-border hover:ring-foreground/25',
              )}
            >
              <span className="block font-medium">{LEVEL_LABELS[p.level]?.label ?? p.level}</span>
              <span className="block text-xs text-muted-foreground">{LEVEL_LABELS[p.level]?.detail}</span>
            </button>
          ))}
          </div>
        </div>
        <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-3 text-sm">
          <span className="text-muted-foreground">Scope</span>
          <div className="flex flex-wrap items-center gap-2">
          <select
            value={scopeKind}
            onChange={(e) => {
              setScopeKind(e.target.value as 'sector' | 'orb')
              edit()
            }}
            className="rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
          >
            <option value="sector">this sector</option>
            <option value="orb">an orb</option>
          </select>
          {scopeKind === 'orb' && (
            <select
              value={orbId}
              onChange={(e) => {
                setOrbId(e.target.value)
                edit()
              }}
              className="rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
            >
              <option value="">Choose an orb</option>
              {(orbs.data ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
          </div>
        </div>
        <label className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-3 text-sm">
          <span className="text-muted-foreground">Why</span>
          <input
            value={why}
            onChange={(e) => {
              setWhy(e.target.value)
              edit()
            }}
            placeholder="name it for the record"
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
          />
        </label>
        <div>
          <Button type="submit" variant="destructive" disabled={!canSend || !pressButton?.wired || press.isPending}>
            Press {LEVEL_LABELS[level]?.label ?? level}
          </Button>
        </div>
      </form>
      {pending && (
        <div className="mt-4 rounded-xl bg-destructive/10 p-4 ring-1 ring-inset ring-destructive/40">
          <h3 className="font-medium">Liquidate {scopeName(pending, (orbs.data ?? []).find((o) => o.id === pending.scope.id)?.name)}?</h3>
          <p className="mt-1 text-sm">Every position in {scopeName(pending, (orbs.data ?? []).find((o) => o.id === pending.scope.id)?.name)} is sold at market now. Under Liquidate, everything in scope is closed until it is flat (docs/reference/laws/kill-switch.mdx:42), and it stands: the sweep closes whatever is still open in its scope on each pass (:44). A crash or a freeze only delays it (:44).</p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="destructive" onClick={confirm} disabled={press.isPending}>
              Liquidate now
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {apiError.value && <p className="mt-2 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
    </section>
  )
}

function KillsPanel() {
  const sectorId = useSectorStore((s) => s.activeSectorId)
  const kills = useQuery({
    queryKey: ['kills', sectorId],
    queryFn: async () => (await client.request(`/sectors/${sectorId}/kills`)) as KillRow[],
    enabled: sectorId !== null,
  })

  if (sectorId === null) {
    return <p className="text-sm text-muted-foreground">Choose a sector first.</p>
  }

  return (
    <div className="grid max-w-3xl gap-6" data-testid="kills-page">
      {kills.isLoading ? (
        <div className={PAGE_CARD} data-testid="kills-skeleton">
          <div className="space-y-3">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full max-w-md" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        </div>
      ) : (kills.data ?? []).length === 0 ? (
        <div className={PAGE_CARD}>
          <EmptyState icon={ShieldOff} title="Nothing standing." description="No kill is raised in this sector." />
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {(kills.data ?? []).map((k) => (
            <Row key={k.id} kill={k} sectorId={sectorId} />
          ))}
        </ul>
      )}
      <Press sectorId={sectorId} />
      {kills.error && (
        <p className="text-xs text-red-600">
          {((kills.error as { detail?: string })?.detail ?? (kills.error as Error).message) || ''}
        </p>
      )}
    </div>
  )
}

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

function PolicyPanel() {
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
    <div className="grid max-w-3xl gap-6" data-testid="policy-page">
      {tradespace.isLoading ? (
        <section className={PAGE_CARD} data-testid="tradespace-policy-skeleton">
          <Skeleton className="h-5 w-40" />
          <div className="mt-4 space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_12rem] items-center gap-3">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-9 w-full rounded-md" />
              </div>
            ))}
          </div>
        </section>
      ) : (
        tradespace.data !== undefined && <TradespaceForm policy={tradespace.data} />
      )}
      {sectorId === null ? (
        <p className="text-sm text-muted-foreground">Choose a sector to edit sector and orb policies.</p>
      ) : (
        <>
          {sector.isLoading ? (
            <section className={PAGE_CARD} data-testid="sector-policy-skeleton">
              <Skeleton className="h-5 w-32" />
              <div className="mt-4 space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="grid grid-cols-[minmax(0,1fr)_12rem] items-center gap-3">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-9 w-full rounded-md" />
                  </div>
                ))}
              </div>
            </section>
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
  )
}

function Guardrails() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const sectorId = useSectorStore((s) => s.activeSectorId)
  const activeTab: GuardrailsTab = search.tab ?? 'kills'

  // Live standing count for the Kill switch badge (shares the ['kills', sectorId] cache with the panel).
  const kills = useQuery({
    queryKey: ['kills', sectorId],
    queryFn: async () => (await client.request(`/sectors/${sectorId}/kills`)) as KillRow[],
    enabled: sectorId !== null,
  })
  const liveCount = kills.data?.length ?? 0

  return (
    <main className={PAGE_CONTAINER}>
      <PageHeader
        title="Guardrails"
        subtitle="Emergency stops and risk limits for your tradespace, sectors, and orbs."
      />
      <Tabs value={activeTab} onValueChange={(v) => void navigate({ search: { tab: v as GuardrailsTab } })} className="flex flex-col gap-4">
        <TabsList className="w-fit">
          <TabsTrigger value="kills">
            Kill switch
            {liveCount > 0 && <Badge>{liveCount}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="policy">Policy</TabsTrigger>
        </TabsList>
        <TabsContent value="kills" className="mt-0">
          <KillsPanel />
        </TabsContent>
        <TabsContent value="policy" className="mt-0">
          <PolicyPanel />
        </TabsContent>
      </Tabs>
    </main>
  )
}
