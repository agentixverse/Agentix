import { Outlet, createRootRoute } from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import AppSidebar from '../components/app-sidebar'
import '../styles.css'

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})

export const Route = createRootRoute({
  component: RootLayout,
})

function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <div className="flex min-h-screen font-sans antialiased">
        <AppSidebar />
        <div className="flex-1">
          <Outlet />
        </div>
      </div>
    </QueryClientProvider>
  )
}
