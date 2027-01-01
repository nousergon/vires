import { useQuery } from '@tanstack/react-query'
import { api, SignedOutError } from './api'

/** Current logged-in identity, or `null` once resolved-and-unauthenticated.
 * `isLoading` distinguishes "haven't checked yet" from "checked, logged
 * out" — `RequireAuth` only redirects once loading is false. */
export function useAuth() {
  const { data, isLoading } = useQuery({
    queryKey: ['me'],
    // "Nobody" is an answer, not an error: after an error the person known before would stay.
    queryFn: () =>
      api.getMe().catch((err: unknown) => {
        if (err instanceof SignedOutError) return null
        throw err
      }),
    retry: false,
    staleTime: 60_000,
  })
  return { me: data ?? null, isLoading }
}
