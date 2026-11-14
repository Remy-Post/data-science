import { keepPreviousData, QueryClient, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { fetchResource, type ApiError, type ApiResult } from "./client";

export const queryKeys = {
  resource: (name: string) => ["v1", name] as const,
};

/**
 * One client for the app. Data is fresh for a minute; a refetch keeps the previous render on screen
 * (DESIGN.md: never flash a skeleton over data); one retry, because the live API may be asleep and the
 * client already falls back to the offline copy inside a single attempt.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        retry: 1,
        refetchOnWindowFocus: true,
        placeholderData: keepPreviousData,
      },
    },
  });
}

/**
 * Read `/api/v1/<name>` (offline copy as fallback). Typed endpoint hooks (useMeta, useLive, ...) are built on
 * this once `src/api/schema.d.ts` has been generated from the API's OpenAPI document (`npm run gen:api`).
 */
export function useApiResource<T>(name: string, enabled = true): UseQueryResult<ApiResult<T>, ApiError> {
  return useQuery<ApiResult<T>, ApiError>({
    queryKey: queryKeys.resource(name),
    queryFn: ({ signal }) => fetchResource<T>(name, { signal }),
    enabled,
  });
}
