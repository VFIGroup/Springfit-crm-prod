import { QueryClient } from '@tanstack/react-query'

/** One cache for all server data. Cleared on sign-out so nothing leaks to the next user. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Requests the server rejected on purpose (4xx) won't succeed by retrying.
      retry: (failureCount, error) => (error?.status === 0 || error?.status >= 500) && failureCount < 2,
      refetchOnWindowFocus: true,
    },
  },
})
