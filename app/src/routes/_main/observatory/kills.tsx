import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSectorStore } from '@/stores/sector-store'
import { client } from '@/api/client'
import { useApiError } from '@/api/use-api-error'
import { ShieldOff } from 'lucide-react'
import { Button } from '@/components/atoms/button'
import { EmptyState } from '@/components/molecules/empty-state'
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from '@/components/molecules/page-header'
import { cn } from '@/utils'
import { PRESSES, canLift, conditionLine, confirmedPress, liftBody, pressBody, scopeName, type KillRow, type PendingPress } from '@/controls/kills'

export const Route = createFileRoute('/_main/observatory/kills')({ component: Kills })

const LEVEL_LABELS: Record<string, { label: string; detail: string }> = {
  reduce: { label: 'Drain', detail: 'No new entries, exits run' },
  freeze: { label: 'Freeze', detail: 'Hold everything as-is' },
  flatten: { label: 'Liquidate', detail: 'Sell all positions flat' },
}

// The kill screen (9.3 C3): every standing kill in the active sector — who
// raised it, what it covers, why — with a lift button only where you are the
// declared lifter (rule 4). Press raises `pressed` (rule 6); lift ends one
// kill only (rule 3); every raise and lift is on the record (rule 10).
// `flatten` closes positions through `exitScope` (money path): it posts only
// after the confirm step names the scope (kill-switch.mdx:42).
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

function Kills() {
  const sectorId = useSectorStore((s) => s.activeSectorId)
  const kills = useQuery({
    queryKey: ['kills', sectorId],
    queryFn: async () => (await client.request(`/sectors/${sectorId}/kills`)) as KillRow[],
    enabled: sectorId !== null,
  })

  if (sectorId === null) {
    return (
      <main className={PAGE_CONTAINER}>
        <p className="text-sm text-muted-foreground">Choose a sector first.</p>
      </main>
    )
  }

  return (
    <main className={PAGE_CONTAINER} data-testid="kills-page">
      <PageHeader
        title="Kill switch"
        subtitle="Stop trading in a sector or an orb. Every press and lift is on the record."
      />
      <div className="grid max-w-3xl gap-6">
      {kills.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading kills…</p>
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
    </main>
  )
}
