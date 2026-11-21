/**
 * `use-sectors` (rewired) against recorded responses (9.1b P2).
 *
 * No DOM exists in this repo's test rung, so the hook test drives the
 * hook's own request functions — the ones `useSectors` and
 * `useCreateSector` declare — against the recorded NEW-host shapes: a
 * bare array list and the direct create answer. The hooks' names and the
 * `QueryState<Sector[]>` return are unchanged.
 */
import { describe, expect, test } from 'bun:test'
import { sectorsQueryFn, createSectorRequest } from '../../src/api/hooks/use-sectors'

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

describe('use-sectors (rewired)', () => {
  test("the list reads the new host's bare array", async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'GET /sectors': {
          body: [
            { id: 1, name: 'Paper one', mode: 'paper', state: 'active' },
            { id: 2, name: 'Live two', mode: 'live', state: 'active' },
          ],
        },
      },
      calls,
    )
    const sectors = await sectorsQueryFn()
    expect(sectors).toEqual([
      { id: 1, name: 'Paper one', mode: 'paper', state: 'active' },
      { id: 2, name: 'Live two', mode: 'live', state: 'active' },
    ])
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /sectors'])
  })

  test('a create posts the new host\'s create shape and reads the direct answer', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /sectors': {
          status: 201,
          body: { id: 3, name: 'New one', mode: 'paper', state: 'active' },
        },
      },
      calls,
    )
    const data = await createSectorRequest('New one', 'paper')
    expect(data).toEqual({ id: 3, name: 'New one', mode: 'paper', state: 'active' })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /sectors'])
    expect(calls[0]?.body).toMatchObject({ name: 'New one', mode: 'paper' })
    expect(String((calls[0]?.body as { command_id?: string }).command_id).length).toBe(36)
  })
})
