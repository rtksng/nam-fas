"use client";

import * as React from "react";

import { InfoTip } from "@/components/shared/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";

/** Info button with a tap-friendly explanation tooltip (shared with `StatCard`). */
export { InfoTip };

export interface MetricSectionProps {
  id: string;
  title: string;
  /** Which period the figures cover, e.g. "Orders placed 28 Oct – 26 Nov 2026" or "Right now". */
  caption?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

/** A titled group of figures (the tiles themselves are cards; the group is not). */
export function MetricSection({ id, title, caption, children, className }: MetricSectionProps) {
  const headingId = `${id}-title`;
  return (
    <section aria-labelledby={headingId} className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className="text-base font-semibold text-foreground">
          {title}
        </h2>
        {caption ? <p className="text-xs text-muted-foreground">{caption}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** A small caption above a group of tiles inside a section ("In this period", "Right now"). */
export function GroupLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-medium text-muted-foreground">{children}</p>;
}

/**
 * Money for a stat tile: the exact amount, set smaller as it gets longer (₹10 lakh and more) so it never
 * overflows a narrow tile.
 */
export function TileMoney({ value }: { value: number }) {
  const text = formatINR(value);
  return (
    <span
      className={cn(
        "whitespace-nowrap",
        text.length >= 15 ? "text-lg" : text.length >= 13 ? "text-xl" : undefined,
        value < 0 && "text-destructive",
      )}
    >
      {text}
    </span>
  );
}

const countFormat = new Intl.NumberFormat("en-IN");

/** Whole numbers with Indian digit grouping: 123456 → "1,23,456". */
export function formatCount(value: number): string {
  return countFormat.format(value);
}

export interface MiniStatProps {
  label: string;
  value: React.ReactNode;
  /** Definition shown in an info tooltip. */
  tooltip?: React.ReactNode;
  /** Small text or link under the value. */
  hint?: React.ReactNode;
  isLoading?: boolean;
  className?: string;
}

/** Compact figure for secondary metrics inside a card (catalogue, stock, customers). */
export function MiniStat({ label, value, tooltip, hint, isLoading = false, className }: MiniStatProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2.5", className)}>
      <dt className="flex min-w-0 items-center gap-1 text-xs font-medium text-muted-foreground">
        <span className="min-w-0 break-words">{label}</span>
        {tooltip ? <InfoTip label={label}>{tooltip}</InfoTip> : null}
      </dt>
      <dd className="flex min-w-0 flex-col gap-0.5">
        {isLoading ? (
          <Skeleton className="h-6 w-20" />
        ) : (
          <span className="text-lg font-semibold break-words text-foreground">{value}</span>
        )}
        {hint && !isLoading ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </dd>
    </div>
  );
}
