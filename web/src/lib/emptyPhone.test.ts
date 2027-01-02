import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import viteConfig from '../../vite.config.ts?raw'
import { API_CACHE, emptyPhone } from './emptyPhone'
import { listPending, remove } from './setQueue'

vi.mock('./setQueue', () => ({ listPending: vi.fn(), remove: vi.fn() }))

let sets: string[]
let kept: string[]
beforeEach(() => {
  sets = ['a', 'b']
  kept = [API_CACHE, 'app-shell']
  localStorage.setItem('vires.activeSessionId', '10')
  vi.mocked(listPending).mockImplementation(async () => sets.map((clientUuid) => ({ clientUuid }) as never))
  vi.mocked(remove).mockImplementation(async (id) => void (sets = sets.filter((s) => s !== id)))
  vi.stubGlobal('caches', { delete: async (name: string) => void (kept = kept.filter((k) => k !== name)) })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const left = () => ({ sets, entries: localStorage.length, kept })

it("the next person finds someone's workout on the phone", async () => {
  await emptyPhone()
  expect(left()).toEqual({ sets: [], entries: 0, kept: ['app-shell'] })
})

it('sets that cannot be read keep the rest on the phone', async () => {
  vi.mocked(listPending).mockRejectedValue(new Error('no'))
  await emptyPhone()
  expect(left()).toEqual({ sets: ['a', 'b'], entries: 0, kept: ['app-shell'] })
})

it('a set that cannot be removed keeps the rest on the phone', async () => {
  vi.mocked(remove).mockRejectedValueOnce(new Error('no'))
  await emptyPhone()
  expect(left()).toEqual({ sets: ['a'], entries: 0, kept: ['app-shell'] })
})

it('a storage that refuses keeps the rest on the phone', async () => {
  vi.spyOn(localStorage, 'clear').mockImplementationOnce(() => {
    throw new Error('no')
  })
  await emptyPhone()
  expect(left()).toEqual({ sets: [], entries: 1, kept: ['app-shell'] })
})

it('a browser without caches keeps the rest on the phone', async () => {
  vi.stubGlobal('caches', undefined)
  await emptyPhone()
  expect(left()).toMatchObject({ sets: [], entries: 0 })
})

it('the service worker keeps its answers under another name', () => {
  expect(viteConfig).toContain(`cacheName: '${API_CACHE}'`)
})
