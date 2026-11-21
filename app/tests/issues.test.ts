/**
 * `use-issues` against recorded responses (9.2c): the sidebar pins read
 * `GET /sectors/:id/issues?state=open`, the switcher mark reads
 * `GET /issues?state=open`, the issue screen reads `GET /issues/:id`, chat
 * writes `POST /issues/:id/chat` with ONLY `{ text }` (a button decides;
 * typing approves nothing), and the adjustments/money-settling buttons write
 * `POST /adjustments/:id/approve|reject`, `POST /issues/:id/dismiss`,
 * `POST /orbs/:id/accept_balances`, `POST /missions/:id/accept_position`,
 * `POST /orbs/:id/outside_care`, `POST /actions/:id/write_off`.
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
    calls.push({ method, url: String(url), body: init?.body ? JSON.parse(init.body as string) : undefined })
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

describe('use-issues (9.2c)', () => {
  test('the sidebar reads GET /sectors/:id/issues?state=open (app/screens.10)', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /sectors/1/issues?state=open': {
          body: [{ id: 3, sector_id: 1, orb_id: 2, mission_id: null, kind: 'unexplained_money', state: 'open', summary: 's', blocked: 'b', opened_at: 1, closed_at: null }],
        },
      },
      calls,
    )
    const { sectorIssuesQueryFn } = await import('@/api/hooks/use-issues')
    const all = await sectorIssuesQueryFn(1)
    restore()
    expect(all.map((i) => i.id)).toEqual([3])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors/1/issues?state=open'])
  })

  test('the cross-sector switcher reads GET /issues?state=open (app/screens.12)', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /issues?state=open': {
          body: [{ id: 3, sector_id: 2, orb_id: null, mission_id: null, kind: 'review', state: 'open', summary: 's', blocked: null, opened_at: 1, closed_at: null }],
        },
      },
      calls,
    )
    const { openIssuesQueryFn } = await import('@/api/hooks/use-issues')
    const all = await openIssuesQueryFn()
    restore()
    expect(all.map((i) => i.id)).toEqual([3])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /issues?state=open'])
  })

  test('the issue screen reads GET /issues/:id (laws/reconciliation.6)', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /issues/3': {
          body: {
            id: 3, sector_id: 1, orb_id: 2, mission_id: null, kind: 'unexplained_money', state: 'open', summary: 's', blocked: 'b', opened_at: 1, closed_at: null, held: [{ asset: 'paper:usdc', amount: '50', decimals: 6 }], action_ids: [],
            adjustments: [{ id: 9, kind: 'balance', asset: 'paper:usdc', decimals: 6, amount: '50', account: 'platform', explanation: 'funding line', state: 'proposed', created_at: 1 }],
            messages: [],
          },
        },
      },
      calls,
    )
    const { issueQueryFn } = await import('@/api/hooks/use-issues')
    const view = await issueQueryFn(3)
    restore()
    expect(view.id).toBe(3)
    expect(view.adjustments[0].state).toBe('proposed')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /issues/3'])
  })

  test('chat writes ONLY { text } — a button decides, typing approves nothing (laws/reconciliation.4)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /issues/3/chat': { status: 202, body: { seq: 12 } } }, calls)
    const { issueChatRequest } = await import('@/api/hooks/use-issues')
    await issueChatRequest(3, 'yes, post it')
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /issues/3/chat'])
    // The door's admit*(...) never runs: a chat can only say words
    expect(calls.map((c) => `${c.method} ${c.url}`).some((u) => /adjustment|approve|reject|accept|write_off/.test(u))).toBe(false)
    expect(calls[0].body).toEqual({ text: 'yes, post it' })
  })

  test('Approve posts the adjustment, Reject carries the reason (laws/reconciliation.4)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /adjustments/9/approve': { body: {} }, 'POST /adjustments/9/reject': { body: {} } }, calls)
    const hk = await import('@/api/hooks/use-issues')
    await hk.adjustmentApproveRequest(9)
    await hk.adjustmentRejectRequest(9, 'no')
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /adjustments/9/approve', 'POST /adjustments/9/reject'])
    expect(calls[1].body).toEqual({ note: 'no' })
  })

  test('Dismiss writes POST /issues/:id/dismiss (reviews only, screen decides)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /issues/4/dismiss': { body: {} } }, calls)
    const hk = await import('@/api/hooks/use-issues')
    await hk.issueDismissRequest(4)
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /issues/4/dismiss'])
  })

  test('the four settling buttons write their settle routes', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /orbs/2/accept_balances': { body: {} },
        'POST /missions/7/accept_position': { body: {} },
        'POST /orbs/2/outside_care': { body: {} },
        'POST /actions/a1/write_off': { body: {} },
      },
      calls,
    )
    const hk = await import('@/api/hooks/use-issues')
    await hk.acceptBalancesRequest(2)
    await hk.acceptPositionRequest(7)
    await hk.outsideCareRequest(2, ['paper:eth'])
    await hk.writeOffRequest('a1', 'never answered')
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /orbs/2/accept_balances',
      'POST /missions/7/accept_position',
      'POST /orbs/2/outside_care',
      'POST /actions/a1/write_off',
    ])
    expect(calls[2].body).toEqual({ assets: ['paper:eth'] })
    expect(calls[3].body).toEqual({ note: 'never answered' })
  })
})

describe('use-issues past (9.2c)', () => {
  test('the agents card reads past issues from GET /sectors/:id/issues?state=resolved', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /sectors/1/issues?state=resolved': {
          body: [{ id: 3, sector_id: 1, orb_id: 2, mission_id: null, kind: 'review', state: 'resolved', summary: 's', blocked: null, opened_at: 1, closed_at: 2 }],
        },
      },
      calls,
    )
    const { resolvedIssuesQueryFn } = await import('@/api/hooks/use-issues')
    const all = await resolvedIssuesQueryFn(1)
    restore()
    expect(all.map((i) => i.id)).toEqual([3])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors/1/issues?state=resolved'])
  })

  test('daily closes read the sector journal and keep only reconcile.day_closed', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /sectors/1/journal': {
          body: [
            { seq: 1, type: 'reconcile.day_closed', at: 100, content: {} },
            { seq: 2, type: 'fill', at: 200, content: {} },
            { seq: 3, type: 'reconcile.day_closed', at: 300, content: {} },
          ],
        },
      },
      calls,
    )
    const { sectorDayClosesQueryFn } = await import('@/api/hooks/use-issues')
    const closes = await sectorDayClosesQueryFn(1)
    restore()
    expect(closes.map((c) => c.seq)).toEqual([1, 3])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors/1/journal'])
  })
})
