import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { makeExercise, signInToken, stubFetch } from '../test/utils'
import { api, SignedOutError } from './api'
import { clearIdentityToken } from './identityToken'

function mockFetch(opts: { ok?: boolean; status?: number; statusText?: string; json?: unknown } = {}) {
  return stubFetch(async () => ({
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    statusText: opts.statusText ?? 'OK',
    json: async () => opts.json ?? {},
  } as Response))
}

beforeEach(clearIdentityToken)

afterEach(() => vi.unstubAllGlobals())

describe('req helper', () => {
  it('GETs and returns parsed JSON, with JSON headers and the token', async () => {
    const token = signInToken()
    const f = stubFetch(async () => Response.json([{ id: 1 }]), async () => Response.json({ token }))
    const r = await api.listTemplates()
    expect(r).toEqual([{ id: 1 }])
    expect(f).toHaveBeenCalledWith(
      '/app/api/templates',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      }),
    )
  })

  it('throws "status: detail" on an error with a JSON body', async () => {
    mockFetch({ ok: false, status: 503, json: { detail: 'coach unavailable' } })
    await expect(api.getSettings()).rejects.toThrow('503: coach unavailable')
  })

  it('falls back to statusText when the error body is not JSON', async () => {
    stubFetch(async () => ({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      json: async () => {
        throw new Error('not json')
      },
    } as unknown as Response))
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
})

it("sends someone's set under another person's sign-in", async () => {
  const server = stubFetch(async () => Response.json({}), async () => Response.json({ token: signInToken(undefined, 'bob') }))
  await expect(api.logSet(1, 2, { reps: 5 }, 'ann')).rejects.toThrow('Someone else')
  expect(server).not.toHaveBeenCalled()
  await api.logSet(1, 2, { reps: 5 }, 'bob')
  expect(server).toHaveBeenCalledTimes(1)
})

describe('the end of a session', () => {
  const page = { pathname: '/app/train', href: '' }
  const refuse = async () => Response.json({ detail: 'Not authenticated' }, { status: 401 })

  beforeEach(() => {
    Object.assign(page, { pathname: '/app/train', href: '' })
    vi.stubGlobal('location', page)
  })

  it('someone whose session has ended still sees their data', async () => {
    const server = stubFetch(async () => Response.json({}), async () => new Response(null, { status: 401 }))
    await expect(api.getMe()).rejects.toThrow(SignedOutError)
    expect(page.href).toBe('') // RequireAuth goes there
    await expect(api.listTemplates()).rejects.toThrow(/^401:/)
    expect(page.href).toBe('/app/login')
    expect(server).not.toHaveBeenCalled()
  })

  it.each([
    ['a 503', async () => new Response(null, { status: 503 })],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an unreadable token', async () => Response.json({ token: 'x' })],
  ])('trouble of the sign-in service ends a good session: %s', async (_, signIn) => {
    const server = stubFetch(refuse, signIn)
    for (const call of [api.getMe, api.listTemplates]) {
      const error = await call().catch((err: unknown) => err)
      expect(error).toEqual(new Error('401: Not authenticated'))
      expect(error).not.toBeInstanceOf(SignedOutError)
    }
    expect(server).toHaveBeenCalledTimes(2)
    for (const [, init] of server.mock.calls) expect(init?.headers).not.toHaveProperty('Authorization')
    expect(page.href).toBe('')
  })

  it('a session that the server refuses goes on', async () => {
    stubFetch(refuse)
    await expect(api.getMe()).rejects.toThrow(SignedOutError)
    expect(page.href).toBe('')
    await expect(api.listTemplates()).rejects.toThrow(SignedOutError)
    expect(page.href).toBe('/app/login')
  })

  it('the sign-in page loads itself again and again', async () => {
    page.pathname = '/app/login'
    stubFetch(refuse)
    await expect(api.listTemplates()).rejects.toThrow(SignedOutError)
    expect(page.href).toBe('')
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
      api.logSet(1, 2, { reps: 5 }, 'ann'),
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
