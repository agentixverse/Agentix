/**
 * The journal's entry drawings (plan Q7; proves app/screens.3, .4, .5, .6,
 * .8). No DOM library is installed in the app, so these call the drawing
 * functions directly — the same functions the screen renders.
 */
import { describe, expect, test } from 'bun:test'
import { drawEntry, entries } from '../../src/journal/entries'
import type { JournalEntry } from '../../src/journal/stream'

const base: JournalEntry = {
  id: 1,
  sector_id: 1,
  mission_id: 7,
  seq: 5,
  type: 'chat',
  at: 1_793_106_000_000,
  visible_at: 1_793_106_000_000,
  by: { kind: 'user' },
  cause: null,
  content: {},
}

const rows: JournalEntry[] = [
  { ...base, id: 2, seq: 6, type: 'block.asked', by: { kind: 'block', id: 'ma-3' }, content: { name: 'price', question: 'How much to size?' } },
  { ...base, id: 3, seq: 7, type: 'scout.said', by: { kind: 'scout' }, content: { kind: 'seen', answer: 'Move the size down.', confidence: 0.8 } },
  { ...base, id: 4, seq: 8, type: 'scout.answered', by: { kind: 'scout' }, content: { changed: ['price'], refused: [{ block: 'main', reason: 'no authority' }] } },
  { ...base, id: 5, seq: 9, type: 'user.feedback', by: { kind: 'user' }, content: { about: 7, rating: 'down', comment: 'too big' } },
  { ...base, id: 6, seq: 10, type: 'mission.closed', by: { kind: 'block', id: 'ma-3' }, content: { realized: [{ amount: '45000', asset: 'paper:usdc', decimals: 6 }], by: 'block' } },
  { ...base, id: 7, seq: 11, type: 'fill', by: { kind: 'host' }, content: { side: 'sell', qty: { amount: '5000000', asset: 'paper:eth' }, price: { amount: '200000000', asset: 'paper:usdc' } } },
  { ...base, id: 8, seq: 12, type: 'policy.changed', by: { kind: 'block', id: 'ma-3' }, content: { text: 'scope changed' } },
];

const lines = rows.map((r) => drawEntry(r))

describe('the journal\u2019s entry drawings', () => {
  test('the named rows exist (app/screens.3, .4, .5, .6, .8)', () => {
    for (const t of ['block.asked', 'scout.said', 'scout.answered', 'chat', 'user.feedback', 'mission.closed', 'fill']) {
      expect(entries[t]).toBeTypeOf('function')
    }
  })

  test('a missing key never drops the entry', () => {
    const drawn = drawEntry({ ...base, type: 'something.new' })
    expect(drawn.title).toBe('something.new')
  })

  test('a block asks the scout for a size: asked, then said, then answered, in order (app/screens.3)', () => {
    const asked = lines[0]!
    const said = lines[1]!
    const answered = lines[2]!
    expect(asked.body).toBe('How much to size?')
    expect(said.body).toContain('Move the size down.')
    expect(said.body).toContain('0.8')
    expect(answered.body).toContain('Changed: price')
    expect(answered.body).toContain('no authority')
  })

  test('scout.said with no confidence shows no confidence (app/screens.4)', () => {
    const drawn = drawEntry({ ...base, type: 'scout.said', content: { kind: 'seen', answer: 'Nothing to say.' } })
    expect(drawn.body).toBe('Nothing to say.')
  })

  test('the rating already stored is drawn, not a second control (app/screens.5)', () => {
    expect(lines[3]!.body).toContain('Rated down')
    expect(lines[3]!.body).toContain('too big')
  })

  test('a closed mission says which kind of thing closed it (app/screens.6)', () => {
    expect(lines[4]!.title).toBe('Closed by a block')
    expect(lines[4]!.body).toContain('45000 paper:usdc')
  })

  test('the closed-by kinds across the enum (app/screens.6)', () => {
    const cases: [string, string][] = [
      ['scout', 'Closed by the scout'],
      ['user', 'Closed by you'],
      ['kill', 'Closed by a kill'],
      ['venue_order', 'Closed by an order resting at the venue'],
    ]
    for (const [by, title] of cases) {
      expect(drawEntry({ ...base, type: 'mission.closed', content: { realized: null, by } }).title).toBe(title)
    }
  })

  test('a fill line names the side and the size (app/screens.8)', () => {
    expect(lines[5]!.body).toContain('sell')
    expect(lines[5]!.body).toContain('5000000 paper:eth')
  })

  test('the default row shows the type name and by.kind with content.text', () => {
    expect(lines[6]!.title).toBe('policy.changed')
    expect(lines[6]!.who).toBe('The block')
    expect(lines[6]!.body).toBe('scope changed')
  })
})
