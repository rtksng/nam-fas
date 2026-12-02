/**
 * List page state ↔ URL search params (client-safe, pure). Used by `useListParams()`; exported for
 * pages that need to build list links (e.g. "View all low-stock items" → /admin/inventory?stock=low_stock).
 *
 * URL keys: `page`, `pageSize`, `sort`, `search` plus the configured filter keys. Values equal to their
 * defaults are omitted so URLs stay short; unrelated params are preserved.
 */
import { PAGINATION } from "@/config/constants";

export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

const MAX_PAGE = 100_000;
const MAX_TEXT_LENGTH = 100;
const SORT_PATTERN = /^[A-Za-z0-9_.:-]{1,60}$/;

export interface ListParamsConfig<F extends string = string> {
  /** Filter keys read from / written to the URL (e.g. ["status", "categoryId"]). */
  filterKeys?: readonly F[];
  /** Default page size (default 20). Must be one of `pageSizeOptions`. */
  defaultPageSize?: number;
  /** Default sort value sent to the API when the URL has none (e.g. "created_desc"). */
  defaultSort?: string;
  /** Allowed page sizes (default 10/20/50/100). */
  pageSizeOptions?: readonly number[];
}

export interface ListParams<F extends string = string> {
  page: number;
  pageSize: number;
  /** API sort value (URL value or `defaultSort`). */
  sort: string | undefined;
  /** Trimmed search text ("" when none). */
  search: string;
  /** Active filters (only keys with a value). */
  filters: Partial<Record<F, string>>;
}

export interface ListParamsUpdate<F extends string = string> {
  page?: number;
  pageSize?: number;
  /** null/undefined/"" → back to the default sort. */
  sort?: string | null;
  /** null/"" → no search. */
  search?: string | null;
  /** null/undefined/"" → filter removed. */
  filters?: Partial<Record<F, string | null | undefined>>;
}

/** Minimal read interface satisfied by URLSearchParams and Next's ReadonlyURLSearchParams. */
export interface SearchParamsLike {
  get(name: string): string | null;
  toString(): string;
}

function cleanText(value: string | null | undefined): string {
  return (value ?? "").trim().slice(0, MAX_TEXT_LENGTH);
}

function parsePositiveInt(value: string | null, max: number): number | null {
  if (!value || !/^\d{1,9}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= max ? parsed : null;
}

function resolveConfig<F extends string>(config: ListParamsConfig<F>) {
  const pageSizeOptions: readonly number[] = config.pageSizeOptions?.length
    ? config.pageSizeOptions
    : PAGE_SIZE_OPTIONS;
  const requestedDefault = config.defaultPageSize ?? PAGINATION.defaultPageSize;
  const defaultPageSize = pageSizeOptions.includes(requestedDefault) ? requestedDefault : (pageSizeOptions[0] ?? 20);
  return { pageSizeOptions, defaultPageSize, filterKeys: config.filterKeys ?? [], defaultSort: config.defaultSort };
}

/** Reads list state from URL search params, ignoring invalid values. */
export function parseListParams<F extends string = string>(
  searchParams: SearchParamsLike,
  config: ListParamsConfig<F> = {},
): ListParams<F> {
  const { pageSizeOptions, defaultPageSize, filterKeys, defaultSort } = resolveConfig(config);
  const page = parsePositiveInt(searchParams.get("page"), MAX_PAGE) ?? 1;
  const requestedSize = parsePositiveInt(searchParams.get("pageSize"), PAGINATION.maxPageSize);
  const pageSize = requestedSize !== null && pageSizeOptions.includes(requestedSize) ? requestedSize : defaultPageSize;
  const rawSort = searchParams.get("sort");
  const sort = rawSort && SORT_PATTERN.test(rawSort) ? rawSort : defaultSort;
  const search = cleanText(searchParams.get("search"));
  const filters: Partial<Record<F, string>> = {};
  for (const key of filterKeys) {
    const value = cleanText(searchParams.get(key));
    if (value) filters[key] = value;
  }
  return { page, pageSize, sort, search, filters };
}

/**
 * Applies an update to the current URL search params. Changing the page size, sort, search or any
 * filter resets the page to 1 (unless `page` is part of the same update).
 */
export function updateListSearchParams<F extends string = string>(
  current: SearchParamsLike,
  update: ListParamsUpdate<F>,
  config: ListParamsConfig<F> = {},
): URLSearchParams {
  const { defaultPageSize, defaultSort } = resolveConfig(config);
  const next = new URLSearchParams(current.toString());
  let resetPage = false;

  const setOrDelete = (key: string, value: string | null | undefined, defaultValue?: string) => {
    const cleaned = cleanText(value);
    const before = next.get(key);
    if (!cleaned || cleaned === defaultValue) next.delete(key);
    else next.set(key, cleaned);
    if (before !== next.get(key)) resetPage = true;
  };

  if ("pageSize" in update && update.pageSize !== undefined) {
    setOrDelete("pageSize", String(update.pageSize), String(defaultPageSize));
  }
  if ("sort" in update) setOrDelete("sort", update.sort, defaultSort);
  if ("search" in update) setOrDelete("search", update.search);
  if (update.filters) {
    for (const [key, value] of Object.entries(update.filters) as [F, string | null | undefined][]) {
      setOrDelete(key, value);
    }
  }

  if (update.page !== undefined) {
    if (update.page > 1) next.set("page", String(Math.min(Math.floor(update.page), MAX_PAGE)));
    else next.delete("page");
  } else if (resetPage) {
    next.delete("page");
  }
  return next;
}

/** Search params that clear search, sort, filters and paging (unrelated params are kept). */
export function clearListSearchParams<F extends string = string>(
  current: SearchParamsLike,
  config: ListParamsConfig<F> = {},
): URLSearchParams {
  const next = new URLSearchParams(current.toString());
  for (const key of ["page", "pageSize", "sort", "search", ...(config.filterKeys ?? [])]) next.delete(key);
  return next;
}

/** Query object for `apiGetPage` (empty values omitted): { page, pageSize, sort?, search?, ...filters }. */
export function toListQuery<F extends string>(params: ListParams<F>): Record<string, string | number> {
  const query: Record<string, string | number> = { page: params.page, pageSize: params.pageSize };
  if (params.sort) query.sort = params.sort;
  if (params.search) query.search = params.search;
  for (const [key, value] of Object.entries(params.filters) as [string, string | undefined][]) {
    if (value) query[key] = value;
  }
  return query;
}
