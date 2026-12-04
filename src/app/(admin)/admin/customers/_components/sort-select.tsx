"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface SortSelectProps<S extends string> {
  value: S;
  onChange: (value: S) => void;
  options: readonly { value: S; label: string }[];
  /** Visible prefix and accessible name (default "Sort"). */
  label?: string;
  className?: string;
}

/** Toolbar dropdown for the list order ("Sort: Newest first"). */
export function SortSelect<S extends string>({
  value,
  onChange,
  options,
  label = "Sort",
  className,
}: SortSelectProps<S>) {
  const selected = options.find((option) => option.value === value);
  return (
    <Select value={value} onValueChange={(next) => onChange(next as S)}>
      <SelectTrigger aria-label={label} className={cn("w-full min-w-44 sm:w-auto", className)}>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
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
