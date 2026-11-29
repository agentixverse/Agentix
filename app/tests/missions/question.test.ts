// proves: app/screens.13
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { openQuestion, answerBody } from '../../src/missions/question'

const T = 1_700_000_100_000

const entry = (seq: number, type: string, content: Record<string, unknown>) => ({
  id: seq,
  sector_id: 1,
  mission_id: 7,
  seq,
  type,
  at: T,
  visible_at: T,
  by: { kind: 'host' },
  cause: null,
  content,
})

const ask = (seq: number, deadline: number, block = '1.1', to = 'user') =>
  entry(seq, 'block.asked', { block, to, title: 'pick size', directions: 'Ask whether to trade at all.', deadline, values: {} })

describe('the question pinned at the top of the mission screen', () => {
  test('nothing is pinned with no question to you', () => {
    expect(openQuestion([], T)).toBeNull()
    expect(openQuestion([ask(1, T + 10_000, '1.1', 'scout')], T)).toBeNull()
    expect(openQuestion([entry(1, 'chat', { text: 'hi' })], T)).toBeNull()
  })

  test('an unanswered question to you is pinned, with its block and text', () => {
    expect(openQuestion([ask(1, T + 10_000)], T)).toEqual({
      block: '1.1',
      title: 'pick size',
      directions: 'Ask whether to trade at all.',
      deadline: T + 10_000,
    })
  })

  test('an answered question is not pinned', () => {
    const entries = [ask(1, T + 10_000), entry(2, 'user.answered', { block: '1.1', answer: 'yes' })]
    expect(openQuestion(entries, T)).toBeNull()
  })

  test('a question whose deadline passed is not pinned', () => {
    expect(openQuestion([ask(1, T + 10_000)], T + 10_000)).toBeNull()
    expect(openQuestion([ask(1, T + 10_000)], T + 10_001)).toBeNull()
  })

  test('the newest open question is the one pinned', () => {
    const entries = [ask(1, T + 10_000, '1.1'), ask(2, T + 20_000, '1.2')]
    expect(openQuestion(entries, T)?.block).toBe('1.2')
  })

  test('answering posts the block and the answer', () => {
    expect(answerBody({ block: '1.1', deadline: T + 10_000 }, 'yes')).toEqual({ block: '1.1', answer: 'yes' })
  })
})

describe('the question on the mission screen', () => {
  test('the route renders the pinned question, Yes and No posting to the answer endpoint', () => {
    const page = readFileSync('src/routes/_main/missions/$missionId.tsx', 'utf8')
    expect(page).toContain('data-testid="user-question"')
    expect(page).toContain('data-testid="answer-yes"')
    expect(page).toContain('data-testid="answer-no"')
    expect(page).toMatch(/api\.post\(`\/missions\/\$\{tradeId\}\/answer`/)
    // A failed post shows the host's own sentence, never an empty catch.
    expect(page).toContain('getApiErrorMessage')
    expect(page).toContain('user-question-error')
  })

  test('the sidebar marks a mission whose block asks you', () => {
    const side = readFileSync('src/components/organisms/missions-in-sidebar.tsx', 'utf8')
    expect(side).toContain('data-testid="asks-user-mark"')
    expect(side).toMatch(/row\.asks_user &&/)
  })
})
