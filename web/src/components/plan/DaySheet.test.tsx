import { screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api, FetchError } from '../../lib/api'
import { clickEnabledButton, makeTemplateSummary, renderWithProviders, SETTINGS } from '../../test/utils'
import { DaySheet } from './DaySheet'

afterEach(() => vi.restoreAllMocks())

const date = '2028-05-09'

function renderDay() {
  const onChanged = vi.fn()
  const onStarted = vi.fn()
  const onClose = vi.fn()
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
  vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ name: 'Legs' })])
  renderWithProviders(
    <DaySheet
      date={new Date(date + 'T00:00:00')}
      entries={[
        { kind: 'planned', date, id: 1, name: 'Core', status: 'planned', exercise_count: 2 },
        { kind: 'objective', date, id: 2, name: 'Race', status: 'event', exercise_count: 0 },
      ]}
      onChanged={onChanged} onStarted={onStarted} onClose={onClose}
      onEditActivity={vi.fn()} onOpenSession={vi.fn()} onAddActivity={vi.fn()}
      onAddObjective={vi.fn()} onEditObjective={vi.fn()} onAddAilment={vi.fn()}
    />,
  )
  return { alert, onChanged, onStarted, onClose }
}

it.each([
  ['pendingAilmentCheckIns', 'Start workout', 'start that workout'],
  ['startPlanned', 'Start workout', 'start that workout'],
  ['deletePlanned', 'Delete', 'delete that workout'],
  ['createPlanned', '+ Legs', 'schedule that workout'],
  ['deleteObjective', 'Delete Race', 'delete that objective'],
] as const)('reports a failed %s and leaves the action available for retry', async (method, button, action) => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  if (method === 'startPlanned') vi.spyOn(api, 'pendingAilmentCheckIns').mockResolvedValue([])
  const request = vi.spyOn(api, method).mockRejectedValue(new FetchError())
  const { alert, onChanged, onStarted, onClose } = renderDay()
  await clickEnabledButton(button)
  await waitFor(() => expect(alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Couldn't " + action)))
  expect(request).toHaveBeenCalledOnce()
  expect(onStarted).not.toHaveBeenCalled()
  expect(onChanged).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: button })).toBeEnabled()
})

it('reports a failed start after a successful check-in', async () => {
  const timestamp = date + 'T00:00:00Z'
  vi.spyOn(api, 'pendingAilmentCheckIns').mockResolvedValue([{
    ailment: {
      id: 3, label: 'Knee', status: 'active', onset_date: date, notes: null, resolved_at: null,
      created_at: timestamp, updated_at: timestamp, latest_severity: null, latest_check_in_date: null, check_ins: [],
    },
    last_severity: null, last_check_in_date: null,
  }])
  vi.spyOn(api, 'addAilmentCheckIn').mockResolvedValue({
    id: 4, ailment_id: 3, check_in_date: date, severity: 3, note: null, created_at: timestamp,
  })
  const start = vi.spyOn(api, 'startPlanned').mockRejectedValue(new FetchError())
  const { alert, onStarted } = renderDay()
  await clickEnabledButton('Start workout')
  await clickEnabledButton('Continue to workout')
  await waitFor(() => expect(alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Couldn't start that workout")))
  expect(start).toHaveBeenCalledExactlyOnceWith(1)
  expect(onStarted).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Start workout' })).toBeEnabled()
})
