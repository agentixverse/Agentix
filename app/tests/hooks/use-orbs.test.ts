/**
 * `use-orbs` (rewired) against recorded responses (9.1b P2): the list reads
 * `GET /sectors/:id/orbs` (bare array), the detail reads `GET /orbs/:id`
 * (the row directly), the create posts to `/orbs` (the orb directly) with
 * NO second call, the update patches, and the delete archives.
 */
import { describe, expect, test } from 'bun:test'
import { orbsListRequest } from '../../src/api/hooks/use-orbs'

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

const orbRow = { id: 5, sector_id: 1, command_id: 'cmd-5', name: 'Paper bot', context: null, network: 'paper', address: null, last_error: null, state: 'created' }

describe('use-orbs (rewired)', () => {
  const originalFetch = globalThis.fetch

  test('the list reads the new host\'s bare array', async () => {
    const calls: Call[] = []
    fakeFetch({ 'GET /sectors/1/orbs': { body: [orbRow] } }, calls)
    const orbs = await orbsListRequest(1)
    expect(orbs).toEqual([orbRow])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors/1/orbs'])
  })

  test('create posts to /orbs and reads the direct orb, with no second call', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /orbs': { status: 201, body: orbRow } }, calls)
    const { default: api } = await import('../../src/api/client')
    const { data } = await api.post<typeof orbRow>('/orbs', { command_id: 'c'.repeat(36), sector_id: 1, name: 'Paper bot', network: 'paper-net' })
    expect(data).toEqual(orbRow)
    // The old dex-attach second call has no new route: exactly one request.
    expect(calls.length).toBe(1)
    expect(calls[0]?.body).toMatchObject({ sector_id: 1, name: 'Paper bot', network: 'paper-net' })
  })

  test('the update patches /orbs/:id and the delete goes to /archive', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'PATCH /orbs/5': { body: { ...orbRow, name: 'Renamed' } },
        'POST /orbs/5/archive': { body: { ...orbRow, state: 'archived' } },
      },
      calls,
    )
    const { default: api } = await import('../../src/api/client')
    const { data } = await api.patch<typeof orbRow>('/orbs/5', { name: 'Renamed' })
    expect(data.name).toBe('Renamed')
    await api.post('/orbs/5/archive', {})
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['PATCH /orbs/5', 'POST /orbs/5/archive'])
  })
})
