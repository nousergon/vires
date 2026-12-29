import { useQuery } from '@tanstack/react-query'
import { api } from './api'

/** Current logged-in identity, or `null` once resolved-and-unauthenticated.
 * `failed` means that nobody could say, which is no reason to sign in again.
 * `isLoading` distinguishes "haven't checked yet" from "checked, logged
 * out" — `RequireAuth` only redirects once loading is false. */
export function useAuth() {
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['me'],
    queryFn: api.getMe,
    retry: false,
    staleTime: 60_000,
  })
  // After an error, `data` is still the answer from before.
  const refused = !!error?.message.startsWith('401')
  return { me: refused ? null : (data ?? null), isLoading, failed: !!error && !refused, retry: refetch }
}
