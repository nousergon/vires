import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type WorkoutPreview } from '../../lib/api'
import { makeBrief, makeSession, renderWithProviders } from '../../test/utils'
import { DaySheet } from './DaySheet'

vi.mock('../../lib/identityToken', () => ({ getIdentityToken: async () => 'jwt-123' }))

const today = '2028-05-09'
const tomorrow = '2028-05-10'
const message = '40 minutes, no barbell'
const preview: WorkoutPreview = {
  name: 'Core and arms',
  reason: 'Dumbbells and bodyweight fit your request.',
  scheduled_date: tomorrow,
  weight_unit: 'kg',
  exercises: [
    {
      exercise_id: 3, exercise_name: 'Curl', order_index: 0, target_sets: 3, target_reps: 8,
      target_duration_seconds: null, target_weight: 10, rest_seconds: 60, notes: null,
    },
    {
      exercise_id: 7, exercise_name: 'Plank', order_index: 1, target_sets: 2, target_reps: null,
      target_duration_seconds: 30, target_weight: null, rest_seconds: 0, notes: null,
    },
  ],
}

function savedWorkout(date: string) {
  return Response.json({
    id: 42, scheduled_date: date, name: preview.name, status: 'planned', created_by: 'user',
    program_id: null, template_id: null, objective_id: null, rescheduled_from: null,
    notes: null, week_index: null, session_id: null,
    exercises: preview.exercises.map(({ exercise_id, exercise_name, ...item }) => ({
      ...item, id: item.order_index + 1,
      exercise: makeBrief({ id: exercise_id, name: exercise_name, is_timed: !!item.target_duration_seconds }),
    })),
  }, { status: 201 })
}

beforeEach(() => {
  vi.setSystemTime(new Date(today + 'T12:00:00'))
  vi.spyOn(api, 'listTemplates').mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function renderDay(date: string) {
  const onChanged = vi.fn()
  const onStarted = vi.fn()
  renderWithProviders(
    <DaySheet
      date={new Date(date + 'T00:00:00')} entries={[]} onChanged={onChanged} onStarted={onStarted}
      onClose={vi.fn()} onEditActivity={vi.fn()} onOpenSession={vi.fn()} onAddActivity={vi.fn()}
      onAddObjective={vi.fn()} onEditObjective={vi.fn()} onAddAilment={vi.fn()}
    />,
  )
  return { onChanged, onStarted }
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

function ask() {
  click('Ask the coach')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: message } })
  click('Ask the coach')
}

it('only schedules the displayed exercises on Save and cannot start a future day', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(savedWorkout(tomorrow))
  const { onChanged } = renderDay(tomorrow)
  ask()
  expect(screen.getByRole('button', { name: 'Thinking…' })).toBeDisabled()
  expect(await screen.findByText(preview.name)).toBeInTheDocument()
  expect(screen.getByText(preview.reason)).toBeInTheDocument()
  expect(screen.getByText('Curl · 3×8 @ 10kg · 60s rest')).toBeInTheDocument()
  expect(screen.getByText('Plank · 2×30s · 0s rest')).toBeInTheDocument()
  expect(screen.queryByText('Start')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith('/app/api/coach/workout', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ message, date: tomorrow }),
  }))
  click('Save')
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls[1][0]).toBe('/app/api/plan/planned')
  expect(fetch.mock.calls[1][1]?.method).toBe('POST')
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
    scheduled_date: tomorrow, name: preview.name, exercises: preview.exercises,
  })
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('discards an edited preview and closes the replacement without saving either', async () => {
  const coach = vi.spyOn(api, 'coachWorkout').mockResolvedValue(preview)
  const save = vi.spyOn(api, 'createPlanned')
  renderDay(tomorrow)
  ask()
  await screen.findByText('Save')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Only 20 minutes' } })
  expect(screen.queryByText('Save')).toBeNull()
  click('Ask the coach')
  await screen.findByText('Save')
  expect(coach).toHaveBeenLastCalledWith({ date: tomorrow, message: 'Only 20 minutes' })
  click('Close')
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('keeps the request for retry after a coach outage and rejects a different day', async () => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ detail: 'Try later.' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...preview, scheduled_date: today }))
    .mockResolvedValueOnce(Response.json(preview))
  renderDay(tomorrow)
  ask()
  await screen.findByText('The AI coach is unavailable right now. Try later.')
  expect(screen.getByRole('textbox')).toHaveValue(message)
  click('Ask the coach')
  await screen.findByText(/Could not get a workout preview/)
  expect(screen.queryByText('Save')).toBeNull()
  click('Ask the coach')
  await screen.findByText('Save')
})

it('checks for ailments before starting the newly saved workout today', async () => {
  vi.spyOn(api, 'coachWorkout').mockResolvedValue({ ...preview, scheduled_date: today })
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(savedWorkout(today))
  const check = vi.spyOn(api, 'pendingAilmentCheckIns').mockResolvedValue([])
  const start = vi.spyOn(api, 'startPlanned').mockResolvedValue(makeSession({ id: 17 }))
  const { onStarted } = renderDay(today)
  ask()
  fireEvent.click(await screen.findByText('Start'))
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith(17))
  expect(check).toHaveBeenCalledWith(today)
  expect(start).toHaveBeenCalledWith(42)
})

it('does not offer a coach workout in the past', () => {
  renderDay('2028-05-08')
  expect(screen.queryByText('Ask the coach')).toBeNull()
})

it('leaves no second Save action if starting fails after the workout was saved', async () => {
  vi.spyOn(api, 'coachWorkout').mockResolvedValue({ ...preview, scheduled_date: today })
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(savedWorkout(today))
    .mockResolvedValueOnce(Response.json({ detail: 'Unavailable' }, { status: 503 }))
  vi.spyOn(api, 'pendingAilmentCheckIns').mockResolvedValue([])
  const { onChanged } = renderDay(today)
  ask()
  fireEvent.click(await screen.findByText('Start'))
  await screen.findByText(/Workout saved/)
  expect(onChanged).toHaveBeenCalledOnce()
  expect(screen.queryByText('Save')).toBeNull()
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/app/api/plan/planned', '/app/api/plan/planned/42/start',
  ])
})

it('hides unexpected exception text while keeping the request', async () => {
  vi.spyOn(api, 'coachWorkout').mockRejectedValue(new Error('private detail'))
  renderDay(today)
  ask()
  await screen.findByText(/Could not get a workout preview/)
  expect(screen.queryByText(/private detail/)).toBeNull()
  expect(screen.getByRole('textbox')).toHaveValue(message)
})

it.each(['lost', 'partial'])('refreshes without offering another save after a %s response', async (failure) => {
  vi.spyOn(api, 'coachWorkout').mockResolvedValue({ ...preview, scheduled_date: today })
  const fetch = vi.spyOn(globalThis, 'fetch')
  if (failure === 'lost') fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  else fetch.mockResolvedValueOnce(Response.json({ id: 42 }, { status: 201 }))
  const { onChanged, onStarted } = renderDay(today)
  ask()
  fireEvent.click(await screen.findByText('Start'))
  await screen.findByText(/Could not confirm the save/)
  expect(onChanged).toHaveBeenCalledOnce()
  expect(onStarted).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledOnce()
  expect(screen.queryByText('Save')).toBeNull()
})
