// Logging a set and changing it, also without a connection.
//
// logSetOfflineFirst() gives the set an id, stores it in IndexedDB and sends it. A set leaves the phone when the server
// has it; drainQueue() sends the others again. The server knows the id, so a set that arrives twice is saved once.
// changeSetOfflineFirst() stores new values of a set that the server has. drainQueue() sends them, after the sets.
// Only the page sends (components/WaitingSets.tsx): the service worker has no sign-in token.

import type { SetUpdate } from '../../../shared/workout'
import { api, type SetEntry, type WorkoutSession } from './api'
import {
  enqueue, enqueueChange, isChange, listPending, remove, removeChange,
  type Pending, type PendingChange, type PendingSet, type QueueBackend,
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

// A bad connection can leave a request without an end. The service worker waits for the server as long.
const SEND_LIMIT_MS = 5_000

async function withinLimit<T>(send: (limit: AbortSignal) => Promise<T>): Promise<T> {
  // The request ends too, or it could still arrive after a newer one.
  const limit = AbortSignal.timeout(SEND_LIMIT_MS)
  const over = new Promise<never>((_, reject) => limit.addEventListener('abort', () => reject(limit.reason)))
  return Promise.race([send(limit), over])
}

const sendChange = ({ sessionId, seId, setId, fields }: PendingChange) =>
  withinLimit((limit) => api.updateSet(sessionId, seId, setId, fields, limit))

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
      const set = await withinLimit((limit) => api.logSet(sessionId, seId, entry.body, limit))
      if (stored) await remove(clientUuid, backend)
      return { queued: false, set }
    } catch {
      // It waits.
    }
  }
  if (!stored) throw new Error("there is no connection, and this phone can't store it.")
  return { queued: true }
}


// One at a time, or an older value of a set could reach the server after a newer one.
let sending: Promise<unknown> = Promise.resolve()
function inTurn<T>(send: () => Promise<T>): Promise<T> {
  const mine = sending.then(send)
  sending = mine.catch(() => undefined)
  return mine
}

/** The changes that wait. Where the phone has no storage, nothing can wait. */
export const waitingChanges = async (backend?: QueueBackend) =>
  (await listPending(backend).catch((): Pending[] => [])).filter(isChange)

/**
 * Stores new values of a set on the phone. `queued`: they wait there, and drainQueue() sends them.
 * Without storage they are sent at once, and it throws when the server doesn't take them.
 */
export async function changeSetOfflineFirst(
  sessionId: number,
  seId: number,
  setId: number,
  fields: SetUpdate,
  backend?: QueueBackend,
): Promise<{ queued: boolean }> {
  // A value that is left out must not take the place of one that waits.
  const given = Object.entries(fields).filter(([, value]) => value !== undefined)
  if (given.length === 0) return { queued: false }
  const change: PendingChange = {
    clientUuid: `change-${setId}`,
    sessionId,
    seId,
    setId,
    fields: Object.fromEntries(given),
    version: newUuid(),
    enqueuedAt: Date.now(),
  }
  try {
    await enqueueChange(change, backend)
    return { queued: true }
  } catch {
    // Below.
  }
  if (!online()) throw new Error("there is no connection, and this phone can't store it.")
  await inTurn(async () => {
    // A full phone can still hold an older change, which would undo this one when it is sent.
    const waiting = (await waitingChanges(backend)).find((one) => one.setId === setId)
    await sendChange({ ...change, fields: { ...waiting?.fields, ...change.fields } })
    if (waiting) await removeChange(waiting, backend)
  })
  return { queued: false }
}

/** Sends the waiting changes of one workout. Throws at the first that the server doesn't take, unless its set is gone. */
export function sendChangesOf(sessionId: number, backend?: QueueBackend): Promise<void> {
  return inTurn(async () => {
    for (const change of await waitingChanges(backend))
      if (change.sessionId === sessionId) {
        try {
          await sendChange(change)
        } catch (error) {
          // It stays, and WaitingSets.tsx shows it. A set that was deleted can't look undone.
          if (error instanceof Error && error.message.startsWith('404')) continue
          throw error
        }
        await removeChange(change, backend)
      }
  })
}

/** The workout as it will be once the waiting changes are on the server. */
export function withChanges(workout: WorkoutSession, waiting: PendingChange[]): WorkoutSession {
  const bySet = new Map(waiting.map((change) => [change.setId, change]))
  return {
    ...workout,
    exercises: workout.exercises.map((item) => ({
      ...item,
      sets: item.sets.map((set) => {
        const change = bySet.get(set.id)
        if (!change) return set
        const { done, ...values } = change.fields
        const completed_at =
          done == null ? set.completed_at : done ? (set.completed_at ?? new Date(change.enqueuedAt).toISOString()) : null
        return { ...set, ...values, completed_at }
      }),
    })),
  }
}

/** A workout from the server with the waiting changes over it. */
export async function loadWorkout(id: number, backend?: QueueBackend): Promise<WorkoutSession> {
  // Before and after: a change can be sent or stored while the server answers.
  const before = await waitingChanges(backend)
  const workout = await api.getWorkout(id)
  return withChanges(withChanges(workout, before), await waitingChanges(backend))
}

/** Sends everything that waits once: the sets, then the changes, the oldest first. What the server doesn't take stays. */
export function drainQueue(backend?: QueueBackend): Promise<{ sent: number; waiting: number }> {
  return inTurn(async () => {
    const all = await listPending(backend)
    // Asking for a sign-in token now would fail, and hold up the next one when the connection is back.
    if (!online()) return { sent: 0, waiting: all.length }
    let sent = 0
    for (const entry of all.sort((a, b) => Number(isChange(a)) - Number(isChange(b)))) {
      try {
        if (isChange(entry)) {
          await sendChange(entry)
          await removeChange(entry, backend)
        } else {
          await withinLimit((limit) => api.logSet(entry.sessionId, entry.seId, entry.body, limit))
          await remove(entry.clientUuid, backend)
        }
        sent++
      } catch (error) {
        // WaitingSets.tsx shows it.
        if (error instanceof DOMException && error.name === 'TimeoutError') break
      }
    }
    return { sent, waiting: (await listPending(backend)).length }
  })
}
