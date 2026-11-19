import { QueryClient, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ApiError, fetchResource, keepAfterFailure, preferNewer, type ApiResult } from "./client";
import type { PayloadOf, ResourceName } from "./resources";

export const queryKeys = {
  resource: (name: string) => ["v1", name] as const,
};

/**
 * One client for the app. Data is fresh for a minute and refetched every minute. There is no retry: one attempt already tries the live API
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
        // A tab left open asks again every minute, so it stops saying "Live data" soon after the API goes down.
        refetchInterval: 60_000,
      },
    },
  });
}

/**
 * Read `/api/v1/<name>` (offline copy as fallback), typed from the API's OpenAPI schema (`npm run gen:api`).
 */
export function useApiResource<N extends ResourceName>(name: N, enabled = true): UseQueryResult<ApiResult<PayloadOf<N>>, ApiError> {
  const queryClient = useQueryClient();
  const key = queryKeys.resource(name);
  return useQuery<ApiResult<PayloadOf<N>>, ApiError>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const previous = queryClient.getQueryData<ApiResult<PayloadOf<N>>>(key);
      try {
        return preferNewer(previous, await fetchResource(name, { signal }));
      } catch (error) {
        // A refetch that fails outright keeps what is on screen, no longer labelled live. A first load fails loudly.
        if (previous && !signal.aborted) return keepAfterFailure(previous);
        throw error;
      }
    },
    enabled,
  });
}
