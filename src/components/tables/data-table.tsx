"use client";

import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type OnChangeFn,
  type SortingState,
} from "@tanstack/react-table";
import { SearchX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type * as React from "react";

import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getErrorMessage, type PageMeta } from "@/lib/http/client";
import { cn } from "@/lib/utils";

import "./column-meta";
import { DataTablePagination } from "./data-table-pagination";

const EMPTY_ROWS: never[] = [];
const EMPTY_SORTING: SortingState = [];
const SKELETON_WIDTHS = ["w-2/3", "w-1/2", "w-3/4", "w-2/5", "w-5/6"];

/** Clicks on these elements inside a row never trigger row navigation. */
const INTERACTIVE_SELECTOR =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='checkbox'], [role='switch'], [role='menuitem'], [role='combobox'], [contenteditable='true'], [data-row-click-ignore]";

export interface DataTableProps<TData> {
  /** TanStack column definitions (use `meta: { align: "right" }` for money/quantity columns). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- columns mix value types, as in TanStack's docs
  columns: ColumnDef<TData, any>[];
  /** Rows of the current page (undefined while the first load is pending). */
  data: readonly TData[] | undefined;
  /** Pagination meta from `apiGetPage`; enables the pagination bar together with `onPageChange`. */
  meta?: PageMeta;
  /** First load: shows skeleton rows. */
  isLoading?: boolean;
  /** Background refetch / next page: dims the current rows. */
  isFetching?: boolean;
  isError?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Shown when there are no rows (e.g. <EmptyState title="No products yet" action={…} />). */
  emptyState?: React.ReactNode;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: readonly number[];
  /** Server-side sorting (see `sortingFromParam` / `sortingChangeHandler`). Omit to disable sorting. */
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  getRowId?: (row: TData, index: number) => string;
  /**
   * Row navigation: clicking a row opens this URL (Ctrl/⌘/middle click → new tab), and the cell of
   * `rowLinkColumnId` (default: first column) is wrapped in a real link for keyboard users. Do not put
   * other links in that column.
   */
  rowHref?: (row: TData) => string | null | undefined;
  /** Column whose cell becomes the row link; `false` to opt out (provide your own link). */
  rowLinkColumnId?: string | false;
  /** Row action without a URL (e.g. open a sheet). Rows become focusable and react to Enter/Space. */
  onRowClick?: (row: TData) => void;
  /**
   * Rows that do nothing when clicked (e.g. archived ones) return false: no pointer, no focus, no click,
   * so they do not look clickable. Default: every row with a link or `onRowClick` is clickable.
   */
  isRowClickable?: (row: TData) => boolean;
  rowClassName?: (row: TData) => string | undefined;
  /** Accessible table name (also used as a visually hidden caption). */
  label?: string;
  skeletonRows?: number;
  className?: string;
}

function alignClass(align: "left" | "center" | "right" | undefined): string | undefined {
  if (align === "right") return "text-right";
  if (align === "center") return "text-center";
  return undefined;
}

function isInteractiveTarget(target: EventTarget | null, row: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  const interactive = target.closest(INTERACTIVE_SELECTOR);
  return interactive !== null && row.contains(interactive);
}

function hasTextSelection(): boolean {
  const selection = typeof window === "undefined" ? null : window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
}

/**
 * Server-paginated, server-sorted table (TanStack Table v8) with loading skeletons, error and empty
 * states, pagination bar, optional row navigation and horizontal scrolling on small screens.
 */
export function DataTable<TData>({
  columns,
  data,
  meta,
  isLoading = false,
  isFetching = false,
  isError = false,
  error,
  onRetry,
  emptyState,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions,
  sorting,
  onSortingChange,
  getRowId,
  rowHref,
  rowLinkColumnId,
  onRowClick,
  isRowClickable,
  rowClassName,
  label,
  skeletonRows = 8,
  className,
}: DataTableProps<TData>) {
  const router = useRouter();
  const rows = (data ?? EMPTY_ROWS) as TData[];
  const table = useReactTable<TData>({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId,
    manualPagination: true,
    manualSorting: true,
    enableSorting: Boolean(onSortingChange),
    enableMultiSort: false,
    enableSortingRemoval: false,
    rowCount: meta?.total,
    state: { sorting: sorting ?? EMPTY_SORTING },
    onSortingChange,
  });

  const visibleColumns = table.getVisibleLeafColumns();
  const columnCount = Math.max(1, visibleColumns.length);
  const linkColumnId = rowLinkColumnId === false ? null : (rowLinkColumnId ?? visibleColumns[0]?.id ?? null);
  const hasRows = rows.length > 0;
  const showSkeleton = isLoading && !hasRows;
  const showError = isError && !hasRows && !showSkeleton;
  const showEmpty = !hasRows && !showSkeleton && !showError;

  function activateRow(event: React.MouseEvent<HTMLTableRowElement>, original: TData, href: string | undefined) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (isInteractiveTarget(event.target, event.currentTarget) || hasTextSelection()) return;
    if (href) {
      if (event.metaKey || event.ctrlKey || event.shiftKey) window.open(href, "_blank", "noopener,noreferrer");
      else router.push(href);
      return;
    }
    onRowClick?.(original);
  }

  const emptyContent =
    emptyState ??
    (meta && meta.page > 1 && onPageChange ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="This page is empty"
        description="There are fewer results now than when this page was opened."
        action={
          <Button variant="outline" onClick={() => onPageChange(1)}>
            Go to first page
          </Button>
        }
      />
    ) : (
      <EmptyState bordered={false} icon={SearchX} title="No results" description="Nothing to show here yet." />
    ));

  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card", className)}>
      {isError && hasRows ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-destructive/5 px-4 py-2.5 text-sm text-destructive"
        >
          <span>{getErrorMessage(error, "This list could not be refreshed.")} Showing the last loaded results.</span>
          {onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry} className="bg-card">
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
      <Table aria-busy={isLoading || isFetching || undefined} className="min-w-full" regionLabel={label}>
        {label ? <TableCaption className="sr-only">{label}</TableCaption> : null}
        <TableHeader className="bg-muted/50">
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id} className="hover:bg-transparent">
              {headerGroup.headers.map((header) => {
                const columnMeta = header.column.columnDef.meta;
                const sorted = header.column.getIsSorted();
                return (
                  <TableHead
                    key={header.id}
                    colSpan={header.colSpan}
                    aria-sort={
                      header.column.getCanSort()
                        ? sorted === "asc"
                          ? "ascending"
                          : sorted === "desc"
                            ? "descending"
                            : "none"
                        : undefined
                    }
                    className={cn(
                      "h-11 px-4 text-[0.8125rem] font-medium text-muted-foreground",
                      alignClass(columnMeta?.align),
                      columnMeta?.headerClassName,
                    )}
                  >
                    {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                    {columnMeta?.srLabel ? <span className="sr-only">{columnMeta.srLabel}</span> : null}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody className={cn(isFetching && !showSkeleton && "opacity-60 transition-opacity")}>
          {showSkeleton
            ? Array.from({ length: skeletonRows }, (_, rowIndex) => (
                <TableRow key={`skeleton-${rowIndex}`} className="hover:bg-transparent">
                  {visibleColumns.map((column, columnIndex) => (
                    <TableCell key={column.id} className="px-4 py-3.5">
                      <Skeleton
                        className={cn(
                          "h-4",
                          SKELETON_WIDTHS[(rowIndex + columnIndex) % SKELETON_WIDTHS.length],
                          column.columnDef.meta?.align === "right" && "ml-auto",
                        )}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            : null}

          {showError ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columnCount} className="p-4 whitespace-normal">
                <ErrorState bordered={false} error={error} onRetry={onRetry} />
              </TableCell>
            </TableRow>
          ) : null}

          {showEmpty ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columnCount} className="p-4 whitespace-normal">
                {emptyContent}
              </TableCell>
            </TableRow>
          ) : null}

          {hasRows
            ? table.getRowModel().rows.map((row) => {
                const enabled = isRowClickable?.(row.original) ?? true;
                const href = enabled ? (rowHref?.(row.original) ?? undefined) : undefined;
                const clickable = enabled && Boolean(href || onRowClick);
                const keyboardRow = clickable && !href;
                return (
                  <TableRow
                    key={row.id}
                    data-clickable={clickable || undefined}
                    className={cn(clickable && "cursor-pointer", rowClassName?.(row.original))}
                    onClick={clickable ? (event) => activateRow(event, row.original, href) : undefined}
                    onAuxClick={
                      href
                        ? (event) => {
                            if (event.button === 1 && !isInteractiveTarget(event.target, event.currentTarget)) {
                              window.open(href, "_blank", "noopener,noreferrer");
                            }
                          }
                        : undefined
                    }
                    tabIndex={keyboardRow ? 0 : undefined}
                    onKeyDown={
                      keyboardRow
                        ? (event) => {
                            if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
                              event.preventDefault();
                              onRowClick?.(row.original);
                            }
                          }
                        : undefined
                    }
                  >
                    {row.getVisibleCells().map((cell) => {
                      const columnMeta = cell.column.columnDef.meta;
                      const content = flexRender(cell.column.columnDef.cell, cell.getContext());
                      return (
                        <TableCell
                          key={cell.id}
                          className={cn("px-4 py-3", alignClass(columnMeta?.align), columnMeta?.cellClassName)}
                        >
                          {href && cell.column.id === linkColumnId ? (
                            <Link
                              href={href}
                              className="inline-block max-w-full rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            >
                              {content}
                            </Link>
                          ) : (
                            content
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                );
              })
            : null}
        </TableBody>
      </Table>
      {meta && onPageChange && (hasRows || meta.total > 0) ? (
        <DataTablePagination
          className="border-t"
          page={meta.page}
          pageSize={meta.pageSize}
          total={meta.total}
          totalPages={meta.totalPages}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          pageSizeOptions={pageSizeOptions}
        />
      ) : null}
    </div>
  );
}
