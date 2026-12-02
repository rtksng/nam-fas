import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-5/6", "w-2/5"];

export interface TableSkeletonProps {
  rows?: number;
  columns?: number;
  /** Render a header row (default true). */
  header?: boolean;
  className?: string;
}

/** Placeholder table while a list loads. */
export function TableSkeleton({ rows = 8, columns = 5, header = true, className }: TableSkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn("w-full overflow-hidden rounded-xl border bg-card", className)}
    >
      {header ? (
        <div className="flex gap-4 border-b bg-muted/40 px-4 py-3">
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={column} className="h-3.5 flex-1" />
          ))}
        </div>
      ) : null}
      <div className="divide-y">
        {Array.from({ length: rows }, (_, row) => (
          <div key={row} className="flex items-center gap-4 px-4 py-3.5">
            {Array.from({ length: columns }, (_, column) => (
              <div key={column} className="flex-1">
                <Skeleton className={cn("h-4", WIDTHS[(row + column) % WIDTHS.length])} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export interface CardSkeletonProps {
  /** Number of text lines (default 3). */
  lines?: number;
  /** Show a title line (default true). */
  title?: boolean;
  className?: string;
}

/** Placeholder card while a panel loads. */
export function CardSkeleton({ lines = 3, title = true, className }: CardSkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4", className)}
    >
      {title ? <Skeleton className="h-5 w-1/3" /> : null}
      {Array.from({ length: lines }, (_, line) => (
        <Skeleton key={line} className={cn("h-4", WIDTHS[line % WIDTHS.length])} />
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** Placeholder for a `PageHeader` (title + description + action). */
export function PageHeaderSkeleton({ actions = true, className }: { actions?: boolean; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between", className)}>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      {actions ? <Skeleton className="h-9 w-32" /> : null}
    </div>
  );
}
