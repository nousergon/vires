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
// The request under way, shared by all calls, so that no older answer comes after a newer one.
let asking: Promise<string | null> | null = null
// Goes up at a sign-out: an answer to a request from before it is about the person before.
let session = 0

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
  if (!asking) {
    const mine = ask().finally(() => {
      if (asking === mine) asking = null
    })
    asking = mine
  }
  return asking
}

async function ask(): Promise<string | null> {
  const asked = session
  try {
    const res = await fetch(`${AUTH_URL}/api/auth/token`, { credentials: 'include' })
    const body = res.ok ? ((await res.json()) as { token: string }) : null
    if (asked !== session) throw new Error('signed out meanwhile')
    if (res.status === 401) {
      cached = null
      failed = { at: Date.now() }
      clearOwner()
      return null
    }
    if (!body) throw new Error(`token mint failed: ${res.status}`)
    const { token } = body
    const { exp, sub } = decodeJwt(token)
    if (typeof exp !== 'number') throw new Error('token mint failed: no expiry')
    if (!sub) throw new Error('token mint failed: no person')
    cached = { value: token, exp }
    setOwner(sub)
    return token
  } catch (cause) {
    // The owner stays: the app still knows the person without a connection.
    const error = new Error('The sign-in service gave no usable answer', { cause })
    if (asked === session) {
      cached = null
      failed = { at: Date.now(), error }
    }
    throw error
  }
}

export function clearIdentityToken(): void {
  session++
  asking = null
  cached = null
  failed = null
  clearOwner()
}
