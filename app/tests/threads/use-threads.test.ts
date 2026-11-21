/**
 * `use-threads` against recorded responses (9.2d): the install screen reads
 * `GET /threads` once and takes the release by hash (build-plan 9.2d), and
 * decisions POST the hash to `/threads/:id/trust|decline|revoke`.
 * Declining is final and a refusal is surfaced verbatim (trust.mdx 3-4).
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

const release = {
  hash: 'abc',
  name: 'spot',
  version: '1.2.0',
  state: 'scanned',
  trusted_by: null,
  scan: { verdict: 'flagged' },
  kind: 'network',
  hosts: [],
  permissions: [],
  account: null,
  capabilities: {},
  custody: 'thread',
  listens: [],
  calls: [],
  panels: [],
  journal_types: [],
}

describe('use-threads (9.2d)', () => {
  test('the install screen reads GET /threads once and finds the release by hash', async () => {
    const calls: Call[] = []
    fakeFetch({ 'GET /threads': { body: [{ hash: 'a', name: 'spot' }, { hash: 'abc', name: 'spot2' }] } }, calls)
    const { threadsQueryFn, findRelease } = await import('@/api/hooks/use-threads')
    const all = await threadsQueryFn()
    restore()
    expect(all.length).toBe(2)
    expect(findRelease(all, 'abc')?.hash).toBe('abc')
    expect(findRelease(all, 'zz')).toBeUndefined()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /threads'])
  })

  test('trust POSTs the hash to /threads/:id/trust and sends no body', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /threads/abc/trust': { body: { ...release, state: 'installed', trusted_by: 'user' } } }, calls)
    const { trustRequest } = await import('@/api/hooks/use-threads')
    const out = await trustRequest('abc')
    restore()
    expect(out.state).toBe('installed')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /threads/abc/trust'])
    expect(calls[0].body).toBeNull()
  })

  test('decline POSTs the hash to /threads/:id/decline (final, never asked twice)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /threads/abc/decline': { body: { ...release, state: 'declined' } } }, calls)
    const { declineRequest } = await import('@/api/hooks/use-threads')
    const out = await declineRequest('abc')
    restore()
    expect(out.state).toBe('declined')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /threads/abc/decline'])
  })

  test('revoke POSTs {} to /threads/:id/revoke (reduce by default)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /threads/abc/revoke': { body: { ...release, state: 'revoking' } } }, calls)
    const { revokeRequest } = await import('@/api/hooks/use-threads')
    const out = await revokeRequest('abc')
    restore()
    expect(out.state).toBe('revoking')
    expect(calls[0]).toEqual({ method: 'POST', url: '/threads/abc/revoke', body: {} })
  })

  test('trusting an older release names the 409 verbatim (a pin only moves forward)', async () => {
    const msg = { error: 'spot 1.1.0 is installed, and a pin only moves forward (16 F05)' }
    fakeFetch({ 'POST /threads/abc/trust': { status: 409, body: msg } }, [])
    const { trustRequest } = await import('@/api/hooks/use-threads')
    try {
      await trustRequest('abc')
      expect.unreachable('trust must refuse')
    } catch (e: unknown) {
      expect((e as Error).message).toContain('pin only moves forward')
    }
    restore()
  })
})
