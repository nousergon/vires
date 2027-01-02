// Logging a set and changing it, also without a connection.
//
// logSetOfflineFirst() gives the set an id, stores it in IndexedDB and sends it. A set leaves the phone when the server
// has it; drainQueue() sends the others again. The server knows the id, so a set that arrives twice is saved once.
// changeSetOfflineFirst() stores new values of a set that the server has. drainQueue() sends them, after the sets.
// Only the page sends (components/WaitingSets.tsx): the service worker has no sign-in token.

import { SetUpdate } from '../../../shared/workout'
import { ApiError, api, FetchError, type SetEntry, type WorkoutSession } from './api'
import {
  enqueue, enqueueChange, isChange, listPending, remove, removeEntry,
  type Pending, type PendingChange, type PendingSet, type QueueBackend,
} from './setQueue'
import { PhoneError } from './writeFailure'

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
    } catch {
      // It waits.
    }
  }
  if (!stored) throw new PhoneError("There is no connection, and this phone can't store it.")
  return { queued: true }
}

/** One at a time, in all tabs. Else an older value of a set could reach the server after a newer one. */
const inTurn = <T>(work: () => Promise<T>) => navigator.locks.request('vires-sending', work)

/** Sends one entry. It leaves the phone when the server has it. */
async function send(entry: Pending, backend?: QueueBackend): Promise<void> {
  if (isChange(entry)) {
    try {
      await api.updateSet(entry.sessionId, entry.seId, entry.setId, entry.fields)
    } catch (error) {
      // The set was deleted, so nothing is left to change. A workout that isn't found can be another person's: that stays.
      if (!(error instanceof ApiError && error.status === 404 && /^(Set|Exercise) not/.test(String(error.detail)))) throw error
    }
  } else await api.logSet(entry.sessionId, entry.seId, entry.body)
  await removeEntry(entry, backend)
}

/** Sends what `wanted` picks, each once: the sets, then the changes, the oldest first. `failed` says whether to go on. */
async function sendEach(
  wanted: (entry: Pending) => boolean,
  failed: (error: unknown) => boolean,
  backend?: QueueBackend,
): Promise<number> {
  const tried = new Set<string>()
  const id = (entry: Pending) => (isChange(entry) ? entry.version : entry.clientUuid)
  for (let sent = 0; ; ) {
    // Read again each time: meanwhile one can be added, changed or removed.
    const left = (await listPending(backend)).filter((entry) => wanted(entry) && !tried.has(id(entry)))
    const next = left.find((entry) => !isChange(entry)) ?? left[0]
    if (!next) return sent
    tried.add(id(next))
    try {
      await send(next, backend)
      sent++
    } catch (error) {
      if (!failed(error)) return sent
    }
  }
}

export const waitingChanges = async (backend?: QueueBackend) => (await listPending(backend)).filter(isChange)

/** Stores new values of a set on the phone. drainQueue() sends them, and nothing else does. Throws when it can't store them. */
export async function changeSetOfflineFirst(
  sessionId: number,
  seId: number,
  set: Pick<SetEntry, 'id' | 'client_uuid'>,
  fields: SetUpdate,
  backend?: QueueBackend,
): Promise<void> {
  // A value that is left out must not take the place of one that waits.
  const given = Object.entries(fields).filter(([, value]) => value !== undefined)
  if (given.length === 0) return
  // The server would refuse it each time, and with it every later change of this set.
  if (!SetUpdate.safeParse(fields).success) throw new PhoneError('Reps and seconds are whole numbers.')
  const change: PendingChange = {
    clientUuid: `change-${set.client_uuid ?? set.id}`,
    sessionId,
    seId,
    setId: set.id,
    fields: { ...Object.fromEntries(given), client_uuid: set.client_uuid ?? null },
    version: newUuid(),
    enqueuedAt: Date.now(),
  }
  await enqueueChange(change, backend).catch(() => {
    throw new PhoneError("This phone can't store it.")
  })
}

const PATIENCE_MS = 5000

/** Sends the waiting changes of one workout. Throws when one of them isn't on the server after 5 seconds. */
export async function sendChangesOf(sessionId: number, backend?: QueueBackend): Promise<void> {
  const sending = inTurn(() =>
    sendEach((entry) => isChange(entry) && entry.sessionId === sessionId, (error) => {
      throw error
    }, backend),
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  // This ends the waiting, not the request. Ending that wouldn't take back what the server got.
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PhoneError("Vires doesn't answer.")), PATIENCE_MS)
  })
  await Promise.race([sending, late]).finally(() => clearTimeout(timer))
}

/** The workout as it will be once the waiting changes are on the server. */
export function withChanges(workout: WorkoutSession, waiting: PendingChange[]): WorkoutSession {
  return {
    ...workout,
    exercises: workout.exercises.map((item) => ({
      ...item,
      sets: item.sets.map((set) => {
        const change = waiting.find((one) => one.setId === set.id && one.fields.client_uuid === (set.client_uuid ?? null))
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

/** Sends everything that waits. What the server doesn't take stays. */
export function drainQueue(backend?: QueueBackend): Promise<{ sent: number; waiting: number }> {
  return inTurn(async () => {
    // Asking for a sign-in token without a connection would fail, and hold up the next one when it is back.
    // WaitingSets.tsx shows a failure. Where `fetch` got no answer, the others would only wait for theirs.
    const sent = online() ? await sendEach(() => true, (error) => !(error instanceof FetchError), backend) : 0
    return { sent, waiting: (await listPending(backend)).length }
  })
}
