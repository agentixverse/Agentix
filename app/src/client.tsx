import { RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { captureToken, setUnauthenticatedHandler } from './api/client'
import { getRouter } from './router'

// First thing, before any request: hand the token over, strip it from the address.
captureToken()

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
});

createRoot(document.getElementById('root')!).render(
  <RouterProvider router={router} />, 
)
