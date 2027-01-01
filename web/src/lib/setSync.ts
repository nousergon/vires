// Logging a set, also without a connection.
//
// logSetOfflineFirst() gives the set an id, stores it in IndexedDB and sends it. A set leaves the phone when the server
// has it; drainQueue() sends the others again. The server knows the id, so a set that arrives twice is saved once.
// Only the page sends (components/WaitingSets.tsx): the service worker has no sign-in token.

import { api, type SetEntry } from './api'
import { owner } from './owner'
import { enqueue, listPending, remove, type PendingSet, type QueueBackend } from './setQueue'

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

/** Stores a set and sends it. `queued` if it still waits on the phone. Throws when it is neither there nor on the server. */
export async function logSetOfflineFirst(
  sessionId: number,
  seId: number,
  body: LogSetBody,
  backend?: QueueBackend,
): Promise<{ queued: boolean; set?: SetEntry }> {
  const clientUuid = newUuid()
  // Read once: who is signed in can change while the set is stored and sent.
  const loggedBy = owner()
  const entry: PendingSet = {
    clientUuid,
    owner: loggedBy ?? undefined,
    sessionId,
    seId,
    body: { ...body, client_uuid: clientUuid },
    enqueuedAt: Date.now(),
  }
  // Before it is sent: an ended session or a closed page can stop everything after that.
  // Without an owner it isn't stored: the next person here would get it.
  const stored = loggedBy !== null && await enqueue(entry, backend).then(
    () => true,
    () => false,
  )
  if (online()) {
    try {
      const set = await api.logSet(sessionId, seId, entry.body, loggedBy)
      if (stored) await remove(clientUuid, backend)
      return { queued: false, set }
    } catch {
      // It waits.
    }
  }
  if (!stored) throw new Error("there is no connection, and this phone can't store it.")
  return { queued: true }
}

/**
 * Sends every waiting set of the current owner once, the oldest first. Whatever the server answers, a set that it
 * doesn't have stays. `owner` is whose sets `waiting` counts, if there are any.
 */
export async function drainQueue(
  backend?: QueueBackend,
): Promise<{ sent: number; waiting: number; owner?: string | null }> {
  const sets = await listPending(backend)
  // Asking for a sign-in token now would fail, and hold up the next one when the connection is back.
  if (!online()) return { sent: 0, waiting: sets.length, owner: sets[0]?.owner }
  let sent = 0
  for (const { clientUuid, sessionId, seId, body, owner } of sets) {
    try {
      await api.logSet(sessionId, seId, body, owner)
      await remove(clientUuid, backend)
      sent++
    } catch {
      // WaitingSets.tsx shows it.
    }
  }
  // Counted again: someone else can be signed in by now.
  const left = await listPending(backend)
  return { sent, waiting: left.length, owner: left[0]?.owner }
}
