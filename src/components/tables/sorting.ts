/**
 * Mapping between TanStack `SortingState` and the API's `sort` values (client-safe, pure).
 *
 * ```ts
 * const PRODUCT_SORTS = {
 *   created_desc: { id: "createdAt", desc: true },
 *   created_asc: { id: "createdAt", desc: false },
 *   price_asc: { id: "finalPrice", desc: false },
 *   price_desc: { id: "finalPrice", desc: true },
 *   name_asc: { id: "name", desc: false },
 * } satisfies SortMap;
 * const sorting = sortingFromParam(list.params.sort, PRODUCT_SORTS);
 * const onSortingChange = sortingChangeHandler(sorting, PRODUCT_SORTS, list.setSort);
 * ```
 */
import type { OnChangeFn, SortingState } from "@tanstack/react-table";

export type SortMap<S extends string = string> = Record<S, { id: string; desc: boolean }>;

/** TanStack sorting state for an API sort value (empty when unknown). */
export function sortingFromParam<S extends string>(param: string | null | undefined, map: SortMap<S>): SortingState {
  if (!param) return [];
  const entry = (map as Record<string, { id: string; desc: boolean } | undefined>)[param];
  return entry ? [{ id: entry.id, desc: entry.desc }] : [];
}

/**
 * API sort value for a TanStack sorting state, or undefined (→ the list's default sort) when the API
 * does not support that column/direction (e.g. only `name_asc` exists and the user asks for Z→A).
 */
export function paramFromSorting<S extends string>(sorting: SortingState, map: SortMap<S>): S | undefined {
  const first = sorting[0];
  if (!first) return undefined;
  const entries = Object.entries(map) as [S, { id: string; desc: boolean }][];
  return entries.find(([, value]) => value.id === first.id && value.desc === first.desc)?.[0];
}

/** `onSortingChange` for DataTable that writes the mapped API value (undefined → default sort). */
export function sortingChangeHandler<S extends string>(
  current: SortingState,
  map: SortMap<S>,
  setSort: (sort: S | undefined) => void,
): OnChangeFn<SortingState> {
  return (updater) => {
    const next = typeof updater === "function" ? updater(current) : updater;
    setSort(paramFromSorting(next, map));
  };
}
