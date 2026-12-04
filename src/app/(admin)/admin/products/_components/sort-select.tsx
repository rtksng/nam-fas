"use client";

import { ArrowUpDown } from "lucide-react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface SortSelectProps<S extends string> {
  value: S;
  options: readonly { value: S; label: string }[];
  onChange: (value: S) => void;
  /** Accessible name and visible prefix (default "Sort"). */
  label?: string;
  className?: string;
}

/** Compact "Sort: Newest first" dropdown for list toolbars (works on phones, unlike column headers). */
export function SortSelect<S extends string>({
  value,
  options,
  onChange,
  label = "Sort",
  className,
}: SortSelectProps<S>) {
  const selected = options.find((option) => option.value === value);
  return (
    <Select value={value} onValueChange={(next) => onChange(next as S)}>
      <SelectTrigger aria-label={label} className={cn("w-full min-w-48 sm:w-auto", className)}>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <ArrowUpDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="shrink-0 text-muted-foreground">{label}:</span>
          <SelectValue className="min-w-0 break-words">{selected?.label ?? value}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
