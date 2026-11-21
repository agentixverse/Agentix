import { RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { captureToken, setUnauthenticatedHandler } from './api/client'
import { getRouter } from './router'

// First thing, before any request: hand the token over, strip it from the address.
captureToken()

const router = getRouter()
// A 401 clears the token and shows the first-run screen (plan Q4).
setUnauthenticatedHandler(() => {
  void router.navigate({ to: '/welcome' })
})

createRoot(document.getElementById('root')!).render(
  <RouterProvider router={router} />, 
)
