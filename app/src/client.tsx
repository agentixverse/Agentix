import { RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { captureToken, setUnauthenticatedHandler } from './api/client'
import { getToken, setToken } from './api/token'
import { getRouter } from './router'

// First thing, before any request: hand the token over, strip it from the address.
captureToken()

async function boot() {
  // Dev-only convenience: when running `bun run dev:app` without `#token=`,
  // read the local host token from the Vite dev middleware so fresh boots
  // don't bounce to /onboarding with 401s. Never present in production builds.
  if (import.meta.env.DEV && !getToken()) {
    try {
      const res = await fetch('/__dev/token')
      if (res.ok) {
        const body = (await res.json()) as { token?: string | null }
        if (body.token) setToken(body.token)
      }
    } catch {
      // Ignore: host may not have written api.token yet.
    }
  }

  if (!import.meta.env.DEV && !getToken()) {
    try {
      const r = await fetch('/__demo/session', {
        headers: { Accept: 'application/json' },
      })
      if (r.ok) setToken('proxy')
    } catch {
      // Standalone host or unauthenticated visitor; normal auth flow handles it.
    }
  }

  const router = getRouter()
  // A 401 clears the token and shows the first-run screen (plan Q4).
  setUnauthenticatedHandler(() => {
    // A 401 also reaches every failing query one after another; navigating on
    // each is fine only when it actually moves us. Without this check, after the
    // token is cleared the first 401 lands on / and every later 401 in the same
    // storm navigates again, re-mounting the first-run screen forever — a sync
    // machine-paced loop that swallows every subsequent click.
    if (router.state.location.pathname !== '/') {
      void router.navigate({ to: '/' })
    }
  })

  createRoot(document.getElementById('root')!).render(
    <RouterProvider router={router} />,
  )
}

void boot()
