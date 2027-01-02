import { onlineManager } from '@tanstack/react-query'
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api, FetchError } from '../lib/api'
import { isoDate } from '../lib/calendar'
import { makeActiveObjective, makeTemplateSummary, renderWithProviders } from '../test/utils'
import PlanPage from './PlanPage'
import TemplatesPage from './TemplatesPage'
import WorkoutPage from './WorkoutPage'

afterEach(() => {
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
})

it.each([
  ['Routines', TemplatesPage],
  ['Train', WorkoutPage],
] as const)("routines look deleted when the server can't be reached on %s", async (_, Page) => {
  onlineManager.setOnline(false)
  const routine = makeTemplateSummary()
  vi.spyOn(api, 'listTemplates').mockRejectedValueOnce(new FetchError()).mockResolvedValue([routine])
  renderWithProviders(<Page />)

  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this")
  expect(screen.queryByText('No routines yet')).not.toBeInTheDocument()
  if (Page === WorkoutPage) expect(screen.getByText('Start empty workout')).toBeEnabled()

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText(routine.name)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('a month looks empty when it could not load', async () => {
  vi.spyOn(api, 'rescheduleMissed').mockResolvedValue([])
  vi.spyOn(api, 'listPrograms').mockResolvedValue([])
  vi.spyOn(api, 'activeObjective').mockResolvedValue(makeActiveObjective())
  vi.spyOn(api, 'listObjectives').mockResolvedValue([])
  const date = isoDate(new Date())
  vi.spyOn(api, 'calendar').mockRejectedValueOnce(new FetchError()).mockResolvedValue([
    { kind: 'session', date, id: 1, name: 'League game', status: 'upcoming', session_type: 'activity', exercise_count: 0 },
  ])
  renderWithProviders(<PlanPage />)

  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this")
  expect(screen.queryByText('Sun')).not.toBeInTheDocument()
  expect(screen.getByText('‹')).toBeEnabled()
  expect(screen.getByText('›')).toBeEnabled()

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  const day = await screen.findByLabelText(date)
  expect(within(day).getByLabelText('athletic event')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
