/**
 * 9.2e proposals UI: hook calls against the exact host routes (fakeFetch
 * pattern from deployments.test.ts), the pure pending-proposal shaping over
 * the sector journal (strategy-file.mdx rules 11-12), and the mount checks
 * that the panels actually call them. Refusals must surface verbatim.
 */
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'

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

const PROPOSED = {
  base_version: 'v1',
  patch: [{ op: 'replace', path: '/directions', value: 'changed by the scout' }],
  hash: 'h2',
  check: { passed: true },
}

const row = (id: number, type: string, content: Record<string, unknown>) => ({ id, type, at: 1, seq: id, mission_id: null, content })

describe('proposal + chat hooks hit the exact host routes', () => {
  test('approve and reject POST /templates/proposals/:entry/{approve,reject} with no body', async () => {
    const calls: Call[] = []
    fakeFetch(
      {
        'POST /templates/proposals/42/approve': { body: { id: 3, hash: 'h2' } },
        'POST /templates/proposals/43/reject': { body: { ok: true, proposal_id: 43 } },
      },
      calls,
    )
    const hk = await import('@/api/hooks/use-templates')
    await hk.approveProposalRequest(42)
    await hk.rejectProposalRequest(43)
    restore()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /templates/proposals/42/approve',
      'POST /templates/proposals/43/reject',
    ])
    expect(calls[0].body).toBeUndefined()
    expect(calls[1].body).toBeUndefined()
  })

  test('a host refusal surfaces verbatim (someone changed it since)', async () => {
    const SENTENCE = 'someone changed it since: this proposal\'s base is no longer the newest version'
    const calls: Call[] = []
    fakeFetch({ 'POST /templates/proposals/42/approve': { status: 409, body: { error: SENTENCE } } }, calls)
    const hk = await import('@/api/hooks/use-templates')
    const { getApiErrorMessage } = await import('@/api/client')
    let message: string | undefined
    try {
      await hk.approveProposalRequest(42)
    } catch (e) {
      message = getApiErrorMessage(e, 'fallback')
    }
    restore()
    expect(message).toBe(SENTENCE)
  })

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

describe('pendingProposals (rules 11-12)', () => {
  test('a passed proposal is pending; the patch and check ride along', async () => {
    const { pendingProposals, formatPatch, canApprove } = await import('@/components/studio/proposals')
    const pending = pendingProposals([row(42, 'template.proposed', PROPOSED)])
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ entryId: 42, baseVersion: 'v1', hash: 'h2' })
    expect(formatPatch(pending[0]!.patch)).toEqual(['replace /directions → "changed by the scout"'])
    expect(canApprove(pending[0]!)).toBe(true)
  })

  test('a failed check stays pending but cannot be approved; refusals shown verbatim', async () => {
    const { pendingProposals, canApprove, refusalLines } = await import('@/components/studio/proposals')
    const failed = { ...PROPOSED, check: { passed: false, refusals: [{ block: null, pointer: '/tree', reason: 'the tree is gone' }] } }
    const pending = pendingProposals([row(42, 'template.proposed', failed)])
    expect(pending).toHaveLength(1)
    expect(canApprove(pending[0]!)).toBe(false)
    expect(refusalLines(pending[0]!.check)).toEqual(['the tree is gone'])
  })

  test('approved / rejected proposals are decided, never pending again', async () => {
    const { pendingProposals } = await import('@/components/studio/proposals')
    const pending = pendingProposals([
      row(42, 'template.proposed', PROPOSED),
      row(43, 'template.proposed', PROPOSED),
      row(44, 'template.approved', { proposal_id: 42, version: 'h2', hash: 'h2' }),
      row(45, 'template.rejected', { proposal_id: 43 }),
      row(46, 'block.failed', { block: '1.1' }),
    ])
    expect(pending).toEqual([])
  })

  test('deciding one proposal leaves the others pending', async () => {
    const { pendingProposals } = await import('@/components/studio/proposals')
    const pending = pendingProposals([
      row(42, 'template.proposed', PROPOSED),
      row(43, 'template.proposed', PROPOSED),
      row(44, 'template.rejected', { proposal_id: 42 }),
    ])
    expect(pending.map((p) => p.entryId)).toEqual([43])
  })
})

describe('mounts', () => {
  test('the panels call the hooks and the studio mounts them', () => {
    const panel = readFileSync('src/components/studio/proposals-panel.tsx', 'utf8')
    expect(panel).toMatch(/approveProposalRequest\(/)
    expect(panel).toMatch(/rejectProposalRequest\(/)
    expect(panel).toMatch(/templateChatRequest\(/)
    expect(panel).toContain('proposal-approve')
    expect(panel).toContain('proposal-reject')
    expect(panel).toContain('template-chat')

    const editor = readFileSync('src/components/studio/studio-editor.tsx', 'utf8')
    expect(editor).toContain('ProposalsPanel')
    expect(editor).toContain('TemplateChatPanel')
    // A missing template (host template_id 0 fallback) never renders a chat to /templates/0/chat.
    expect(editor).toContain('templateId > 0')

    const page = readFileSync('src/routes/_main/observatory/strategies/$strategyId.tsx', 'utf8')
    expect(page).toContain('templateId')
  })

  test('the deployments panel renders the upgrade banner with Hold and Approve', () => {
    const lifecycle = readFileSync('src/components/organisms/deployment-lifecycle.tsx', 'utf8')
    expect(lifecycle).toMatch(/holdUpgradeRequest\(/)
    expect(lifecycle).toMatch(/approveUpgradeRequest\(/)
    expect(lifecycle).toContain('upgrade-banner')
    expect(lifecycle).toContain('upgrade-hold')
    expect(lifecycle).toContain('upgrade-approve')
  })

  test('the dead strategy-deployments adapter is gone', () => {
    expect(existsSync('src/api/adapters/strategy-deployments.ts')).toBe(false)
  })
})
