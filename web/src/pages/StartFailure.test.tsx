import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { api, FetchError } from '../lib/api'
import { isoDate } from '../lib/calendar'
import { clickEnabledButton, makeActiveObjective, renderWithProviders } from '../test/utils'
import PlanPage from './PlanPage'
import WorkoutPage from './WorkoutPage'

beforeEach(() => {
  vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(api, 'listTemplates').mockResolvedValue([])
})

afterEach(() => vi.restoreAllMocks())

async function expectOfflineMessage(action: string) {
  await waitFor(() => expect(alert).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(`Couldn't ${action}: There is no connection to Vires.`),
  ))
}

it('a start that failed looks like a dead button', async () => {
  vi.spyOn(api, 'pendingAilmentCheckIns').mockRejectedValueOnce(new FetchError()).mockResolvedValue([])
  const start = vi.spyOn(api, 'startWorkout').mockRejectedValue(new FetchError())
  renderWithProviders(<WorkoutPage />)

  await clickEnabledButton('Start empty workout')
  await expectOfflineMessage('start a workout')
  expect(start).not.toHaveBeenCalled()

  vi.mocked(alert).mockClear()
  await clickEnabledButton('Start empty workout')
  await waitFor(() => expect(start).toHaveBeenCalledOnce())
  await expectOfflineMessage('start a workout')
})

it('reports a failed recurring activity without opening the editor', async () => {
  vi.spyOn(api, 'rescheduleMissed').mockResolvedValue([])
  vi.spyOn(api, 'listPrograms').mockResolvedValue([])
  vi.spyOn(api, 'activeObjective').mockResolvedValue(makeActiveObjective())
  vi.spyOn(api, 'listObjectives').mockResolvedValue([])
  vi.spyOn(api, 'calendar').mockResolvedValue([
    {
      kind: 'session',
      date: isoDate(new Date()),
      id: 3,
      name: 'League game',
      status: 'upcoming',
      exercise_count: 0,
      session_type: 'activity',
      virtual: true,
    },
  ])
  vi.spyOn(api, 'materializeOccurrence').mockRejectedValue(new FetchError())
  renderWithProviders(<PlanPage />)

  await clickEnabledButton(/League game/)
  await expectOfflineMessage('open that activity')
  expect(screen.queryByRole('heading', { name: /^(Add|Edit) activity$/ })).not.toBeInTheDocument()
})
