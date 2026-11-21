import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { ApiError, client } from '../../api/client'
import { streamMissionJournal, type JournalEntry } from '../../journal/stream'
import { drawEntry } from '../../journal/entries'
import { useActiveSector } from '../../sectors/selection'
export const Route = createFileRoute('/missions/$id')({ component: Mission })
/** Rate one entry: up or down presses once, a comment in the same sentence goes with it (plan Q7). */
function RatingControls({ entry, missionId }: { entry: JournalEntry; missionId: number }) {
  const [rating, setRating] = useState<'up' | 'down' | null>(null)
  const [comment, setComment] = useState('')
  const [rated, setRated] = useState(false)
  async function rate(r: 'up' | 'down') {
    setRating(r)
    try {
      await client.request(`/journal/${entry.id}/feedback`, { method: 'POST', body: comment.trim() ? { rating: r, comment: comment.trim() } : { rating: r } })
      setRated(true)
    } catch {
      setRating(null)
    }
  }
  if (rated) return <p className="mt-1 text-sm text-neutral-500">Rated {rating}. A rating posts one `user.feedback` entry (journal.ts:365-375).</p>
  return (
    <div className="mt-2 flex items-center gap-2">
      <button onClick={() => void rate('up')} className="rounded-md border border-neutral-300 px-2 py-1 text-sm dark:border-neutral-700">Rate up</button>
      <button onClick={() => void rate('down')} className="rounded-md border border-neutral-300 px-2 py-1 text-sm dark:border-neutral-700">Rate down</button>
      <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="A sentence if there's a reason (optional)" className="flex-1 rounded-md border border-neutral-300 px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-900" />
      <span className="text-xs text-neutral-400">Mission #{missionId}</span>
    </div>
  )
}

/** The one-line form of an entry's content. */

function Mission() {
  const { id } = Route.useParams()
  const missionId = Number(id)
  const sectorId = useActiveSector()
  const [entries, setEntries] = useState<JournalEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [chatError, setChatError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  // The first read: the mission's journal in seq order (GET /missions/:id/journal).
  useEffect(() => {
    let alive = true
    client
      .request(`/missions/${missionId}/journal?limit=500`)
      .then((list) => alive && setEntries((list as JournalEntry[]) ?? []))
      .catch((e: unknown) => alive && setError(e instanceof ApiError ? (e.detail ?? e.message) : 'The journal read failed.'))
    return () => {
      alive = false
    }
  }, [missionId])

  // Live: the sector's stream writes events; keep only this mission's entries. Open
  // once the first read has landed, seeded with the newest seq it holds, so the
  // refetch fills gaps instead of re-delivering the seed (journal rule 10).
  useEffect(() => {
    if (sectorId === null || entries === null) return
    const sinceSeq = entries.at(-1)?.seq ?? -1
    const off = streamMissionJournal(sectorId, missionId, (entry) => {
      setEntries((prev) => [...(prev ?? []), entry])
    }, { sinceSeq })
    return off
  }, [sectorId, missionId, entries === null])
  useEffect(() => {
    if (sectorId === null) return
    const off = streamMissionJournal(sectorId, missionId, (entry) => {
      setEntries((prev) => [...(prev ?? []), entry])
    })
    return off
  }, [sectorId, missionId])

  const closed = entries?.find((e) => e.type === 'mission.closed')

  async function send() {
    if (!text.trim()) return
    try {
      await client.request(`/missions/${missionId}/chat`, { method: 'POST', body: { text: text.trim() } })
      setChatError(null)
      setSent(true)
      setText('')
    } catch (e) {
      // A 409 (no model set, scout.ts:275) is shown verbatim, never hidden.
      setChatError(e instanceof ApiError ? (e.detail ?? e.message) : 'The message failed.')
    }
  }

  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Mission #{missionId}</h1>
      {closed && (
        <p className="mt-1 text-sm text-neutral-500">
          Closed by {String(closed.content.by ?? 'the host')}
          {closed.content.realized?.map((m) => ` · ${m.amount} ${m.asset}`).join('')}
        </p>
      )}
      {error ? (
        <p className="mt-4 text-sm text-red-600">{error}</p>
      ) : !entries ? (
        <p className="mt-4 text-sm text-neutral-500">Loading the journal…</p>
      ) : (
        <>
          <ul className="mt-4 space-y-6">
            {entries.map((e) => {
              const d = drawEntry(e);
              return (
                <li key={e.id} className="border-b border-neutral-200 pb-3 dark:border-neutral-800">
                  <div className="flex items-baseline gap-2">
                    <h3 className="font-medium">{d.title}</h3>
                    <span className="text-sm text-neutral-500">{d.who}</span>
                  </div>
                  {d.body && <p className="mt-1 whitespace-pre-wrap text-base">{d.body}</p>}
                  {(e.type === 'scout.said' || e.type === 'scout.answered') && <RatingControls entry={e} missionId={missionId} />}
                </li>
              );
            })}
          </ul>
          <div className="mt-6">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-neutral-300 p-2 dark:border-neutral-700 dark:bg-neutral-900"
              placeholder="Talk to the scout…"
            />
            {chatError && <p className="mt-1 text-sm text-red-600">{chatError}</p>}
            {sent && !chatError && <p className="mt-1 text-sm text-emerald-600">Sent.</p>}
            <button onClick={() => void send()} className="mt-2 rounded-md bg-neutral-900 px-4 py-2 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900">
              Send
            </button>
          </div>
        </>
      )}
    </main>
  )
}
