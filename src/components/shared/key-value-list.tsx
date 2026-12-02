import type * as React from "react";

import { cn } from "@/lib/utils";

export interface KeyValueItem {
  label: React.ReactNode;
  /** null/undefined/"" render as "—". */
  value: React.ReactNode;
  /** Skip the row entirely. */
  hidden?: boolean;
  /** Span the full width in multi-column layouts (long text, addresses). */
  fullWidth?: boolean;
  key?: string;
}

export interface KeyValueListProps {
  items: readonly KeyValueItem[];
  /** Columns from the `sm` breakpoint up (default 2). */
  columns?: 1 | 2 | 3;
  className?: string;
}

const COLUMN_CLASSES = { 1: "sm:grid-cols-1", 2: "sm:grid-cols-2", 3: "sm:grid-cols-2 lg:grid-cols-3" } as const;

function isEmpty(value: React.ReactNode): boolean {
  return value === null || value === undefined || value === false || value === "";
}

/** Label/value pairs (a <dl>) for detail pages: customer info, shipment details, invoice data. */
export function KeyValueList({ items, columns = 2, className }: KeyValueListProps) {
  const visible = items.filter((item) => !item.hidden);
  return (
    <dl className={cn("grid grid-cols-1 gap-x-6 gap-y-4", COLUMN_CLASSES[columns], className)}>
      {visible.map((item, index) => (
        <div
          key={item.key ?? index}
          className={cn("flex min-w-0 flex-col gap-1", item.fullWidth && "sm:col-span-full")}
        >
          <dt className="text-xs font-medium text-muted-foreground">{item.label}</dt>
          <dd className="text-sm break-words text-foreground">
            {isEmpty(item.value) ? <span className="text-muted-foreground">—</span> : item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
