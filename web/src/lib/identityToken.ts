// Short-lived identity JWT for Vires's own API.
//
// The shared nousergon-auth session lives in a cross-subdomain cookie the
// FastAPI backend can't verify directly; instead the SPA mints a 15-minute
// JWT from GET /api/auth/token (authenticated by that cookie) and attaches it
// as `Authorization: Bearer` on every /api call. Cached until shortly before
// expiry; refreshed off the still-live session cookie.

import { base64url, decodeJwt, decodeProtectedHeader } from 'jose'
import { AUTH_URL } from './authClient'

interface Answer {
  token: Promise<string | null>
  /** When to ask again. Until the service has answered, everyone waits for the same answer. */
  until: number
}
let answer: Answer | null = null

// Refresh when less than a minute of validity remains — a token that expires
// mid-request is a pointless 401 round-trip.
const REFRESH_MARGIN_MS = 60_000
// After a failed mint (not signed in to the shared service, or it's
// unreachable), don't re-probe on every single API call: until then, each
// caller gets the same "no" or the same failure.
const RETRY_BACKOFF_MS = 30_000

/** The token, or `null` if the service clearly says that nobody is signed in (401). Anything else throws. */
export function getIdentityToken(): Promise<string | null> {
  if (answer && Date.now() < answer.until) return answer.token
  const asked: Answer = { token: mint(), until: Infinity }
  answer = asked
  const backOff = () => {
    asked.until = Date.now() + RETRY_BACKOFF_MS
  }
  asked.token.then((token) => {
    if (token === null) backOff()
    else asked.until = expiry(token) - REFRESH_MARGIN_MS
  }, backOff)
  return asked.token
}

async function mint(): Promise<string | null> {
  const res = await fetch(`${AUTH_URL}/api/auth/token`, { credentials: 'include' })
  if (res.status === 401) return null
  if (!res.ok) throw new Error(`token mint failed: ${res.status}`)
  const { token } = (await res.json()) as { token: string }
  // Each of these throws if its part can't be read: the server would answer 401, which looks like a no.
  decodeProtectedHeader(token)
  expiry(token)
  if (!base64url.decode(token.split('.')[2]).length) throw new Error('token without a signature')
  return token
}

function expiry(token: string): number {
  const { exp } = decodeJwt(token)
  if (typeof exp !== 'number') throw new Error('token without an expiry')
  return exp * 1000
}

export function clearIdentityToken(): void {
  answer = null
}
