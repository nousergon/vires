// Short-lived identity JWT for Vires's own API.
//
// The shared nousergon-auth session lives in a cross-subdomain cookie the
// FastAPI backend can't verify directly; instead the SPA mints a 15-minute
// JWT from GET /api/auth/token (authenticated by that cookie) and attaches it
// as `Authorization: Bearer` on every /api call. Cached until shortly before
// expiry; refreshed off the still-live session cookie.

import { decodeJwt } from 'jose'
import { AUTH_URL } from './authClient'
import { clearOwner, setOwner } from './owner'

let cached: { value: string; exp: number } | null = null
// How and when the last try ended, if not with a token. Without an error it was a clear no.
let failed: { at: number; error?: Error } | null = null
// The request under way. Every caller waits for the same one: of two, the older could answer last and bring back the
// person before.
let underWay: Promise<string | null> | null = null
// Ends that request at a sign-out: a late answer would undo it.
let untilSignOut = new AbortController()

// Refresh when less than a minute of validity remains — a token that expires
// mid-request is a pointless 401 round-trip.
const REFRESH_MARGIN_MS = 60_000
// After a try without a token, don't ask again on every single API call: until
// then each call gets the same end.
const RETRY_BACKOFF_MS = 30_000

/** A token, or `null` when the service clearly says that nobody is signed in. Throws when it can't tell. */
export async function getIdentityToken(): Promise<string | null> {
  const now = Date.now()
  if (cached && cached.exp * 1000 - now > REFRESH_MARGIN_MS) return cached.value
  if (failed && now - failed.at < RETRY_BACKOFF_MS) {
    if (failed.error) throw failed.error
    return null
  }
  const { signal } = untilSignOut
  underWay ??= requestToken(signal).finally(() => {
    if (!signal.aborted) underWay = null
  })
  return underWay
}

async function requestToken(signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(`${AUTH_URL}/api/auth/token`, { credentials: 'include', signal })
    signal.throwIfAborted()
    if (res.status === 401) {
      cached = null
      failed = { at: Date.now() }
      clearOwner()
      return null
    }
    if (!res.ok) throw new Error(`token mint failed: ${res.status}`)
    const { token } = (await res.json()) as { token: string }
    signal.throwIfAborted()
    const { exp, sub } = decodeJwt(token)
    if (typeof exp !== 'number') throw new Error('token mint failed: no expiry')
    if (typeof sub !== 'string' || !sub) throw new Error('token mint failed: no person')
    cached = { value: token, exp }
    setOwner(sub)
    return token
  } catch (cause) {
    const error = new Error('The sign-in service gave no usable answer', { cause })
    if (signal.aborted) throw error
    cached = null
    failed = { at: Date.now(), error }
    throw error
  }
}

/** Lets the next call ask again at once. Who is signed in stays. */
export function skipBackoff(): void {
  failed = null
}

/** For a sign-out. */
export function clearIdentityToken(): void {
  untilSignOut.abort()
  untilSignOut = new AbortController()
  underWay = null
  cached = null
  failed = null
  clearOwner()
}
