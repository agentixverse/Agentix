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
    const hit = routes[`${method} ${String(url)}`]
    if (!hit) return new Response(JSON.stringify({ error: `no such route: ${method} ${String(url)}` }), { status: 404 })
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

describe('template chat', () => {
  test('chat POSTs { sector_id, text } to /templates/:id/chat', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /templates/7/chat': { status: 202, body: { seq: 9 } } }, calls)
    const hk = await import('@/api/hooks/use-templates')
    const r = await hk.templateChatRequest(7, 1, 'add a take profit')
    restore()
    expect(r).toEqual({ seq: 9 })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /templates/7/chat'])
    expect(calls[0].body).toEqual({ sector_id: 1, text: 'add a take profit' })
  })
})

describe('upgrade hooks hit the exact host routes', () => {
  test('hold POSTs /deployments/:id/upgrade (version optional), approve sends the held hash', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /deployments/5/upgrade': { body: { id: 5 } },
        'POST /deployments/5/upgrade/approve': { body: { id: 5 } },
      },
      calls,
    )
    const hk = await import('@/api/hooks/use-deployments')
    await hk.holdUpgradeRequest(5, 'v2')
    await hk.holdUpgradeRequest(5)
    await hk.approveUpgradeRequest(5, 'held-hash')
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /deployments/5/upgrade',
      'POST /deployments/5/upgrade',
      'POST /deployments/5/upgrade/approve',
    ])
    expect(calls[0].body).toEqual({ version: 'v2' })
    expect(calls[1].body).toEqual({})
    expect(calls[2].body).toEqual({ values_hash: 'held-hash' })
  })
})
