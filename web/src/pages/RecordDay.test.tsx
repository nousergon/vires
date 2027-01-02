import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { api } from '../lib/api'
import { makeBrief, renderWithProviders, SETTINGS } from '../test/utils'
import HistoryPage from './HistoryPage'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('shows the record day instead of the day before west of UTC', async () => {
  vi.stubEnv('TZ', 'America/Los_Angeles')
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
  vi.spyOn(api, 'listWorkouts').mockResolvedValue([])
  vi.spyOn(api, 'records').mockResolvedValue([
    {
      exercise: makeBrief({ name: 'Plank', is_timed: true }),
      is_timed: true,
      est_1rm: null,
      heaviest: null,
      best_set_volume: null,
      most_reps: null,
      longest_hold: { value: 60, weight: null, reps: null, date: '2028-05-05' },
    },
  ])

  renderWithProviders(<HistoryPage />)
  fireEvent.click(screen.getByText('🏆 Records'))
  expect(await screen.findByText(new Date(2028, 4, 5).toLocaleDateString())).toBeInTheDocument()
})
