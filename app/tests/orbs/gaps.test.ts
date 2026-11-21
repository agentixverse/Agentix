/**
 * `app/src/orbs/gaps.ts` against recorded capability shapes (9.2d): the orb
 * page's "what it can't do yet" is the list of modes and order types its
 * threads don't declare (build-plan 9.2d). The universe is host-old/src/modes
 * (MODES built = spot; SPECCED names; OrderType enum) — cited in the helper.
 */
import { describe, expect, test } from 'bun:test'

import { cantDoLines, declaredTrade } from '@/orbs/gaps'

describe('can\'t do yet (9.2d)', () => {
  test('a spot orb with market+limit can\'t do the other order types yet', () => {
    const declared = declaredTrade([{ spot: { order_types: ['market', 'limit'], brackets: false } }])
    const lines = cantDoLines(declared)
    expect(lines).toContain("spot doesn't declare stop_loss")
    expect(lines).toContain("spot doesn't declare oco")
    expect(lines).not.toContain("spot doesn't declare market")
    expect(lines).not.toContain("spot doesn't declare limit")
  })

  test('spot ::isolated and others with a spec are listed by name, never as budget-shaped rows', () => {
    const declared = declaredTrade([{ spot: { order_types: ['market'], brackets: false } }])
    const lines = cantDoLines(declared)
    expect(lines).toContain('spot::isolated: has a spec, but isn\'t built')
    expect(lines).toContain('perp::cross: has a spec, but isn\'t built')
    expect(lines).toContain('stake: has a spec, but isn\'t built')
  })

  test('an orb whose threads declare nothing lists every universe mode', () => {
    const lines = cantDoLines(declaredTrade([]))
    expect(lines).toContain('spot: not declared by this orb\'s threads')
    expect(lines.some((l) => l.startsWith('stock:'))).toBe(true)
  })

  test('declared order types union across threads', () => {
    const declared = declaredTrade([
      { spot: { order_types: ['market'], brackets: false } },
      { spot: { order_types: ['limit'], brackets: false } },
    ])
    const lines = cantDoLines(declared)
    expect(lines).not.toContain("spot doesn't declare market")
    expect(lines).not.toContain("spot doesn't declare limit")
    expect(lines).toContain("spot doesn't declare stop_loss")
  })
})
