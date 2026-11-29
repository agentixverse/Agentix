/**
 * `streamMissionJournal`'s gap and filtering logic (plan Q6), tested with
 * recorded events and no host in the room: a stream event for another
 * mission is dropped; a gap in seq refetches from the last seq held
 * (journal rule 10); a duplicated seq never lands twice; the off function
 * stops the loop.
 */
import { describe, expect, test } from 'bun:test'
import { streamMissionJournal, type JournalEntry } from '../../src/journal/stream'

// The app runs in a browser (token.ts reads sessionStorage at call time); Bun has no
// sessionStorage of its own, so the suite stubs the tiny in-memory one (sectors.test.ts).
const map = new Map<string, string>()
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  },
})

const entry = (seq: number, mission = 7): JournalEntry => ({
  id: seq,
  sector_id: 1,
  mission_id: mission,
  seq,
  type: 'chat',
  at: 1_793_106_000_000 + seq,
  visible_at: 1_793_106_000_000 + seq,
  by: { kind: 'user' },
  cause: null,
  content: { text: `m${seq}` },
})

const sleep = () => new Promise<void>((r) => setTimeout(r, 25))

describe('streamMissionJournal', () => {
  const originalFetch = globalThis.fetch

  /** A fetch that stands in for the stream and the journal read. */
  function fakeFetch(responses: { stream?: string[]; journal?: JournalEntry[] }, refills: number[] = []) {
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('/stream')) {
        const body = new ReadableStream({
          start(controller) {
            for (const part of responses.stream ?? []) controller.enqueue(new TextEncoder().encode(part))
            controller.close()
          },
        })
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
      }
      const after = Number(/after=(\d+)/.exec(String(url))?.[1] ?? -1)
      refills.push(after)
      return new Response(JSON.stringify((responses.journal ?? []).filter((e) => e.seq > after)), {
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
  }

  test('an event for another mission is dropped, and a duplicate seq never lands twice', async () => {
    const heard: JournalEntry[] = []
    fakeFetch({
      stream: [
        `event: chat\ndata: ${JSON.stringify(entry(5))}\n\n`,
        `event: chat\ndata: ${JSON.stringify(entry(6, 8))}\n\n`,
        `event: chat\ndata: ${JSON.stringify(entry(5))}\n\n`,
        `event: chat\ndata: ${JSON.stringify(entry(6))}\n\n`,
      ],
    })
    const off = streamMissionJournal(1, 7, (e) => heard.push(e), { sinceSeq: 4 })
    await sleep()
    off()
    globalThis.fetch = originalFetch
    expect(heard.map((e) => e.seq)).toEqual([5, 6])
  })

  test('a gap in seq refetches from the last seq held (journal rule 10)', async () => {
    const heard: JournalEntry[] = []
    const refills: number[] = []
    fakeFetch({
      stream: [`event: chat\ndata: ${JSON.stringify(entry(5))}\n\n`, `event: chat\ndata: ${JSON.stringify(entry(8))}\n\n`],
      journal: [entry(6), entry(7)],
    }, refills)
    const off = streamMissionJournal(1, 7, (e) => heard.push(e), { sinceSeq: 4 })
    await sleep()
    await sleep()
    off()
    globalThis.fetch = originalFetch
    expect(refills).toEqual([5])
    expect(heard.map((e) => e.seq)).toEqual([5, 6, 7, 8])
  })

  test('the off function stops the loop', async () => {
    const heard: JournalEntry[] = []
    fakeFetch({ stream: [`event: chat\ndata: ${JSON.stringify(entry(1))}\n\n`] })
    const off = streamMissionJournal(1, 7, (e) => heard.push(e))
    off()
    await sleep()
    globalThis.fetch = originalFetch
    expect(heard).toEqual([])
  })
})
