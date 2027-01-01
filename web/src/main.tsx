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

// Someone signed in or out in another tab, or this tab got the token of someone else: it still shows the person before.
window.addEventListener('storage', ({ key }) => {
  if (key === OWNER_KEY) window.location.reload()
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
