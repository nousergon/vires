import { useQuery } from '@tanstack/react-query'
import { api, SignedOutError } from './api'
import { clearIdentityToken } from './identityToken'

/** Current logged-in identity, or `null` if there is none or it isn't known.
 * `isLoading` distinguishes "haven't checked yet" from "checked", and
 * `failed` says that the last check got no clear answer — `RequireAuth` only
 * redirects when neither is true. `retry` checks again at once. */
export function useAuth() {
  const { data, isFetching, isError, refetch } = useQuery({
    queryKey: ['me'],
    // "Signed out" is an answer, so it replaces a person who was known before; a failure keeps them.
    queryFn: () =>
      api.getMe().catch((e: unknown) => {
        if (e instanceof SignedOutError) return null
        throw e
      }),
    retry: false,
    staleTime: (query) => (query.state.data ? 60_000 : 0),
    // Offline, React Query would pause the question, which looks like an answer.
    networkMode: 'always',
    refetchOnReconnect: true, // 'always' turns it off
  })
  const retry = () => {
    clearIdentityToken() // ends the wait after a failure
    void refetch()
  }
  return { me: data ?? null, isLoading: !data && isFetching, failed: isError, retry }
}
