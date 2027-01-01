import { describe, it, expect, vi, afterEach } from 'vitest'
import { makeExercise } from '../test/utils'
import { api, SignedOutError } from './api'
import { getIdentityToken } from './identityToken'

// No shared-identity token by default — requests ride the legacy cookie path
// with bare JSON headers. Individual tests flip the mock to assert the
// Authorization header attaches.
vi.mock('./identityToken', () => ({
  getIdentityToken: vi.fn().mockResolvedValue(null),
  clearIdentityToken: vi.fn(),
}))

function mockFetch(opts: { ok?: boolean; status?: number; statusText?: string; json?: unknown } = {}) {
  const f = vi.fn().mockResolvedValue({
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    statusText: opts.statusText ?? 'OK',
    json: async () => opts.json ?? {},
  } as Response)
  vi.stubGlobal('fetch', f)
  return f
}

afterEach(() => vi.unstubAllGlobals())

describe('req helper', () => {
  it('GETs and returns parsed JSON with JSON headers', async () => {
    const f = mockFetch({ json: [{ id: 1 }] })
    const r = await api.listTemplates()
    expect(r).toEqual([{ id: 1 }])
    expect(f).toHaveBeenCalledWith(
      '/app/api/templates',
      expect.objectContaining({ headers: { 'Content-Type': 'application/json' } }),
    )
  })

  it('throws "status: detail" on an error with a JSON body', async () => {
    mockFetch({ ok: false, status: 503, json: { detail: 'coach unavailable' } })
    await expect(api.getSettings()).rejects.toThrow('503: coach unavailable')
  })

  it('falls back to statusText when the error body is not JSON', async () => {
    const f = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      json: async () => {
        throw new Error('not json')
      },
    } as unknown as Response)
    vi.stubGlobal('fetch', f)
    await expect(api.getSettings()).rejects.toThrow('500: Server Error')
  })

  it('returns undefined on 204 No Content', async () => {
    mockFetch({ status: 204 })
    await expect(api.deleteTemplate(1)).resolves.toBeUndefined()
  })

  it('fetches the exercise list without sending search text', async () => {
    const exercises = [makeExercise()]
    const f = mockFetch({ json: exercises })
    await expect(api.listExercises()).resolves.toEqual(exercises)
    expect(f).toHaveBeenCalledWith('/app/api/exercises', expect.anything())
  })

  it('rejects the entire exercise list if one row cannot be searched', async () => {
    mockFetch({ json: [makeExercise(), { id: 2, name: 'Private name' }] })
    await expect(api.listExercises()).rejects.toThrow(/^Invalid exercise list$/)
  })

  it('POSTs a JSON-serialized body', async () => {
    const f = mockFetch({ json: { id: 1 } })
    await api.startWorkout({ template_id: 7 })
    const [url, init] = f.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/app/api/workouts')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ template_id: 7 })
  })

  it('attaches the shared-identity bearer when a token is available', async () => {
    vi.mocked(getIdentityToken).mockResolvedValueOnce('jwt-123')
    const f = mockFetch({ json: [] })
    await api.listTemplates()
    expect(f).toHaveBeenCalledWith(
      '/app/api/templates',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-123' },
      }),
    )
  })
})

describe('a 401', () => {
  const unauthorized = { ok: false, status: 401, json: { detail: 'Not authenticated' } }

  function stubLocation() {
    const location = { pathname: '/app/train', href: '' }
    vi.stubGlobal('location', location)
    vi.stubGlobal('window', { location })
    return location
  }

  it.each([
    ['a token', 'jwt-123'],
    ['a clear no of the service', null],
  ])('leads to the sign-in page after %s', async (_, token) => {
    vi.mocked(getIdentityToken).mockResolvedValueOnce(token)
    const location = stubLocation()
    mockFetch(unauthorized)
    await expect(api.listTemplates()).rejects.toBeInstanceOf(SignedOutError)
    expect(location.href).toBe('/app/login')
  })

  it('is an ordinary error after a failure to get a token', async () => {
    vi.mocked(getIdentityToken).mockRejectedValueOnce(new Error('token mint failed: 503'))
    const location = stubLocation()
    mockFetch(unauthorized)
    const error = await api.listTemplates().catch((e: unknown) => e)
    expect(error).toHaveProperty('message', '401: Not authenticated')
    expect(error).not.toBeInstanceOf(SignedOutError)
    expect(location.href).toBe('')
  })
})

describe('every endpoint resolves through req', () => {
  it('exercises the full client surface', async () => {
    const f = mockFetch({ json: [] })
    await Promise.all([
      api.listExercises(),
      api.createExercise({ name: 'x' }),
      api.exerciseHistory(1),
      api.getTemplate(1),
      api.createTemplate({ name: 'x', exercises: [] }),
      api.updateTemplate(1, { name: 'x' }),
      api.deleteTemplate(1),
      api.listActivityTemplates(),
      api.logActivity({ name: 'Hike', distance: 5, elevation_gain: 800 }),
      api.listWorkouts(),
      api.getWorkout(1),
      api.updateWorkout(1, { name: 'Morning hike' }),
      api.finishWorkout(1),
      api.deleteWorkout(1),
      api.addWorkoutExercise(1, { exercise_id: 2 }),
      api.removeWorkoutExercise(1, 2),
      api.logSet(1, 2, { reps: 5 }),
      api.updateSet(1, 2, 3, { done: true }),
      api.deleteSet(1, 2, 3),
      api.updateSettings({ weight_unit: 'kg' }),
      api.records('all'),
      api.calendar('2026-06-01', '2026-06-30'),
      api.getPlanned(1),
      api.createPlanned({ scheduled_date: '2026-06-29' }),
      api.updatePlanned(1, { status: 'skipped' }),
      api.deletePlanned(1),
      api.startPlanned(1),
      api.listPrograms(),
      api.deleteProgram(1),
      api.feedUrl(),
      api.rotateFeedUrl(),
      api.coachModifyProgram(1, 'shift it'),
      api.pushPublicKey(),
      api.pushSubscribe({ endpoint: 'e', keys: { p256dh: 'p', auth: 'a' } }),
      api.pushUnsubscribe('e'),
      api.pushSchedule('t1', 60, 'Rest over'),
      api.pushCancel('t1'),
    ])
    expect(f).toHaveBeenCalledTimes(37)
  })
})
