import { QueryClient } from '@tanstack/react-query'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Without a connection too: the service worker has the last answers.
      networkMode: 'always',
      refetchOnReconnect: true,
    },
  },
})
