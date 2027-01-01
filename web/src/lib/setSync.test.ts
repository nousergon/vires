import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { logSetOfflineFirst, drainQueue } from './setSync'
import { signInToken, stubFetch } from '../test/utils'
import { clearIdentityToken } from './identityToken'
import { setOwner } from './owner'
import { enqueue, listPending, type PendingSet, type QueueBackend } from './setQueue'
import { api } from './api'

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

function setOnline(v: boolean) {
  Object.defineProperty(navigator, 'onLine', { value: v, configurable: true })
}

let backend: QueueBackend
const count = async (from: QueueBackend) => (await listPending(from)).length
beforeEach(() => {
  backend = memBackend()
  setOnline(true)
  clearIdentityToken()
  setOwner('ann')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('newUuid fallback (no crypto.randomUUID)', () => {
  it('uses crypto.getRandomValues, never Math.random, when randomUUID is absent', async () => {
    const originalRandomUUID = crypto.randomUUID
    // @ts-expect-error simulating an env without randomUUID (older browser)
    delete crypto.randomUUID
    const mathRandom = vi.spyOn(Math, 'random')
    try {
      const logSet = vi
        .spyOn(api, 'logSet')
        .mockResolvedValue({ id: 1, set_number: 1 } as never)
      await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
      const body = logSet.mock.calls[0][2] as { client_uuid?: string }
      expect(body.client_uuid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
      expect(mathRandom).not.toHaveBeenCalled()
    } finally {
      crypto.randomUUID = originalRandomUUID
    }
  })
})

describe('logSetOfflineFirst', () => {
  it('POSTs immediately when online and does not enqueue', async () => {
    const logSet = vi
      .spyOn(api, 'logSet')
      .mockResolvedValue({ id: 7, set_number: 1 } as never)
    const r = await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
    expect(r.queued).toBe(false)
    expect(r.set).toEqual({ id: 7, set_number: 1 })
    // The POST carried a generated client_uuid.
    const body = logSet.mock.calls[0][2] as { client_uuid?: string }
    expect(body.client_uuid).toBeTruthy()
    expect(await count(backend)).toBe(0)
  })

  it('enqueues (does not throw) when offline', async () => {
    setOnline(false)
    const logSet = vi.spyOn(api, 'logSet')
    const r = await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
    expect(r.queued).toBe(true)
    expect(logSet).not.toHaveBeenCalled()
    const pending = await listPending(backend)
    expect(pending).toHaveLength(1)
    expect(pending[0].body.client_uuid).toBe(pending[0].clientUuid)
  })

  it('an ended session leaves the page before the set is stored', async () => {
    vi.spyOn(api, 'logSet').mockImplementation(async () => {
      expect(await count(backend)).toBe(1)
      throw new Error('401: Not authenticated')
    })
    expect((await logSetOfflineFirst(1, 2, { reps: 5 }, backend)).queued).toBe(true)
    expect(await count(backend)).toBe(1)
  })

  it('says "waiting" for a set that is nowhere', async () => {
    vi.spyOn(api, 'logSet').mockRejectedValue(new Error('503: Down'))
    const full = { ...backend, put: () => Promise.reject(new Error('no space')) }
    await expect(logSetOfflineFirst(1, 2, { reps: 5 }, full)).rejects.toThrow("can't store it")
  })

  it('a set is stored without an owner when localStorage is full', async () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    setOwner('bob')
    const logSet = vi.spyOn(api, 'logSet').mockRejectedValueOnce(new Error('503: Down'))
    await expect(logSetOfflineFirst(1, 2, { reps: 5 }, backend)).rejects.toThrow("can't store it")
    expect(await backend.getAll()).toEqual([])
    logSet.mockResolvedValue({ id: 7 } as never)
    expect((await logSetOfflineFirst(1, 2, { reps: 5 }, backend)).queued).toBe(false)
  })

  it('enqueues when the online POST fails (network blip / server down)', async () => {
    vi.spyOn(api, 'logSet').mockRejectedValue(new Error('500'))
    const r = await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
    expect(r.queued).toBe(true)
    expect(await count(backend)).toBe(1)
  })
})

describe('sending the sets that wait', () => {
  async function waitingSet() {
    setOnline(false)
    await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
    setOnline(true)
  }

  it('an answer that is no yes deletes a set, or it is dropped after some attempts', async () => {
    await waitingSet()
    const logSet = vi.spyOn(api, 'logSet')
    for (const message of ['Failed to fetch', '401: Not authenticated', '404: Workout not found', '503: Down'])
      for (let i = 0; i < 5; i++) {
        logSet.mockRejectedValueOnce(new Error(message))
        expect(await drainQueue(backend), message).toEqual({ sent: 0, waiting: 1, owner: 'ann' })
      }
    expect(await count(backend)).toBe(1)
  })

  it('tries without a connection, and is then sent to the sign-in page when it is back', async () => {
    await waitingSet()
    setOnline(false)
    const logSet = vi.spyOn(api, 'logSet')
    expect(await drainQueue(backend)).toEqual({ sent: 0, waiting: 1, owner: 'ann' })
    expect(logSet).not.toHaveBeenCalled()
  })

  it('one set that fails holds up the others', async () => {
    await waitingSet()
    await waitingSet()
    vi.spyOn(api, 'logSet').mockRejectedValueOnce(new Error('503: Down')).mockResolvedValue({ id: 1 } as never)
    expect(await drainQueue(backend)).toEqual({ sent: 1, waiting: 1, owner: 'ann' })
    expect(await count(backend)).toBe(1)
  })

  it("another person's sign-in sends someone's sets, at the first try or later", async () => {
    const signIn = vi.fn(async () => Response.json({ token: signInToken(undefined, 'bob') }))
    const server = stubFetch(async () => Response.json({ id: 1 }), signIn)
    expect((await logSetOfflineFirst(1, 2, { reps: 5 }, backend)).queued).toBe(true) // the token makes Bob the owner
    expect(await drainQueue(backend)).toEqual({ sent: 0, waiting: 0 })
    setOwner('ann')
    expect(await drainQueue(backend)).toEqual({ sent: 0, waiting: 1, owner: 'ann' })
    expect(server).not.toHaveBeenCalled()

    clearIdentityToken()
    setOwner('ann')
    signIn.mockResolvedValue(Response.json({ token: signInToken() }))
    expect(await drainQueue(backend)).toEqual({ sent: 1, waiting: 0 })
    expect(server).toHaveBeenCalledTimes(1)
  })

  it('a set that an earlier release stored without an owner is lost', async () => {
    await enqueue({ clientUuid: 'old', sessionId: 1, seId: 2, body: { client_uuid: 'old' }, enqueuedAt: 1 }, backend)
    expect(await count(backend)).toBe(1)
    const server = stubFetch(async () => Response.json({ id: 1 }))
    expect(await drainQueue(backend)).toEqual({ sent: 1, waiting: 0 })
    expect(server).toHaveBeenCalledTimes(1)
  })
})
