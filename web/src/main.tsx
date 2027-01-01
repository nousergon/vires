import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import App from './App.tsx'
import { canonicalRedirect } from './lib/canonicalHost'
import { OWNER_KEY } from './lib/owner'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } },
})

// The owner changed in another tab: this one would go on with the first person's token and data.
window.addEventListener('storage', (e) => {
  if (e.key === OWNER_KEY) window.location.reload()
})

const redirectTo = canonicalRedirect(window.location)
if (redirectTo) window.location.replace(redirectTo)
else createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* The app is canonically served under /app. basename on
          the router — NOT Vite `base` — so the PWA service worker keeps its
          existing `/` scope (already-installed PWAs don't migrate scopes). */}
      <BrowserRouter basename="/app">
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
