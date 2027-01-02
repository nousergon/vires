import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { onlineManager, useQuery } from '@tanstack/react-query'
import { givePhone, renderWithProviders } from '../test/utils'
import { enqueueChange, listPending, type PendingChange } from '../lib/setQueue'
import { drainQueue } from '../lib/setSync'
import WaitingSets from './WaitingSets'

vi.mock('../lib/setSync', () => ({ drainQueue: vi.fn() }))
beforeEach(() => {
  vi.resetAllMocks()
  workout.mockResolvedValue('the open workout')
  vi.useFakeTimers()
})
afterEach(() => {
  onlineManager.setOnline(true)
  vi.useRealTimers()
})
const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

const workout = vi.fn<() => Promise<string>>()
function Page() {
  const { data } = useQuery({ queryKey: ['workout'], queryFn: workout, staleTime: Infinity })
  return (
    <>
      <b>{data}</b>
      <WaitingSets />
    </>
  )
}

it('a set stays on the phone, unnoticed or although it could be sent', async () => {
  vi.mocked(drainQueue).mockResolvedValue({ sent: 0, waiting: 1 })
  renderWithProviders(<Page />)
  await after(10)
  expect(screen.getByRole('status')).toHaveTextContent('Sets and changes not sent yet: 1.')
  await after(60_000)
  expect(drainQueue).toHaveBeenCalledTimes(2)
  onlineManager.setOnline(false)
  vi.mocked(drainQueue).mockResolvedValue({ sent: 1, waiting: 0 })
  expect(workout).toHaveBeenCalledTimes(1)
  onlineManager.setOnline(true)
  await after(10)
  expect(drainQueue).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('status')).toBeNull()
  expect(workout).toHaveBeenCalledTimes(2)
})

it('a workout that was loading when its set was sent shows without it', async () => {
  let answer = (_: string) => {}
  workout.mockReturnValueOnce(new Promise((r) => (answer = r))).mockResolvedValue('with the set')
  vi.mocked(drainQueue).mockResolvedValue({ sent: 1, waiting: 0 })
  renderWithProviders(<Page />)
  await after(10)
  answer('without the set')
  await after(10)
  expect(screen.getByText('with the set')).toBeInTheDocument()
})

it('waiting changes are removed without a yes, or also the one that came after the question', async () => {
  givePhone()
  const change = (version: string, setId = 1): PendingChange =>
    ({ clientUuid: `change-${setId}`, sessionId: 1, seId: 1, setId, fields: { done: true }, version, enqueuedAt: 1 })
  await enqueueChange(change('a'))
  await enqueueChange(change('b', 2))
  vi.mocked(drainQueue).mockResolvedValue({ sent: 0, waiting: 2 })
  const yes = vi.spyOn(window, 'confirm').mockReturnValue(false)
  renderWithProviders(<WaitingSets />)
  await after(10)
  fireEvent.click(screen.getByText('Remove'))
  await after(10)
  expect(await listPending()).toHaveLength(2)
  yes.mockImplementation(() => {
    void enqueueChange(change('c', 2))
    return true
  })
  fireEvent.click(screen.getByText('Remove'))
  await after(10)
  expect(await listPending()).toMatchObject([{ version: 'c' }])
})

it('nobody hears that the phone has no storage', async () => {
  vi.mocked(drainQueue).mockRejectedValue(new Error('no'))
  renderWithProviders(<WaitingSets />)
  await after(10)
  expect(screen.getByRole('status')).toHaveTextContent("can't store sets")
})
