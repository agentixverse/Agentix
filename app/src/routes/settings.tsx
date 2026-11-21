import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/settings')({ component: Settings })

// The settings page (9.1 A6, plan Q5): theme only, for now. `theme` is read at
// boot in index.html (the bootstrap that runs before first paint), so writing
// localStorage + data-theme here is the whole surface. Profile and
// notifications wait on decision 37 — one sentence, not a page.
type Mode = 'light' | 'dark' | 'auto'

function apply(mode: Mode) {
  localStorage.setItem('theme', mode)
  const root = document.documentElement
  if (mode === 'auto') {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) root.setAttribute('data-theme', 'dark')
    else root.removeAttribute('data-theme')
  } else {
    root.setAttribute('data-theme', mode)
  }
}

function Settings() {
  const [theme, setTheme] = useState<Mode>(() => {
    const stored = localStorage.getItem('theme')
    return stored === 'light' || stored === 'dark' || stored === 'auto' ? stored : 'auto'
  })

  const choose = (mode: Mode) => {
    setTheme(mode)
    apply(mode)
  }

  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <section className="mt-6 rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <h2 className="text-sm font-semibold">Theme</h2>
        <div className="mt-3 flex gap-4">
          {(['auto', 'light', 'dark'] as const).map((mode) => (
            <label key={mode} className="flex items-center gap-2 text-sm">
              <input type="radio" name="theme" checked={theme === mode} onChange={() => choose(mode)} />
              {mode}
            </label>
          ))}
        </div>
        <p className="mt-3 text-xs text-neutral-500">
          profile and notifications wait on decision 37
        </p>
      </section>
    </main>
  )
}
