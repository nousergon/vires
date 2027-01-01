import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../lib/useAuth'
import { Button, Spinner } from './ui'

// Gates every tabbed-app route on a valid session. `/login` and
// `/auth/verify` are public and never pass through here (see App.tsx).
// Its own file (not inlined in App.tsx) so it's testable without pulling in
// vite-plugin-pwa's virtual module, which vitest's config deliberately
// excludes (see vitest.config.ts) — App.tsx itself is untestable directly.
export default function RequireAuth({ children }: { children: ReactNode }) {
  const { me, isLoading, failed, retry } = useAuth()
  const location = useLocation()
  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    )
  }
  if (failed && !me) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-4 text-center">
        <p className="text-sm text-slate-400">Vires can't check your sign-in right now.</p>
        <Button onClick={retry}>Try again</Button>
      </div>
    )
  }
  // A failed magic-link verify (used/expired token) redirects here with
  // `?error=...` (see nousergon-auth's magic-link plugin) — carry it through
  // to `/login` instead of dropping it, or a dead link just silently
  // re-shows the login form with no explanation (vires-ops incident 2026-07-20).
  if (!me) return <Navigate to={`/login${location.search}`} replace />
  return <>{children}</>
}
