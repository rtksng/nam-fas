"use client";

import type { Column } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import "./column-meta";

export interface SortableHeaderProps<TData, TValue> {
  column: Column<TData, TValue>;
  title: string;
  className?: string;
}

/**
 * Clickable column header for server-sorted tables:
 * `header: ({ column }) => <SortableHeader column={column} title="Name" />`.
 * Falls back to plain text when the column (or the table) cannot sort.
 */
export function SortableHeader<TData, TValue>({ column, title, className }: SortableHeaderProps<TData, TValue>) {
  if (!column.getCanSort()) return <span className={className}>{title}</span>;
  const sorted = column.getIsSorted();
  const Icon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ChevronsUpDown;
  const alignRight = column.columnDef.meta?.align === "right";
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={column.getToggleSortingHandler()}
      data-sorted={sorted || undefined}
      className={cn(
        "h-8 gap-1 px-2 text-[length:inherit] font-[inherit] text-inherit hover:bg-muted data-sorted:text-foreground",
        alignRight ? "-mr-2" : "-ml-2",
        className,
      )}
    >
      {title}
      <Icon className={cn("size-3.5", !sorted && "opacity-60")} aria-hidden="true" />
      <span className="sr-only">
        {sorted === "asc" ? "(sorted ascending)" : sorted === "desc" ? "(sorted descending)" : "(click to sort)"}
      </span>
    </Button>
  );
}
