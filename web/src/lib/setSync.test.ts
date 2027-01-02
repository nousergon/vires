import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { changeSetOfflineFirst, drainQueue, loadWorkout, logSetOfflineFirst, sendChangesOf } from './setSync'
import { listPending, type PendingSet, type QueueBackend } from './setQueue'
import { api } from './api'
import { memBackend, makeSession, makeSet } from '../test/utils'

function setOnline(v: boolean) {
  Object.defineProperty(navigator, 'onLine', { value: v, configurable: true })
}

let backend: QueueBackend
const count = async (from: QueueBackend) => (await listPending(from)).length
beforeEach(() => {
  backend = memBackend()
  setOnline(true)
})
afterEach(() => vi.restoreAllMocks())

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
    const pending = (await listPending(backend)) as PendingSet[]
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
        expect(await drainQueue(backend), message).toEqual({ sent: 0, waiting: 1 })
      }
    expect(await count(backend)).toBe(1)
  })

  it('tries without a connection, and is then sent to the sign-in page when it is back', async () => {
    await waitingSet()
    setOnline(false)
    const logSet = vi.spyOn(api, 'logSet')
    expect(await drainQueue(backend)).toEqual({ sent: 0, waiting: 1 })
    expect(logSet).not.toHaveBeenCalled()
  })

  it('one set that fails holds up the others', async () => {
    await waitingSet()
    await waitingSet()
    vi.spyOn(api, 'logSet').mockRejectedValueOnce(new Error('503: Down')).mockResolvedValue({ id: 1 } as never)
    expect(await drainQueue(backend)).toEqual({ sent: 1, waiting: 1 })
    expect(await count(backend)).toBe(1)
  })
})

describe('changing a set without a connection', () => {
  const change = (fields: Parameters<typeof api.updateSet>[3], to = backend) => changeSetOfflineFirst(10, 100, 1000, fields, to)
  const sent = (upd: { mock: { calls: unknown[][] } }) => upd.mock.calls.map((call) => call[3])

  it('a set that was checked off without a connection is lost', async () => {
    setOnline(false)
    expect(await change({ done: true })).toEqual({ queued: true })
    expect(await drainQueue(backend)).toEqual({ sent: 0, waiting: 1 })
    setOnline(true)
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    expect(await drainQueue(backend)).toEqual({ sent: 1, waiting: 0 })
    expect(upd).toHaveBeenCalledExactlyOnceWith(10, 100, 1000, { done: true }, expect.any(AbortSignal))
  })

  it('a value and a check mark of one set overwrite each other', async () => {
    await change({ weight: 145 })
    await change({ done: true, weight: undefined, reps: 5 })
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    await drainQueue(backend)
    expect(sent(upd)).toEqual([{ weight: 145, done: true, reps: 5 }])
  })

  it('a newer value is dropped because an older one was just sent, or arrives before it', async () => {
    await change({ done: true })
    let answer = () => {}
    const upd = vi.spyOn(api, 'updateSet').mockReturnValueOnce(new Promise((yes) => (answer = () => yes(makeSet()))))
    const first = drainQueue(backend)
    await vi.waitFor(() => expect(upd).toHaveBeenCalledOnce())
    await change({ done: false })
    const second = drainQueue(backend)
    upd.mockResolvedValue(makeSet())
    answer()
    expect(await first).toEqual({ sent: 1, waiting: 1 })
    expect(await second).toEqual({ sent: 1, waiting: 0 })
    expect(sent(upd)).toEqual([{ done: true }, { done: false }])
  })

  it('a request without an end holds up everything after it', async () => {
    const limit = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal)
    await change({ done: true })
    const upd = vi.spyOn(api, 'updateSet').mockReturnValueOnce(new Promise(() => {}))
    const stuck = drainQueue(backend)
    await vi.waitFor(() => expect(upd).toHaveBeenCalledOnce())
    limit.abort(new DOMException('slow', 'TimeoutError'))
    expect(await stuck).toEqual({ sent: 0, waiting: 1 })
    upd.mockResolvedValue(makeSet())
    expect(await drainQueue(backend)).toEqual({ sent: 1, waiting: 0 })
  })

  it('a phone that is full says "done" for nothing, or brings an older value back later', async () => {
    await change({ done: true, reps: 5 })
    const store = backend.update
    const full = { ...backend, update: vi.fn(store).mockRejectedValueOnce(new Error('no space')) }
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    expect(await change({ done: false }, full)).toEqual({ queued: false })
    expect(sent(upd)).toEqual([{ done: false, reps: 5 }])
    expect(await count(backend)).toBe(0)
    full.update.mockRejectedValue(new Error('no space'))
    upd.mockRejectedValue(new Error('503: Down'))
    await expect(change({ done: true }, full)).rejects.toThrow('503')
    setOnline(false)
    await expect(change({ done: true }, full)).rejects.toThrow("can't store it")
  })

  it('a checked set looks undone after opening the app again, or because it was sent during the answer', async () => {
    vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    vi.spyOn(api, 'getWorkout').mockResolvedValueOnce(makeSession()).mockImplementationOnce(async () => {
      await drainQueue(backend)
      return makeSession()
    })
    await change({ done: true, weight: 145 })
    for (let i = 0; i < 2; i++) {
      const [set] = (await loadWorkout(10, backend)).exercises[0].sets
      expect(set).toMatchObject({ weight: 145, reps: 8, completed_at: expect.any(String) })
      expect(set).not.toHaveProperty('done')
    }
    expect(await count(backend)).toBe(0)
  })

  it('the plan adapts to sets that were never sent, or a deleted set blocks it for good', async () => {
    await change({ done: true })
    const upd = vi.spyOn(api, 'updateSet').mockRejectedValueOnce(new Error('503: Down'))
    await expect(sendChangesOf(10, backend)).rejects.toThrow('503')
    upd.mockRejectedValueOnce(new Error('404: Set not found'))
    await sendChangesOf(10, backend)
    expect(await count(backend)).toBe(1)
    await sendChangesOf(11, backend)
    expect(upd).toHaveBeenCalledTimes(2)
  })
})
