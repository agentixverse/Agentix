import { useEffect, useState } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'

export const Route = createFileRoute('/welcome')({ component: Welcome })

// The first-run screen (9.1 A6, plan Q5): the glossary's words for the three
// things — a tradespace, a sector, an orb — then a walk in. Shown until
// dismissed (localStorage `welcomeDismissed`); the dismissal is the only thing
// persisted here.
const SLIDES = [
  {
    title: 'A tradespace',
    body: "Everything one person has in Agentix: every sector, every installed thread and every template, with the tradespace's own policy.",
  },
  {
    title: 'A sector',
    body: 'A place of its own to trade in, either paper or live for its whole life. It holds orbs, deployments, missions, a policy and one record.',
  },
  {
    title: 'An orb',
    body: 'One account where money sits, such as a Binance account or a wallet on a chain. Made by exactly one network thread.',
  },
]


function Welcome() {
  const [index, setIndex] = useState(0)
  const navigate = useNavigate()
  const dismissedAt = (() => {
    try {
      return Number(localStorage.getItem('welcomeDismissed') || 0)
    } catch {
      return 0
    }
  })()

  useEffect(() => {
    if (dismissedAt) {
      void navigate({ to: '/sectors' })
    }
  }, [dismissedAt, navigate])

  const dismiss = () => {
    try {
      localStorage.setItem('welcomeDismissed', String(Date.now()))
    } catch {}
  }

  const slide = SLIDES[index]
  const last = index === SLIDES.length - 1

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center p-8">
      <p className="text-sm text-neutral-500">{`Slide ${index + 1} of ${SLIDES.length}`}</p>
      <section className="mt-4 w-full rounded-xl border border-neutral-200 bg-white p-8 text-center dark:border-neutral-800 dark:bg-neutral-900">
        <h1 className="text-2xl font-semibold">{slide.title}</h1>
        <p className="mt-4 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">{slide.body}</p>
        <div className="mt-8 flex items-center justify-between">
          <button
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            disabled={index === 0}
            className="text-sm text-neutral-500 hover:underline disabled:opacity-40"
          >
            Back
          </button>
          {last ? (
            <Link to="/sectors" onClick={dismiss} className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900">
              Walk in
            </Link>
          ) : (
            <button onClick={() => setIndex((i) => i + 1)} className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900">
              Next
            </button>
          )}
        </div>
      </section>
      <p className="mt-6 text-xs text-neutral-500">
        No token here — open the address the host printed to reach your own machine.
      </p>
    </main>
  )
}
