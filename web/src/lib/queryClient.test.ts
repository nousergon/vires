import { onlineManager } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { queryClient } from './queryClient'

it('reports a failed offline change immediately without retrying', async () => {
  const wasOnline = onlineManager.isOnline()
  const error = new TypeError('Failed to fetch')
  const mutationFn = vi.fn().mockRejectedValue(error)
  const cache = queryClient.getMutationCache()
  const mutation = cache.build(queryClient, { mutationFn })
  onlineManager.setOnline(false)
  try {
    await expect(mutation.execute(undefined)).rejects.toBe(error)
    expect(mutation.state).toMatchObject({ status: 'error', isPaused: false })
    expect(mutationFn).toHaveBeenCalledTimes(1)
  } finally {
    onlineManager.setOnline(wasOnline)
    cache.remove(mutation)
  }
})
