/**
 * `app/src/threads/install.ts` against recorded publicRelease shapes (9.2d):
 * the install screen's lines are the docs' "What the user sees at install"
 * (docs/reference/threads/capabilities/*.mdx), hosts are "says it talks to"
 * (hosts.mdx rule 3 — never "can only"), trust/decline apply only to a
 * release still `scanned` (trust.mdx rule 3: declining is final), and
 * revoke applies to a release that still has trust (RELEASE_REVOCABLE).
 */
import { describe, expect, test } from 'bun:test'

import { capabilityChips, describeInstall, revokeBlocked, trustBlocked, waitingLine } from '@/threads/install'

const release = (over: Record<string, unknown> = {}) => ({
  hash: 'abc',
  name: 'spot',
  version: '1.2.0',
  state: 'scanned',
  trusted_by: null,
  scan: { verdict: 'flagged', flags: ['main.js: eval'], checked: ['eval'], not_checked: ['obfuscated code'] },
  kind: 'network',
  hosts: ['https://api.binance.com'],
  permissions: ['store'],
  account: 'Reads your balances and orders, and places and cancels spot orders. It can\'t withdraw.',
  capabilities: {
    statement: true,
    market_data: { quotes: true, intervals: ['1m'] },
    instruments: { kinds: ['spot'] },
    trade: { spot: { order_types: ['market', 'limit'], brackets: false } },
  },
  custody: 'thread',
  listens: ['clock.1m'],
  calls: ['oracle.quote'],
  panels: ['positions'],
  journal_types: ['demo.entry'],
  ...over,
})

describe('install lines (9.2d)', () => {
  test('the account sentence is the manifest\'s own', () => {
    const { account } = describeInstall(release())
    expect(account).toContain('can\'t withdraw')
  })

  test('capabilities render their "What the user sees at install" lines', () => {
    const { things } = describeInstall(release())
    expect(things).toContain('Reads your balances')
    expect(things).toContain('Trades spot')
    expect(things.some((l) => l.startsWith('Places orders in'))).toBe(true)
    expect(things.some((l) => l.startsWith('Serves prices'))).toBe(true)
  })

  test('addresses are "says it talks to", never "can only" (hosts.mdx rule 3)', () => {
    const { hosts } = describeInstall(release())
    expect(hosts).toContain('https://api.binance.com')
  })

  test('custody says who holds the keys', () => {
    const { keys } = describeInstall(release())
    expect(keys.toLowerCase()).toContain('this thread keeps')
    const wallet = describeInstall(release({ custody: 'wallet' }))
    expect(wallet.keys.toLowerCase()).toContain('agentix')
  })

  test('the scan says what it flagged and what it did not check', () => {
    const scan = describeInstall(release()).scan!
    expect(scan.flagged).toEqual(['main.js: eval'])
    expect(scan.notChecked).toEqual(['obfuscated code'])
  })

  test('rooms listened and tools called come from the manifest slices', () => {
    const { rooms, calls } = describeInstall(release())
    expect(rooms).toEqual(['clock.1m'])
    expect(calls).toEqual(['oracle.quote'])
  })

  test('panels and journal types come from contributes', () => {
    const { panels, journalTypes } = describeInstall(release())
    expect(panels).toEqual(['positions'])
    expect(journalTypes).toEqual(['demo.entry'])
  })

  test('trust and decline apply only while the release waits (state scanned)', () => {
    expect(trustBlocked(release({ state: 'scanned' }))).toBeNull()
    expect(trustBlocked(release({ state: 'installed' }))).toContain('installed')
    // An older release (installed newer exists) is refused by the host with a
    // 409; the screen shows that refusal verbatim — it must never pretend to
    // have trusted it.
    expect(trustBlocked(release({ state: 'scanned', installedNewer: true }))).toBe('A release older than the installed one can\'t be trusted.')
  })

  test('revoking applies while the release still has trust', () => {
    expect(revokeBlocked(release({ state: 'installed' }))).toBeNull()
    expect(revokeBlocked(release({ state: 'superseded' }))).toBeNull()
    expect(revokeBlocked(release({ state: 'scanned' }))).toContain('scanned')
    expect(revokeBlocked(release({ state: 'declined' }))).toContain('declined')
    expect(revokeBlocked(release({ state: 'revoked' }))).toContain('revoked') // no Revoke button — settled
  })

  test('an update older than the installed release cannot be trusted', () => {
    const r = release({ state: 'scanned', installedNewer: true })
    expect(waitingLine(r)).toContain('waits')
  })
})

describe('capability chips', () => {
  test('each capability renders its compact chip label', () => {
    const caps = {
      simulated: true,
      market_data: { quotes: true },
      instruments: { kinds: ['spot'] },
      trade: { spot: { order_types: ['market', 'limit'] } },
      statement: true,
      credentials: { kinds: ['api_key'] },
    }
    // chips[i] is the compact form of the i-th install line.
    expect(capabilityChips(caps)).toEqual(['Simulated', 'Prices', 'Spot', 'Market · Limit', 'Reads balances', 'Stores keys'])
  })

  test('a long order-type list is capped and counted', () => {
    const caps = {
      trade: {
        spot: {
          order_types: ['market', 'limit', 'stop_loss', 'stop_loss_limit', 'take_profit', 'take_profit_limit', 'oco'],
        },
      },
    }
    expect(capabilityChips(caps)).toEqual(['Market · Limit · Stop Loss +4'])
  })

  test('data topics ride along', () => {
    expect(capabilityChips({ data: { topics: ['klines', 'funding'] } })).toEqual(['Data: klines, funding'])
  })

  test('no capabilities, no chips', () => {
    expect(capabilityChips({})).toEqual([])
  })
})
