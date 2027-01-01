import { useQuery } from '@tanstack/react-query'
import { Me } from '../../../shared/me'
import { api, SignedOutError } from './api'
import { clearIdentityToken } from './identityToken'

export function useAuth() {
  const { data, isFetching, isError, isFetched, refetch } = useQuery({
    queryKey: ['me'],
    // "Nobody" is an answer, not an error: after an error the person known before would stay.
    queryFn: async () => {
      try {
        return Me.parse(await api.getMe())
      } catch (err) {
        if (err instanceof SignedOutError) return null
        throw err
      }
    },
    networkMode: 'always',
    refetchOnReconnect: 'always',
    retry: false,
    staleTime: 60_000,
  })

  function retry() {
    clearIdentityToken()
    void refetch()
  }

  // React Query clears isError while retrying a check that never returned data.
  const failed = isError || (isFetched && data === undefined)
  return { me: data ?? null, isLoading: isFetching, failed, retry }
}
