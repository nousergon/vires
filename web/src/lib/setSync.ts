// Logging a set, also without a connection.
//
// logSetOfflineFirst() gives the set an id and sends it. If that fails, the set waits in IndexedDB, and drainQueue() sends
// it when the app opens or the connection is back. The server knows the id, so a set that arrives twice is saved once.
// Only the page sends: the service worker has no sign-in token.

import { api, type SetEntry } from './api'
import {
  enqueue,
  listPending,
  markFailed,
  remove,
  type PendingSet,
  type QueueBackend,
} from './setQueue'

export interface LogSetBody {
  reps?: number | null
  weight?: number | null
  rpe?: number | null
  duration_seconds?: number | null
  is_warmup?: boolean
  done?: boolean
}

function newUuid(): string {
  // crypto.randomUUID() is available in every SW-capable browser and in Node
  // 19+/jsdom's webcrypto.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // crypto.getRandomValues has near-universal support (predates randomUUID by
  // a decade) — build a UUID v4 manually from it rather than falling back to
  // Math.random()/Date.now(), which is not cryptographically secure: a
  // predictable client_uuid lets one client's dedup key collide with or be
  // guessed for another's, corrupting the server-side dedup this ID exists
  // for (CodeQL js/insecure-randomness).
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40 // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80 // variant 10
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  throw new Error('vires: no secure random source available to mint a client_uuid')
}

function online(): boolean {
  // Treat "unknown" (no navigator) as online — the POST is the real test.
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

// Log a set, offline-first. When online, POSTs immediately (carrying the UUID
// so a later manual retry is still idempotent). When offline or the POST fails,
// enqueues and returns queued:true so the UI can
// show the set as pending rather than erroring.
export async function logSetOfflineFirst(
  sessionId: number,
  seId: number,
  body: LogSetBody,
  backend?: QueueBackend,
): Promise<{ queued: boolean; set?: SetEntry }> {
  const clientUuid = newUuid()
  const fullBody = { ...body, client_uuid: clientUuid }

  if (online()) {
    try {
      const set = await api.logSet(sessionId, seId, fullBody)
      return { queued: false, set }
    } catch {
      // fall through to enqueue — network blip or server down mid-session
    }
  }

  const entry: PendingSet = {
    clientUuid,
    sessionId,
    seId,
    body: fullBody,
    enqueuedAt: Date.now(),
    attempts: 0,
    nextAttemptAt: 0,
  }
  await enqueue(entry, backend)
  return { queued: true }
}

// Send every waiting set that is due.
// - saved: it leaves the queue
// - refused for good (the workout is gone, the values are wrong): it leaves too, or it would be sent forever
// - anything else (no connection, not signed in, server down): it waits longer each time, and is never given up
// api.ts starts an error with the status. 401, 408 and 429 pass.
const REFUSED = /^4(?!01|08|29)\d\d:/

export async function drainQueue(
  now: number = Date.now(),
  backend?: QueueBackend,
): Promise<{ synced: number; failed: number; dropped: number; remaining: number }> {
  const pending = await listPending(backend)
  let synced = 0
  let failed = 0
  let dropped = 0

  for (const entry of pending) {
    if (entry.nextAttemptAt > now) continue // backing off
    try {
      await api.logSet(entry.sessionId, entry.seId, entry.body)
      await remove(entry.clientUuid, backend)
      synced++
    } catch (error) {
      if (error instanceof Error && REFUSED.test(error.message)) {
        await remove(entry.clientUuid, backend)
        dropped++
        console.warn(`[vires] the server refused set ${entry.clientUuid}: ${error.message}`)
      } else {
        await markFailed(entry, now, backend)
        failed++
      }
    }
  }

  const remaining = (await listPending(backend)).length
  return { synced, failed, dropped, remaining }
}

// Sends what waits, now and whenever the connection is back. Call once at startup.
let onlineListenerAttached = false
export function installOnlineReplay(): void {
  if (onlineListenerAttached) return
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  onlineListenerAttached = true
  if (globalThis.indexedDB) void drainQueue().catch(() => {})
  window.addEventListener('online', () => {
    void drainQueue().catch(() => {})
  })
}

// Test-only reset so the listener guard doesn't leak across test files.
export function _resetOnlineReplayForTests(): void {
  onlineListenerAttached = false
}
