import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { makeExercise, makeSession, makeSet, renderWithProviders, SETTINGS } from '../test/utils'
import HistoryPage from './HistoryPage'

const workout = { ...makeSession(), name: 'Push Day', exercise_count: 1, set_count: 1, total_volume: 1080 }
const exercise = makeExercise()

beforeEach(() => {
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
  vi.spyOn(api, 'listWorkouts').mockResolvedValue([])
})

afterEach(() => {
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
})

async function retryFailedLoad(empty: string, result: string | RegExp) {
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this. Check the connection.")
  expect(screen.queryByText(empty)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText(result)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
}

it('offers a retry instead of an empty history when sessions fail to load', async () => {
  vi.mocked(api.listWorkouts).mockRejectedValueOnce(new TypeError()).mockResolvedValue([workout])
  renderWithProviders(<HistoryPage />)
  await retryFailedLoad('No workouts yet', workout.name)
})

it('offers a retry instead of empty records when records fail to load', async () => {
  vi.spyOn(api, 'records').mockRejectedValueOnce(new TypeError()).mockResolvedValue([{
    exercise,
    is_timed: false,
    est_1rm: null,
    heaviest: { value: 135, weight: 135, reps: 8, date: '2026-06-28' },
    best_set_volume: null,
    most_reps: null,
    longest_hold: null,
  }])
  renderWithProviders(<HistoryPage />)
  fireEvent.click(screen.getByText('🏆 Records'))
  await retryFailedLoad('No records yet', exercise.name)
})

it('retries the selected trend instead of saying no sets were logged', async () => {
  vi.spyOn(api, 'listExercises').mockResolvedValue([exercise])
  vi.spyOn(api, 'exerciseHistory').mockRejectedValueOnce(new TypeError()).mockResolvedValue([
    { session_id: workout.id, session_name: workout.name, date: workout.started_at, sets: [makeSet()] },
  ])
  renderWithProviders(<HistoryPage />)
  fireEvent.click(screen.getByText('📈 Trends'))
  fireEvent.click(screen.getByText('Choose an exercise'))
  fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: exercise.name } })
  fireEvent.click(await screen.findByText(exercise.name))
  await retryFailedLoad('No logged sets yet', /Max weight per session/)
})

it('shows an empty history when the server returns no workouts', async () => {
  renderWithProviders(<HistoryPage />)
  expect(await screen.findByText('No workouts yet')).toBeInTheDocument()
})

it('shows workouts returned while offline', async () => {
  onlineManager.setOnline(false)
  vi.mocked(api.listWorkouts).mockResolvedValue([workout])
  renderWithProviders(<HistoryPage />)
  expect(await screen.findByText(workout.name)).toBeInTheDocument()
})

it('keeps cached workouts visible after a failed refresh', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['workouts'], [workout])
  vi.mocked(api.listWorkouts).mockRejectedValue(new TypeError())
  render(<QueryClientProvider client={client}><HistoryPage /></QueryClientProvider>)

  await waitFor(() => expect(client.getQueryState(['workouts'])?.status).toBe('error'))
  expect(screen.getByText(workout.name)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
