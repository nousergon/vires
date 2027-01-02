import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { makeSession, renderWithProviders, SETTINGS, stubFetch } from '../test/utils'
import HistoryPage from './HistoryPage'

const workouts = Array.from({ length: 31 }, (_, i) => ({
  ...makeSession({ id: i + 1, name: `Session ${i + 1}` }),
  exercise_count: 1, set_count: 1, total_volume: 100,
}))
const first = workouts.slice(0, 30)

beforeEach(() => {
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('finds a workout older than the last 30 below the first page', async () => {
  const fetch = stubFetch(async () => Response.json(first))
  let finish!: (response: Response) => void
  renderWithProviders(<HistoryPage />)
  expect(await screen.findByText('30+ workouts')).toBeInTheDocument()
  expect(screen.getAllByText(/^Session /)).toHaveLength(30)
  fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const button = screen.getByText('Show older')
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(button).toBeDisabled())
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/app/api/workouts?limit=30&offset=0',
    '/app/api/workouts?limit=30&offset=30',
  ])
  finish(Response.json(workouts.slice(29)))
  expect(await screen.findByText('31 workouts')).toBeInTheDocument()
  expect(screen.getAllByText(/^Session /).map((el) => el.textContent)).toEqual(workouts.map((w) => w.name))
  expect(screen.queryByText('Show older')).not.toBeInTheDocument()
})

it('removes Show older after an empty page at exactly 30 workouts', async () => {
  vi.spyOn(api, 'listWorkouts').mockResolvedValueOnce(first).mockResolvedValue([])
  renderWithProviders(<HistoryPage />)
  fireEvent.click(await screen.findByText('Show older'))
  expect(await screen.findByText('30 workouts')).toBeInTheDocument()
  expect(screen.queryByText('Show older')).not.toBeInTheDocument()
})

it('reloads both pages so a deleted workout disappears and the next one moves up', async () => {
  const rows = [...workouts]
  const list = vi.spyOn(api, 'listWorkouts').mockImplementation(async (offset = 0) => rows.slice(offset, offset + 30))
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.spyOn(api, 'deleteWorkout').mockImplementation(async (id) => {
    rows.splice(rows.findIndex((w) => w.id === id), 1)
  })
  renderWithProviders(<HistoryPage />)
  fireEvent.click(await screen.findByText('Show older'))
  await screen.findByText('Session 31')
  fireEvent.click(screen.getByText('Select'))
  fireEvent.click(screen.getByText('Session 1'))
  fireEvent.click(screen.getByText('Delete 1'))
  expect(await screen.findByText('30 workouts')).toBeInTheDocument()
  expect(list.mock.calls).toEqual([[0], [30], [0], [30]])
  expect(screen.queryByText('Session 1')).not.toBeInTheDocument()
  expect(screen.getByText('Session 31')).toBeInTheDocument()
})

it('keeps the first page and retries a malformed older page', async () => {
  stubFetch(async () => Response.json(first))
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json([null]))
    .mockResolvedValueOnce(Response.json(workouts.slice(30)))
  renderWithProviders(<HistoryPage />)
  fireEvent.click(await screen.findByText('Show older'))
  await screen.findByRole('alert')
  expect(screen.getByText('30+ workouts')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Try again'))
  expect(await screen.findByText('Session 31')).toBeInTheDocument()
})
