import { QueryClient, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ApiError, fetchResource, keepAfterFailure, preferNewer, type ApiResult } from "./client";

export const queryKeys = {
  resource: (name: string) => ["v1", name] as const,
};

/**
 * One client for the app. Data is fresh for a minute. There is no retry: one attempt already tries the live API
 * and then the offline copy (10 s at most), and "Try again" is the reader's. A 4xx would answer the same again.
 * A refetch of the same key keeps its data while it runs (never a skeleton over data); a different key
 * starts empty, so one resource's data is never shown under another's name.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        retry: false,
        refetchOnWindowFocus: true,
      },
    },
  });
}

/**
 * Read `/api/v1/<name>` (offline copy as fallback). Typed endpoint hooks (useMeta, useLive, ...) are built on
 * this once `src/api/schema.d.ts` has been generated from the API's OpenAPI document (`npm run gen:api`).
 */
export function useApiResource<T>(name: string, enabled = true): UseQueryResult<ApiResult<T>, ApiError> {
  const queryClient = useQueryClient();
  const key = queryKeys.resource(name);
  return useQuery<ApiResult<T>, ApiError>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const previous = queryClient.getQueryData<ApiResult<T>>(key);
      try {
        return preferNewer(previous, await fetchResource<T>(name, { signal }));
      } catch (error) {
        // A refetch that fails outright keeps what is on screen, no longer labelled live. A first load fails loudly.
        if (previous && !signal.aborted) return keepAfterFailure(previous);
        throw error;
      }
    },
    enabled,
  });
}
