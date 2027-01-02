import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { api, FetchError } from '../lib/api'
import { renderWithProviders } from '../test/utils'
import { AilmentCheckInForm } from './AilmentsPanel'
import ConstraintsPanel from './ConstraintsPanel'

beforeEach(() => {
  vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

it("someone believes a constraint is saved and it isn't", async () => {
  vi.spyOn(api, 'createConstraint').mockRejectedValue(new FetchError())
  const onChanged = vi.fn()
  renderWithProviders(<ConstraintsPanel constraints={[]} onChanged={onChanged} />)

  fireEvent.click(screen.getByText('+ Add'))
  fireEvent.change(screen.getByPlaceholderText(/lift 2× week/), { target: { value: 'No running' } })
  fireEvent.click(screen.getByText('Add constraint'))

  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('constraint')))
  expect(screen.getByDisplayValue('No running')).toBeInTheDocument()
  expect(onChanged).not.toHaveBeenCalled()
})

it('a workout starts though the check-in was lost', async () => {
  const created_at = '2026-07-08T00:00:00Z'
  const pending = ['Knee', 'Shoulder'].map((label, id) => ({
    ailment: {
      id: id + 1,
      label,
      onset_date: '2026-07-08',
      notes: null,
      status: 'active' as const,
      resolved_at: null,
      created_at,
      updated_at: created_at,
      latest_severity: null,
      latest_check_in_date: null,
      check_ins: [],
    },
    last_severity: null,
  }))
  const saved = { id: 1, ailment_id: 1, check_in_date: '2026-07-08', severity: 3, note: null, created_at }
  const save = vi.spyOn(api, 'addAilmentCheckIn')
    .mockResolvedValueOnce(saved)
    .mockRejectedValueOnce(new FetchError())
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ ...saved, id: 2, ailment_id: 2, severity: 5 })
  const onDone = vi.fn()
  renderWithProviders(<AilmentCheckInForm pending={pending} onDone={onDone} onCancel={vi.fn()} />)

  fireEvent.change(screen.getByLabelText('Shoulder'), { target: { value: '5' } })
  fireEvent.click(screen.getByText('Continue to workout'))
  await waitFor(() => expect(window.alert).toHaveBeenCalledTimes(1))
  expect(onDone).not.toHaveBeenCalled()

  fireEvent.click(screen.getByText('Continue to workout'))
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  const both = [[1, { severity: 3 }], [2, { severity: 5 }]]
  expect(save.mock.calls).toEqual([...both, ...both])
})
