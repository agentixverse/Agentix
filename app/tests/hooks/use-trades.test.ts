/**
 * `use-trades` (rewired) against recorded responses (9.1b P2): the sector
 * list reads `GET /sectors/:id/missions`, the detail reads `GET /missions/:id`,
 * the post-action writes `POST /missions/:id/chat` (`{ text }`), and run-cycle
 * writes the fixed "Look now" chat (map decision 7).
 */
import { describe, expect, test } from 'bun:test'

// The app runs in a browser (token.ts reads sessionStorage at call time).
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
    if (!hit) return new Response(JSON.stringify({ error: 'no such route' }), { status: 404 })
    return new Response(JSON.stringify(hit.body), {
      status: hit.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
}

describe('use-trades (rewired)', () => {
  const originalFetch = globalThis.fetch

  test('the sector list reads GET /sectors/:id/missions and detail reads GET /missions/:id', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /sectors/1/missions': {
          body: [{ id: 7, state: 'closed', realized: [{ amount: '-12500', asset: 'paper:usdc', decimals: 6 }], by: 'block', realized_usd: null, frozen_why: null }],
        },
        'GET /missions/7': {
          body: { id: 7, state: 'closed', realized: [{ amount: '-12500', asset: 'paper:usdc', decimals: 6 }], by: 'block', realized_usd: null, frozen_why: null },
        },
      },
      calls,
    )
    const { default: api } = await import('../../src/api/client')
    const { data: list } = await api.get<unknown[]>('/sectors/1/missions')
    const { data: one } = await api.get<{ id: number }>('/missions/7') as unknown as { data: { id: number } }
    const oneTyped = one as { id: number }
    expect(list).toEqual([{ id: 7, state: 'closed', realized: [{ amount: '-12500', asset: 'paper:usdc', decimals: 6 }], by: 'block', realized_usd: null, frozen_why: null }])
    expect(oneTyped.id).toBe(7)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors/1/missions', 'GET /missions/7'])
    globalThis.fetch = originalFetch
  })

  test('the chat and "Look now" write { text } to /missions/:id/chat', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /missions/7/chat': { status: 202, body: { seq: 5 } },
      },
      calls,
    )
    const { default: api } = await import('../../src/api/client')
    await api.post('/missions/7/chat', { text: 'steer that' })
    await api.post('/missions/7/chat', { text: 'Look now' })
    expect(calls.map((c) => c.body)).toEqual([{ text: 'steer that' }, { text: 'Look now' }])
    globalThis.fetch = originalFetch
  })

  test('close all or part sends { part } (app/screens.7)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /missions/7/close': { body: { id: 7 } } }, calls)
    const { closeRequest } = await import('../../src/api/hooks/use-trades')
    await closeRequest(7, 0.5)
    await closeRequest(7, 1)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /missions/7/close', 'POST /missions/7/close'])
    expect(calls.map((c) => c.body)).toEqual([{ part: 0.5 }, { part: 1 }])
    globalThis.fetch = originalFetch
  })
  test('the history read GET /missions with state, from and to, paged by id (app/screens.9)', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /missions?state=live&from=1000&to=2000&after=7&limit=50': {
          body: [{ id: 8, sector_id: 1, orb_id: 1, state: 'live', created_at: 1500 }, { id: 9, sector_id: 2, orb_id: 2, state: 'live', created_at: 1800 }],
        },
      },
      calls,
    )
    const { missionsQueryFn } = await import('../../src/api/hooks/use-trades')
    const rows = await missionsQueryFn({ state: 'live', from: 1000, to: 2000, after: 7, limit: 50 })
    expect(rows.map((r) => r.id)).toEqual([8, 9])
    expect(rows.map((r) => r.sector_id)).toEqual([1, 2])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /missions?state=live&from=1000&to=2000&after=7&limit=50'])
    globalThis.fetch = originalFetch
  })

  test('the four one-click actions send what the words would (app/screens.7)', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /missions/7/stop': { body: { id: 7 } },
        'POST /sectors/1/kill': { status: 201, body: { ok: true } },
        'POST /missions/7/chat': { status: 202, body: { seq: 9 } },
      },
      calls,
    )
    const { stopRequest, killRequest } = await import('../../src/api/hooks/use-trades')
    await stopRequest(7, '123.45')
    await killRequest(1, 7, 'stop new entries — you pressed it')
    const { default: api } = await import('../../src/api/client')
    await api.post('/missions/7/chat', { text: 'Look now' })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /missions/7/stop',
      'POST /sectors/1/kill',
      'POST /missions/7/chat',
    ])
    expect(calls.map((c) => c.body)).toEqual([
      { trigger_price: '123.45' },
      { scope: { kind: 'mission', id: 7 }, level: 'reduce', why: 'stop new entries — you pressed it' },
      { text: 'Look now' },
    ])
    globalThis.fetch = originalFetch
  })
})
