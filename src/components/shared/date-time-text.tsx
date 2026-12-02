"use client";

import type * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { formatDate, formatDateOnly, formatDateTime } from "@/lib/datetime";
import { cn } from "@/lib/utils";

type DateInput = Date | string | number | null | undefined;

interface DateDisplayProps extends Omit<React.ComponentProps<"time">, "children" | "dateTime"> {
  value: DateInput;
  /** Shown when the value is empty or invalid (default "—"). */
  fallback?: React.ReactNode;
}

function toValidDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "26 Nov 2026, 2:05 pm" in the business time zone (from settings). */
export function DateTimeText({ value, fallback = "—", className, ...props }: DateDisplayProps) {
  const { timeZone } = useBusinessSettings();
  const date = toValidDate(value);
  if (!date) return <span className={cn("text-muted-foreground", className)}>{fallback}</span>;
  return (
    <time
      dateTime={date.toISOString()}
      title={`${formatDateTime(date, timeZone)} (${timeZone})`}
      className={cn("whitespace-nowrap tabular-nums", className)}
      suppressHydrationWarning
      {...props}
    >
      {formatDateTime(date, timeZone)}
    </time>
  );
}

export interface DateTextProps extends DateDisplayProps {
  /**
   * The value is a calendar date ("2026-11-26" or a DB DATE at UTC midnight): shown as-is without
   * time-zone conversion.
   */
  dateOnly?: boolean;
}

/** "26 Nov 2026" — the business-time-zone day of an instant, or a calendar date with `dateOnly`. */
export function DateText({ value, dateOnly = false, fallback = "—", className, ...props }: DateTextProps) {
  const { timeZone } = useBusinessSettings();
  const date = toValidDate(value);
  if (!date) return <span className={cn("text-muted-foreground", className)}>{fallback}</span>;
  const text = dateOnly ? formatDateOnly(typeof value === "string" ? value : date) : formatDate(date, timeZone);
  return (
    <time
      dateTime={dateOnly ? date.toISOString().slice(0, 10) : date.toISOString()}
      className={cn("whitespace-nowrap tabular-nums", className)}
      suppressHydrationWarning
      {...props}
    >
      {text}
    </time>
  );
}
