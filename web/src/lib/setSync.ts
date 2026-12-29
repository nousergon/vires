// Logging a set, also without a connection.
//
// logSetOfflineFirst() gives the set an id, stores it in IndexedDB and sends it. A set leaves the phone when the server
// has it; drainQueue() sends the others again. The server knows the id, so a set that arrives twice is saved once.
// Only the page sends: the service worker has no sign-in token.

import { api, type SetEntry } from './api'
import { queryClient } from './queryClient'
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

/** The workout is gone, or the values are wrong: sending the set again changes nothing. api.ts begins an error with its status. */
function refused(error: unknown): boolean {
  return error instanceof Error && /^(400|404|422):/.test(error.message)
}
const REFUSED = new Error('the workout is gone or a value is wrong.')

/** Stores a set and sends it. `queued` if it still waits on the phone. Throws when it is neither there nor on the server. */
export async function logSetOfflineFirst(
  sessionId: number,
  seId: number,
  body: LogSetBody,
  backend?: QueueBackend,
): Promise<{ queued: boolean; set?: SetEntry }> {
  const clientUuid = newUuid()
  const entry: PendingSet = {
    clientUuid,
    sessionId,
    seId,
    body: { ...body, client_uuid: clientUuid },
    enqueuedAt: Date.now(),
  }
  // Before it is sent: an ended session or a closed page can stop everything after that.
  const stored = await enqueue(entry, backend).then(
    () => true,
    () => false,
  )
  if (online()) {
    try {
      const set = await api.logSet(sessionId, seId, entry.body)
      if (stored) await remove(clientUuid, backend)
      return { queued: false, set }
    } catch (error) {
      if (refused(error)) {
        if (stored) await remove(clientUuid, backend)
        throw REFUSED
      }
    }
  }
  if (!stored) throw new Error("there is no connection, and this phone can't store it.")
  return { queued: true }
}

/** Sends every waiting set once, the oldest first, and says how many the server took. */
export async function drainQueue(backend?: QueueBackend): Promise<number> {
  let sent = 0
  for (const entry of await listPending(backend)) {
    if (entry.refused) continue
    try {
      await api.logSet(entry.sessionId, entry.seId, entry.body)
      await remove(entry.clientUuid, backend)
      sent++
    } catch (error) {
      if (refused(error)) await enqueue({ ...entry, refused: true }, backend)
    }
  }
  return sent
}

const AGAIN_MS = 60_000

/** Sends what waits: now, when the connection is back, and every minute. Returns how to stop. */
export function installOnlineReplay(backend?: QueueBackend): () => void {
  let sending = false
  const send = async () => {
    if (sending || !online()) return
    sending = true
    try {
      // The pages, and the answers kept for use without a connection, don't have these sets yet.
      if (await drainQueue(backend)) await queryClient.invalidateQueries()
    } catch {
      // WaitingSets.tsx reads the same store, and tells the user that it can't be read.
    } finally {
      sending = false
    }
  }
  void send()
  const timer = setInterval(send, AGAIN_MS)
  window.addEventListener('online', send)
  return () => {
    clearInterval(timer)
    window.removeEventListener('online', send)
  }
}
