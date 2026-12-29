// Short-lived identity JWT for Vires's own API.
//
// The shared nousergon-auth session lives in a cross-subdomain cookie the
// FastAPI backend can't verify directly; instead the SPA mints a 15-minute
// JWT from GET /api/auth/token (authenticated by that cookie) and attaches it
// as `Authorization: Bearer` on every /api call. Cached until shortly before
// expiry; refreshed off the still-live session cookie.

import { AUTH_URL } from './authClient'

/** How long to wait for the service before the app goes on without a token. */
const PATIENCE_MS = 5_000

let cached: { value: string; exp: number } | null = null
let failedAt = 0

// Refresh when less than a minute of validity remains — a token that expires
// mid-request is a pointless 401 round-trip.
const REFRESH_MARGIN_MS = 60_000
// Not signed in to the shared service: don't ask again on every single API call.
const RETRY_BACKOFF_MS = 30_000

/** `null` when the service says that nobody is signed in, `undefined` when it can't say. */
export async function getIdentityToken(): Promise<string | null | undefined> {
  const now = Date.now()
  if (cached && cached.exp * 1000 - now > REFRESH_MARGIN_MS) return cached.value
  if (now - failedAt < RETRY_BACKOFF_MS) return null
  try {
    const res = await fetch(`${AUTH_URL}/api/auth/token`, {
      credentials: 'include',
      signal: AbortSignal.timeout(PATIENCE_MS),
    })
    if (res.status === 401) {
      cached = null
      failedAt = now
      return null
    }
    if (!res.ok) throw new Error(`token mint failed: ${res.status}`)
    const { token } = (await res.json()) as { token: string }
    const payload = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')
    const { exp } = JSON.parse(atob(payload)) as { exp: number }
    cached = { value: token, exp }
    return token
  } catch {
    // The request goes out anyway: without a connection, the service worker answers it.
    return undefined
  }
}

export function clearIdentityToken(): void {
  cached = null
  failedAt = 0
}
