// The question a block asks you (agent-channel rule 10, screens rule 13): the newest
// unanswered `block.asked` to you whose deadline hasn't passed, read off the journal the
// mission screen already holds. Nothing here fetches or posts; the screen does.

export type OpenQuestion = {
  block: string
  title?: string
  directions?: string
  deadline: number
}

type Entry = { seq: number; type: string; content: Record<string, unknown> }

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.length ? v : undefined)

/** The open question, if any: a `block.asked` to you with no `user.answered` after it. */
export function openQuestion(entries: Entry[], now: number): OpenQuestion | null {
  let best: OpenQuestion & { seq: number } | null = null
  for (const e of entries) {
    if (e.type !== 'block.asked') continue
    const c = e.content
    if (c.to !== 'user' || typeof c.block !== 'string' || typeof c.deadline !== 'number') continue
    if (now >= c.deadline) continue
    const answered = entries.some(
      (o) => o.type === 'user.answered' && o.seq > e.seq && o.content.block === c.block,
    )
    if (answered) continue
    if (!best || e.seq > best.seq) {
      best = { block: c.block, title: text(c.title), directions: text(c.directions), deadline: c.deadline, seq: e.seq }
    }
  }
  if (!best) return null
  const { seq: _seq, ...question } = best
  return question
}

/** What an answer posts to POST /missions/:id/answer. */
export function answerBody(question: OpenQuestion, answer: 'yes' | 'no'): { block: string; answer: 'yes' | 'no' } {
  return { block: question.block, answer }
}
