// Durable, offline-first queue of pending set-log writes.
//
// DESIGN — append-wins with client-generated set UUIDs:
// every logged set is an immutable append keyed by a client-minted
// `crypto.randomUUID()`. It is stored here before it is sent, and leaves when
// the server has it. The page replays what is left, and the server dedupes on
// the UUID so a replay is idempotent.
//
// The store is abstracted behind a tiny async KV `QueueBackend` so the same
// logic runs on real IndexedDB in the browser AND on an in-memory backend under
// Vitest/jsdom (which has no usable IndexedDB). Nothing here touches the DOM.

import type { SetUpdate } from '../../../shared/workout'

export interface PendingSet {
  // Client-generated UUID — the primary key AND the server-side dedup key.
  clientUuid: string
  // Where the set belongs. Recorded at enqueue time from the live session.
  sessionId: number
  seId: number
  // The POST body (already in the account's display units, matching api.logSet).
  body: {
    reps?: number | null
    weight?: number | null
    rpe?: number | null
    duration_seconds?: number | null
    is_warmup?: boolean
    done?: boolean
    client_uuid: string
  }
  // For the order.
  enqueuedAt: number
}

/** New values of a set that the server has already, such as its check mark. A set has one entry at most. */
export interface PendingChange {
  clientUuid: `change-${number}`
  sessionId: number
  seId: number
  setId: number
  fields: SetUpdate
  // New with every change, so that a newer one isn't taken for the one that was just sent.
  version: string
  enqueuedAt: number
}

export type Pending = PendingSet | PendingChange
/** The set's number alone isn't enough: the database gives the number of a deleted row to a new one. */
type WhichSet = Pick<PendingChange, 'sessionId' | 'seId' | 'setId'>
export const isSameSet = (a: WhichSet, b: WhichSet) =>
  a.setId === b.setId && a.seId === b.seId && a.sessionId === b.sessionId

export const isChange = (entry: Pending): entry is PendingChange => 'setId' in entry

// Minimal async key/value surface the queue needs. Keys are clientUuid.
export interface QueueBackend {
  getAll(): Promise<Pending[]>
  put(entry: Pending): Promise<void>
  delete(clientUuid: string): Promise<void>
  /** Stores what `next` makes of the entry, or deletes it for `undefined`, in one step that nothing else comes between. */
  update(clientUuid: string, next: (entry?: Pending) => Pending | undefined): Promise<void>
}

export const DB_NAME = 'vires-offline'
export const STORE_NAME = 'pending-sets'
export const DB_VERSION = 1

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'clientUuid' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE_NAME, mode)
        const store = t.objectStore(STORE_NAME)
        const req = run(store)
        t.oncomplete = () => {
          db.close()
          resolve(req.result)
        }
        // Also when the phone is full: that ends the transaction without an error event.
        t.onabort = () => {
          db.close()
          reject(t.error)
        }
      }),
  )
}

export const idbBackend: QueueBackend = {
  // A browser without IndexedDB never stored anything. A read that fails is an error, because something may wait.
  getAll: async () =>
    typeof indexedDB === 'undefined' ? [] : tx('readonly', (s) => s.getAll() as IDBRequest<Pending[]>),
  put: (entry) => tx('readwrite', (s) => s.put(entry)).then(() => undefined),
  delete: (clientUuid) => tx('readwrite', (s) => s.delete(clientUuid)).then(() => undefined),
  update: (clientUuid, next) =>
    tx('readwrite', (s) => {
      const entry = s.get(clientUuid) as IDBRequest<Pending | undefined>
      entry.onsuccess = () => {
        const changed = next(entry.result)
        if (changed) s.put(changed)
        else s.delete(clientUuid)
      }
      return entry
    }).then(() => undefined),
}

// ---- queue operations (backend-agnostic) ---------------------------------- //
export function defaultBackend(): QueueBackend {
  return idbBackend
}

export async function enqueue(
  entry: PendingSet,
  backend: QueueBackend = defaultBackend(),
): Promise<void> {
  await backend.put(entry)
}

export async function listPending(backend: QueueBackend = defaultBackend()): Promise<Pending[]> {
  const all = await backend.getAll()
  // Oldest first — replay in the order the user logged them.
  return all.slice().sort((a, b) => a.enqueuedAt - b.enqueuedAt)
}

/** Lays a change over the one of the same set that waits already, field by field. */
export async function enqueueChange(
  change: PendingChange,
  backend: QueueBackend = defaultBackend(),
): Promise<void> {
  await backend.update(change.clientUuid, (waiting) =>
    waiting && isChange(waiting) && isSameSet(waiting, change) ? { ...change, fields: { ...waiting.fields, ...change.fields } } : change,
  )
}

/** Removes a change that the server has, unless a newer one took its place meanwhile. */
export async function removeChange(
  { clientUuid, version }: PendingChange,
  backend: QueueBackend = defaultBackend(),
): Promise<void> {
  await backend.update(clientUuid, (waiting) =>
    waiting && isChange(waiting) && waiting.version !== version ? waiting : undefined,
  )
}

export async function remove(
  clientUuid: string,
  backend: QueueBackend = defaultBackend(),
): Promise<void> {
  await backend.delete(clientUuid)
}
