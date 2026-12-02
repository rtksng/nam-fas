/**
 * TanStack Query defaults for the admin UI (client-safe).
 * - staleTime 30 s, no refetch on window focus;
 * - queries retry once, except 4xx responses (validation, not found, auth…) which never succeed on retry;
 * - mutations never retry automatically (critical POSTs use idempotency keys and explicit retries).
 */
import { QueryClient } from "@tanstack/react-query";

import { ApiError } from "./client";

export const QUERY_STALE_TIME_MS = 30_000;

/** Retry policy for queries: once, and never for client errors (4xx). */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: QUERY_STALE_TIME_MS,
        retry: shouldRetryQuery,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}
