"use client";

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PAGE_SIZE_OPTIONS } from "@/lib/http/list-query";
import { cn } from "@/lib/utils";

const count = new Intl.NumberFormat("en-IN");

export interface DataTablePaginationProps {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  /** Shows the "Rows per page" select. */
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: readonly number[];
  /** Disable the controls (e.g. while the next page loads). */
  disabled?: boolean;
  className?: string;
}

/** "Showing 21–40 of 312", rows-per-page select (10/20/50/100), "Page 2 of 16" and first/prev/next/last. */
export function DataTablePagination({
  page,
  pageSize,
  total,
  totalPages,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = PAGE_SIZE_OPTIONS,
  disabled = false,
  className,
}: DataTablePaginationProps) {
  const labelId = React.useId();
  const lastPage = Math.max(1, totalPages);
  const from = total === 0 ? 0 : Math.min((page - 1) * pageSize + 1, total);
  const to = Math.min(page * pageSize, total);
  const canPrevious = page > 1 && !disabled;
  const canNext = page < lastPage && !disabled;

  return (
    <nav
      aria-label="Pagination"
      className={cn("flex flex-col gap-3 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between", className)}
    >
      <p className="text-muted-foreground" aria-live="polite">
        {total === 0 ? (
          "No results"
        ) : (
          <>
            Showing <span className="font-medium text-foreground tabular-nums">{count.format(from)}</span>–
            <span className="font-medium text-foreground tabular-nums">{count.format(to)}</span> of{" "}
            <span className="font-medium text-foreground tabular-nums">{count.format(total)}</span>
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {onPageSizeChange ? (
          <div className="flex items-center gap-2">
            <span id={labelId} className="text-muted-foreground">
              Rows per page
            </span>
            <Select
              value={String(pageSize)}
              onValueChange={(value) => onPageSizeChange(Number(value))}
              disabled={disabled}
            >
              <SelectTrigger size="sm" aria-labelledby={labelId} className="w-[4.5rem]">
                <SelectValue>{pageSize}</SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                {pageSizeOptions.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <span className="whitespace-nowrap text-muted-foreground tabular-nums">
            Page <span className="font-medium text-foreground">{count.format(Math.min(page, lastPage))}</span> of{" "}
            <span className="font-medium text-foreground">{count.format(lastPage)}</span>
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              className="hidden sm:inline-flex"
              onClick={() => onPageChange(1)}
              disabled={!canPrevious}
            >
              <ChevronsLeft aria-hidden="true" />
              <span className="sr-only">First page</span>
            </Button>
            <Button variant="outline" size="icon-sm" onClick={() => onPageChange(page - 1)} disabled={!canPrevious}>
              <ChevronLeft aria-hidden="true" />
              <span className="sr-only">Previous page</span>
            </Button>
            <Button variant="outline" size="icon-sm" onClick={() => onPageChange(page + 1)} disabled={!canNext}>
              <ChevronRight aria-hidden="true" />
              <span className="sr-only">Next page</span>
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              className="hidden sm:inline-flex"
              onClick={() => onPageChange(lastPage)}
              disabled={!canNext}
            >
              <ChevronsRight aria-hidden="true" />
              <span className="sr-only">Last page</span>
            </Button>
          </div>
        </div>
      </div>
    </nav>
  );
}
