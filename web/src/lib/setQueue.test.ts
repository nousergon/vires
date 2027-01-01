import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import {
  enqueue,
  listPending,
  remove,
  type PendingSet,
  type QueueBackend,
} from './setQueue'
import { setOwner } from './owner'

// In-memory backend — jsdom has no usable IndexedDB, and the queue logic is
// backend-agnostic by design, so we exercise it here without a real IDB.
function memBackend(): QueueBackend {
  const map = new Map<string, PendingSet>()
  return {
    getAll: async () => [...map.values()],
    put: async (e) => {
      map.set(e.clientUuid, e)
    },
    delete: async (k) => {
      map.delete(k)
    },
  }
}

function entry(uuid: string, enqueuedAt = Date.now()): PendingSet {
  return {
    clientUuid: uuid,
    sessionId: 1,
    seId: 2,
    body: { reps: 5, client_uuid: uuid },
    enqueuedAt,
  }
}

let backend: QueueBackend
beforeEach(() => {
  backend = memBackend()
})
afterEach(() => vi.restoreAllMocks())

describe('setQueue', () => {
  it('enqueues and lists oldest-first', async () => {
    await enqueue(entry('b', 200), backend)
    await enqueue(entry('a', 100), backend)
    const pending = await listPending(backend)
    expect(pending.map((p) => p.clientUuid)).toEqual(['a', 'b'])
  })

  it('removes', async () => {
    await enqueue(entry('a'), backend)
    await enqueue(entry('b'), backend)
    await remove('a', backend)
    expect((await listPending(backend)).map((p) => p.clientUuid)).toEqual(['b'])
  })

  it('put by clientUuid is idempotent (re-enqueue same UUID does not duplicate)', async () => {
    await enqueue(entry('dup', 100), backend)
    await enqueue(entry('dup', 200), backend)
    expect(await listPending(backend)).toHaveLength(1)
  })

  it("another person on the phone sees or removes someone's waiting sets", async () => {
    await enqueue({ ...entry('a'), owner: 'ann' }, backend)
    await enqueue({ ...entry('b'), owner: 'bob' }, backend)
    const seen = async () => (await listPending(backend)).map((p) => p.clientUuid)
    expect(await seen()).toEqual([]) // nobody is signed in
    setOwner('bob')
    expect(await seen()).toEqual(['b'])
    for (const id of await seen()) await remove(id, backend) // as "Remove" does
    expect(await seen()).toEqual([])
    setOwner('ann')
    expect(await seen()).toEqual(['a'])
  })

  it('a set from before sets had an owner is lost', async () => {
    await enqueue(entry('old'), backend)
    expect(await listPending(backend)).toHaveLength(1)
    setOwner('ann')
    expect(await listPending(backend)).toHaveLength(1)
  })
})
