import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { rowLine, summaryLine, type Report } from '../../controls/agx'

export const Route = createFileRoute('/controls/agx')({ component: Agx })

// The agx report page (9.3 C7): the person opens a saved `agx test --json`
// report; the file is read in the browser only — no path is taken on the
// host. Every check is a row: name, status, detail.
function Agx() {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Thread tests</h1>
      <p className="text-sm text-neutral-500">
        Open a report saved by <code className="font-mono">agx test --json</code> — it is read on this computer only, never sent anywhere.
      </p>
      <input
        type="file"
        accept=".json,application/json"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          try {
            const parsed = JSON.parse(await file.text()) as Report
            setReport(parsed)
            setError('')
          } catch {
            setReport(null)
            setError('That file is not a readable report.')
          }
        }}
        className="text-sm"
      />
      {error && <p className="text-xs text-red-600">{error}</p>}
      {report && (
        <section className="flex flex-col gap-2">
          <p className="text-sm">
            <strong>{report.thread}</strong> — {summaryLine(report)}
          </p>
          <ul className="flex flex-col gap-1">
            {report.checks.map((check) => (
              <li key={rowLine(check)} className="rounded-md border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700">
                {rowLine(check)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  )
}
