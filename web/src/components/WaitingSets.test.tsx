import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '../test/utils'
import { listPending, remove } from '../lib/setQueue'
import WaitingSets from './WaitingSets'

vi.mock('../lib/setQueue', () => ({ listPending: vi.fn(), remove: vi.fn() }))
beforeEach(() => vi.resetAllMocks())

const set = (clientUuid: string, more = {}) => ({
  clientUuid,
  sessionId: 1,
  seId: 2,
  body: { weight: 100, reps: 5, client_uuid: clientUuid },
  enqueuedAt: 0,
  ...more,
})

describe('a set that is only on the phone goes unnoticed', () => {
  it('waiting and refused', async () => {
    vi.mocked(listPending).mockResolvedValue([set('a'), set('b', { refused: true })])
    renderWithProviders(<WaitingSets />)
    expect(await screen.findByText(/Not sent yet: 1 set\./)).toBeInTheDocument()
    expect(screen.getByText(/Not saved.*100 × 5/)).toBeInTheDocument()
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('OK, remove'))
    await waitFor(() => expect(vi.mocked(remove).mock.calls).toEqual([['b']]))
  })

  it('the phone has no storage', async () => {
    vi.mocked(listPending).mockRejectedValue(new Error('no'))
    renderWithProviders(<WaitingSets />)
    expect(await screen.findByText(/can't store sets/)).toBeInTheDocument()
  })
})
