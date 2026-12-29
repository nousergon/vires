import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { logSetOfflineFirst, drainQueue, installOnlineReplay } from './setSync'
import { listPending, type PendingSet, type QueueBackend } from './setQueue'
import { queryClient } from './queryClient'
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

  it('says "saved" for a set that the server refuses', async () => {
    vi.spyOn(api, 'logSet').mockRejectedValue(new Error('404: Workout not found'))
    await expect(logSetOfflineFirst(1, 2, { reps: 5 }, backend)).rejects.toThrow('the workout is gone')
    expect(await count(backend)).toBe(0)
  })

  it('enqueues when the online POST fails (network blip / server down)', async () => {
    vi.spyOn(api, 'logSet').mockRejectedValue(new Error('500'))
    const r = await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
    expect(r.queued).toBe(true)
    expect(await count(backend)).toBe(1)
  })
})

describe('sending the sets that wait', () => {
  let stop = () => {}
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  async function waitingSet() {
    setOnline(false)
    await logSetOfflineFirst(1, 2, { reps: 5 }, backend)
    setOnline(true)
  }

  it('loses a set that the server could still take, or sends a refused one forever', async () => {
    const logSet = vi.spyOn(api, 'logSet')
    for (const [message, left] of [
      ['Failed to fetch', 1],
      ['401: Not authenticated', 1],
      ['403: No account yet', 1],
      ['503: Down', 1],
      ['404: Workout not found', 0],
      ['422: Not a number', 0],
    ] as const) {
      backend = memBackend()
      await waitingSet()
      logSet.mockRejectedValue(new Error(message))
      await drainQueue(backend)
      // A refused one stays too, for the user to see, but isn't sent again.
      const [kept] = await listPending(backend)
      expect(!kept.refused, message).toBe(left === 1)
      logSet.mockClear()
      await drainQueue(backend)
      expect(logSet, message).toHaveBeenCalledTimes(left)
    }
  })

  it('one set that fails holds up the others', async () => {
    await waitingSet()
    await waitingSet()
    vi.spyOn(api, 'logSet').mockRejectedValueOnce(new Error('503: Down')).mockResolvedValue({ id: 1 } as never)
    await drainQueue(backend)
    expect(await count(backend)).toBe(1)
  })

  it('a set stays unsent while the app is open: opened offline, back online, then a short failure', async () => {
    await waitingSet()
    setOnline(false)
    const logSet = vi.spyOn(api, 'logSet').mockRejectedValueOnce(new Error('503: Down'))
    stop = installOnlineReplay(backend)
    await vi.advanceTimersByTimeAsync(0)
    expect(logSet).not.toHaveBeenCalled()
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(await count(backend)).toBe(1)
    logSet.mockResolvedValue({ id: 1 } as never)
    const refresh = vi.spyOn(queryClient, 'invalidateQueries')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await count(backend)).toBe(0)
    // Else the open workout would go on without the set, and someone adds it again.
    expect(refresh).toHaveBeenCalled()
  })
})
