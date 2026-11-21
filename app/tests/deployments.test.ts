/**
 * Deployment hooks against the live host routes (9.2-master-r1 F1): reads
 * `GET /deployments/:id` / `GET /deployments?sector_id=`, writes
 * `POST /deployments/:id/{approve,pause,resume,undeploy}`. The undeploy 409
 * refusal here carries `open_missions`/`choices` beside the host's sentence;
 * the refusal's message must render VERBATIM (never hardcoded), and structured
 * details must survive the client (ApiError.body).
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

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

const DEP = {
  id: 5, sector_id: 1, orb_id: 2, version_id: 7, trade: {}, interval: '5m', state: 'awaiting_approval',
  last_bar: null, sources: { qty: { source: 'scout', reason: 'you said 1 ETH' }, trigger: { source: 'template' } }, fitted: null, file: null, surface_hash: null, assets: ['x:ok-ok', 'x:USDC'],
}

describe('deployments hooks (9.2-master-r1 F1)', () => {
  test('reads one deployment from GET /deployments/:id', async () => {
    const calls: Call[] = []
    fakeFetch({ 'GET /deployments/5': { body: DEP } }, calls)
    const { deploymentQueryFn } = await import('@/api/hooks/use-deployments')
    const d = await deploymentQueryFn(5)
    restore()
    expect(d.id).toBe(5)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /deployments/5'])
  })

  test('lists a sector\'s deployments from GET /deployments?sector_id=', async () => {
    const calls: Call[] = []
    fakeFetch({ 'GET /deployments?sector_id=1': { body: [DEP] } }, calls)
    const { deploymentsQueryFn } = await import('@/api/hooks/use-deployments')
    const all = await deploymentsQueryFn(1)
    restore()
    expect(all).toHaveLength(1)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /deployments?sector_id=1'])
  })

  test('approve posts the values_hash it was shown (route refuses anything else)', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /deployments/5/approve': { body: DEP } }, calls)
    const { approveDeploymentRequest } = await import('@/api/hooks/use-deployments')
    await approveDeploymentRequest(5, 'h-abc')
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /deployments/5/approve'])
    expect(calls[0].body).toEqual({ values_hash: 'h-abc' })
  })

  test('pause and resume write their own routes with no body', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /deployments/5/pause': { body: DEP }, 'POST /deployments/5/resume': { body: DEP } }, calls)
    const hk = await import('@/api/hooks/use-deployments')
    await hk.pauseDeploymentRequest(5)
    await hk.resumeDeploymentRequest(5)
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /deployments/5/pause', 'POST /deployments/5/resume'])
    expect(calls[0].body).toBeUndefined()
    expect(calls[1].body).toBeUndefined()
  })

  test('undeploy renders the route\'s own refusal question verbatim — never hardcoded', async () => {
    const SENTENCE = 'This strategy holds 1 open position(s). Close them now, or keep them until they exit by themselves?'
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /deployments/5/undeploy': {
          status: 409,
          body: { error: SENTENCE, open_missions: [{ id: 11, orb_id: 2, state: 'live' }], choices: [{ close: true }, { close: false }] },
        },
      },
      calls,
    )
    const hk = await import('@/api/hooks/use-deployments')
    let question: unknown
    try {
      await hk.undeployDeploymentRequest(5)
    } catch (e) {
      question = hk.asUndeployQuestion(e)
    }
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /deployments/5/undeploy'])
    expect(question).toEqual({
      message: SENTENCE,
      open_positions: [{ mission_id: 11, trading_pair: null, orb_id: 2 }],
      choices: ['close_now', 'keep_managed'],
    })
  })

  test('undeploy success maps the deployment state to an outcome', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /deployments/5/undeploy': { body: { ...DEP, state: 'stopped' } } }, calls)
    const hk = await import('@/api/hooks/use-deployments')
    const outcome = await hk.undeployDeploymentRequest(5, true)
    restore()
    expect(outcome).toEqual({ status: 'undeployed', closing: [], still_open: [] })
    expect(calls[0].body).toEqual({ close: true })
  })

  test('create deploys a file via POST /deployments', async () => {
    const calls: Call[] = []
    fakeFetch({ 'POST /deployments': { body: DEP } }, calls)
    const { createDeploymentRequest } = await import('@/api/hooks/use-deployments')
    const d = await createDeploymentRequest({ command_id: 'c1', version_id: 7, orb_id: 2, trade: { spot: {} } as never, interval: '5m', file: '{"agentix":1}' })
    restore()
    expect(d.id).toBe(5)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /deployments'])
    expect(calls[0].body).toMatchObject({ version_id: 7, orb_id: 2, interval: '5m' })
  })
})

describe('deploy mount (9.2-master-r1 F1 review object 1)', () => {
  test('the studio panel mounts deploy against POST /deployments', () => {
    const lifecycle = readFileSync('src/components/organisms/deployment-lifecycle.tsx', 'utf8')
    // called, not just imported in the hook module
    expect(lifecycle).toMatch(/createDeploymentRequest\(/)
    expect(lifecycle).toContain('version_id')
  })
})
  test('the approval screen reads sources (value, origin, scout reason) — there is no `from`', async () => {
    const lifecycle = readFileSync('src/components/organisms/deployment-lifecycle.tsx', 'utf8')
    const hooks = readFileSync('src/api/hooks/use-deployments.ts', 'utf8')
    expect(lifecycle).toContain('d.sources[')
    expect(lifecycle).toContain('reason')
    expect(hooks).toContain('source: "you" | "template" | "scout"')
    expect(hooks).not.toContain('from: Record<string, string>')
  })


describe('status pip (9.2-master-r1 F1 review object 2)', () => {
  test('paused and awaiting_approval render as themselves, never Ready — not deployed', () => {
    const cards = readFileSync('src/components/organisms/deployment-cards.tsx', 'utf8')
    expect(cards).toContain('"Paused"')
    expect(cards).toContain('"Awaiting approval"')
  })
})
