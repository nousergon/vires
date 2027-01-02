import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubFetch } from '../test/utils'
import { api } from './api'
import { clearIdentityToken } from './identityToken'
import { withWriteFailure } from './writeFailure'

beforeEach(() => {
  clearIdentityToken()
  vi.stubGlobal('alert', vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('location', { pathname: '/app/train', href: '' })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function expectFailure(reason: string, status?: number) {
  const action = 'start a workout'
  expect(await withWriteFailure(action, () => api.startWorkout({}))).toBe(false)
  expect(alert).toHaveBeenCalledExactlyOnceWith(`Couldn't ${action}: ${reason}\n\nNothing was saved. Try again.`)
  expect(console.error).toHaveBeenCalledExactlyOnceWith(action, status)
}

const paused = 'Training is paused until your knee improves.'

it.each([
  ['explains an expired sign-in', 401, 'Not authenticated', 'Your sign-in has ended.'],
  ['explains a missing workout', 404, 'Workout missing', 'It no longer exists.'],
  ["someone isn't told why training is paused", 409, paused, paused],
  ['hides malformed conflict details', 409, { input: 'private' }, 'Vires has a problem right now.'],
  ['a refused value shows technical text or what was typed', 422, 'Invalid field: private input', "Vires doesn't accept that value."],
  ['hides internal server errors', 503, 'Internal error', 'Vires has a problem right now.'],
] as const)('%s', async (_, status, detail, reason) => {
  stubFetch(async () => Response.json({ detail }, { status }))
  await expectFailure(reason, status)
})

it('reports no connection when fetch rejects', async () => {
  stubFetch(async () => { throw new TypeError('NetworkError') })
  await expectFailure('There is no connection to Vires.')
})

it('does not blame the connection when reading the response fails', async () => {
  // Reading a consumed body rejects with TypeError, just like a network failure.
  const response = Response.json({})
  await response.json()
  stubFetch(async () => response)
  await expectFailure('Vires has a problem right now.')
})
