import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";

import {
  clearListSearchParams,
  parseListParams,
  toListQuery,
  updateListSearchParams,
  type ListParams,
  type ListParamsConfig,
  type ListParamsUpdate,
} from "@/lib/http/list-query";

export interface UseListParamsResult<F extends string> {
  /** Parsed list state (page, pageSize, sort, search, filters). */
  params: ListParams<F>;
  /** Ready-to-send API query (empty values omitted) — use it in the query key and `apiGetPage`. */
  query: Record<string, string | number>;
  setPage: (page: number) => void;
  setPageSize: (pageSize: number) => void;
  /** API sort value; null/undefined restores the default sort. Resets to page 1. */
  setSort: (sort: string | null | undefined) => void;
  /** Resets to page 1. */
  setSearch: (search: string) => void;
  /** null/undefined/"" removes the filter. Resets to page 1. */
  setFilter: (key: F, value: string | null | undefined) => void;
  setFilters: (filters: Partial<Record<F, string | null | undefined>>) => void;
  /** Several changes in one URL update. */
  update: (update: ListParamsUpdate<F>) => void;
  /** Clears search, sort, filters and paging. */
  reset: () => void;
  /** True when a search or any filter is active (for "Clear filters" buttons and empty states). */
  hasActiveFilters: boolean;
}

/**
 * Keeps list state (page, pageSize, sort, search and filters) in the URL so lists survive reloads,
 * can be shared and come back unchanged when navigating back from a detail page. Updates use
 * `history.replaceState`, which Next.js syncs with `useSearchParams` without a server round trip.
 *
 * ```tsx
 * const list = useListParams({ filterKeys: ["status", "categoryId"], defaultSort: "created_desc" });
 * const products = useQuery({
 *   queryKey: queryKeys.products.list(list.query),
 *   queryFn: ({ signal }) => apiGetPage<ProductRow>("/products", list.query, { signal }),
 *   placeholderData: keepPreviousData,
 * });
 * ```
 */
export function useListParams<F extends string = never>(config: ListParamsConfig<F> = {}): UseListParamsResult<F> {
  const searchParams = useSearchParams();
  const pathname = usePathname();

  // Callers usually pass an inline object; key it by content so memoised values stay stable.
  const configKey = JSON.stringify(config);
  const stableConfig = React.useMemo(() => JSON.parse(configKey) as ListParamsConfig<F>, [configKey]);
  const searchKey = searchParams.toString();
  const params = React.useMemo(
    () => parseListParams<F>(new URLSearchParams(searchKey), stableConfig),
    [searchKey, stableConfig],
  );
  const query = React.useMemo(() => toListQuery(params), [params]);

  const navigate = React.useCallback(
    (next: URLSearchParams) => {
      const nextQuery = next.toString();
      if (nextQuery === window.location.search.replace(/^\?/, "")) return;
      window.history.replaceState(null, "", nextQuery ? `${pathname}?${nextQuery}` : pathname);
    },
    [pathname],
  );

  const update = React.useCallback(
    (change: ListParamsUpdate<F>) => {
      // Read the live URL rather than the render snapshot so quick successive updates compose.
      navigate(updateListSearchParams(new URLSearchParams(window.location.search), change, stableConfig));
    },
    [navigate, stableConfig],
  );

  const reset = React.useCallback(() => {
    navigate(clearListSearchParams(new URLSearchParams(window.location.search), stableConfig));
  }, [navigate, stableConfig]);

  return React.useMemo<UseListParamsResult<F>>(
    () => ({
      params,
      query,
      setPage: (page) => update({ page }),
      setPageSize: (pageSize) => update({ pageSize }),
      setSort: (sort) => update({ sort: sort ?? null }),
      setSearch: (search) => update({ search }),
      setFilter: (key, value) => update({ filters: { [key]: value } as Partial<Record<F, string | null | undefined>> }),
      setFilters: (filters) => update({ filters }),
      update,
      reset,
      hasActiveFilters: params.search !== "" || Object.keys(params.filters).length > 0,
    }),
    [params, query, update, reset],
  );
}
