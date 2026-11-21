/**
 * Orb-page hooks against recorded responses (9.2d): balances read the
 * venue's statement, open missions are the live|closing ones on this orb
 * (what blocks the archive, state-machine.mdx Orb), the kills are the
 * sector's standing kills (the orb page filters to its own ones), and the
 * buttons (connect / archive / flatten / attach / detach) post to the
 * routes that already exist.
 */
import { describe, expect, test } from 'bun:test'

const map = new Map<string, string>()
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  },
})

type Call = { method: string; url: string; body?: unknown }

function fakeFetch(routes: Record<string, { status?: number; body: unknown }>, calls: Call[]) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ method, url: String(url), body: (init?.body ? JSON.parse(init.body as string) : undefined) ?? null })
    const key = `${method} ${String(url)}`
    const hit = routes[key]
    if (!hit) return new Response(JSON.stringify({ error: `no such route: ${key}` }), { status: 404 })
    return new Response(JSON.stringify(hit.body), {
      status: hit.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
}

const ORIG_FETCH = globalThis.fetch
function restore() {
  globalThis.fetch = ORIG_FETCH
}

describe('orb hooks (9.2d)', () => {
  test('balances read the venue statement at GET /orbs/:id/balances', async () => {
    const calls: Call[] = []
    fakeFetch({ 'GET /orbs/3/balances': { body: { as_of: 1, balances: [{ amount: '100', asset: 'paper:USD', decimals: 0 }] } } }, calls)
    const { orbBalancesQueryFn } = await import('@/api/hooks/use-orbs')
    const out = await orbBalancesQueryFn(3)
    restore()
    expect(out.balances).toHaveLength(1)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /orbs/3/balances'])
  })

  test('open missions are the live|closing ones on this orb', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /missions?state=live': {
          body: [
            { id: 1, sector_id: 7, orb_id: 3, state: 'live' },
            { id: 2, sector_id: 7, orb_id: 9, state: 'live' },
          ],
        },
        'GET /missions?state=closing': { body: [{ id: 4, sector_id: 7, orb_id: 3, state: 'closing' }] },
      },
      calls,
    )
    const { orbOpenMissionsQueryFn } = await import('@/api/hooks/use-orbs')
    const out = await orbOpenMissionsQueryFn(3)
    restore()
    expect(out.map((m) => m.id)).toEqual([1, 4])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /missions?state=live', 'GET /missions?state=closing'])
  })

  test('the kills read GET /sectors/:id/kills verbatim', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /sectors/7/kills': {
          body: [{ id: 'k1', reason: 'pressed', scope: { kind: 'orb', id: 3 }, level: 'flatten', why: 'archive this orb', by: 'user' }],
        },
      },
      calls,
    )
    const { sectorKillsQueryFn } = await import('@/api/hooks/use-orbs')
    const out = await sectorKillsQueryFn(7)
    restore()
    expect(out).toHaveLength(1)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors/7/kills'])
  })

  test('connect asks the host again at POST /orbs/:id/connect with no body', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /orbs/3/connect': { body: {} } }, calls)
    const { connectOrbRequest } = await import('@/api/hooks/use-orbs')
    await connectOrbRequest(3)
    restore()
    expect(calls).toEqual([{ method: 'POST', url: '/orbs/3/connect', body: null }])
  })

  test('archive POSTs /orbs/:id/archive with no body', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /orbs/3/archive': { body: {} } }, calls)
    const { archiveOrbRequest } = await import('@/api/hooks/use-orbs')
    await archiveOrbRequest(3)
    restore()
    expect(calls).toEqual([{ method: 'POST', url: '/orbs/3/archive', body: null }])
  })

  test('close them first flattens the orb once per open mission', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /sectors/7/kill': { body: { ok: true } } }, calls)
    const { flattenOrbRequest } = await import('@/api/hooks/use-orbs')
    await flattenOrbRequest(7, 3)
    restore()
    expect(calls).toEqual([
      { method: 'POST', url: '/sectors/7/kill', body: { scope: { kind: 'orb', id: 3 }, level: 'flatten', why: 'archive this orb' } },
    ])
  })

  test('attach POSTs the registry name; detach DELETEs the attachment id', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /orbs/3/threads': { body: {} }, 'DELETE /orbs/3/threads/5': { body: {} } }, calls)
    const { attachThreadRequest, detachThreadRequest } = await import('@/api/hooks/use-orbs')
    await attachThreadRequest(3, 'dex')
    await detachThreadRequest(3, 5)
    restore()
    expect(calls).toEqual([
      { method: 'POST', url: '/orbs/3/threads', body: { thread: 'dex' } },
      { method: 'DELETE', url: '/orbs/3/threads/5', body: null },
    ])
  })
})
