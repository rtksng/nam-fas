"use client";

import { CalendarDays, Check, ChevronDown } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { DASHBOARD_MAX_RANGE_DAYS } from "@/modules/dashboard/dashboard.rules";

import {
  DASHBOARD_PRESET_LABELS,
  DASHBOARD_PRESETS,
  type DashboardRangeSelection,
  type DateRange,
  formatRangeLabel,
  matchingPreset,
  presetRange,
  selectionTitle,
  validateCustomRange,
} from "./dashboard-range";

export interface DateRangePickerProps {
  selection: DashboardRangeSelection;
  /** The dates currently requested. */
  range: DateRange;
  /** Today in the business time zone. */
  today: string;
  timeZone: string;
  /** New data for the chosen range is loading. */
  isUpdating?: boolean;
  onChange: (selection: DashboardRangeSelection) => void;
}

/**
 * Reporting-period control: quick ranges as rows (the selected one is ticked) and a custom from/to range
 * underneath. The custom range is checked with the API's rules before it is applied.
 */
export function DateRangePicker({ selection, range, today, timeZone, isUpdating, onChange }: DateRangePickerProps) {
  const [open, setOpen] = React.useState(false);
  const title = selectionTitle(selection, today);
  const dates = formatRangeLabel(range);

  return (
    <div className="flex items-center gap-2">
      {isUpdating ? (
        <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner className="size-3.5" aria-hidden="true" />
          Updating…
        </span>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {/* The name comes from the words shown (WCAG 2.5.3), with "Date range" before them for screen readers. */}
          <Button variant="outline" className="h-auto min-h-9 max-w-full justify-start gap-2 whitespace-normal">
            <CalendarDays className="text-muted-foreground" aria-hidden="true" />
            <span className="sr-only">Date range: </span>
            <span className="font-medium">{title}</span>
            <span className="sr-only">, </span>
            <span className="font-normal text-muted-foreground max-sm:sr-only">{dates}</span>
            <ChevronDown className="ml-auto text-muted-foreground" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label="Choose the date range"
          className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-0"
        >
          <RangeOptions
            selection={selection}
            range={range}
            today={today}
            timeZone={timeZone}
            onSelect={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function RangeOptions({
  selection,
  range,
  today,
  timeZone,
  onSelect,
}: {
  selection: DashboardRangeSelection;
  range: DateRange;
  today: string;
  timeZone: string;
  onSelect: (selection: DashboardRangeSelection) => void;
}) {
  // Mounted each time the popover opens, so the custom fields start from the current period.
  const [from, setFrom] = React.useState(range.from);
  const [to, setTo] = React.useState(range.to);
  const [issue, setIssue] = React.useState<{ path: "from" | "to"; message: string } | null>(null);
  const formId = React.useId();
  const errorId = `${formId}-error`;
  const activePreset = selection.kind === "preset" ? selection.preset : matchingPreset(selection, today);

  function applyCustom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = validateCustomRange({ from, to });
    if (!result.ok) {
      setIssue(result.issue);
      document.getElementById(`${formId}-${result.issue.path}`)?.focus();
      return;
    }
    setIssue(null);
    const preset = matchingPreset(result.range, today);
    onSelect(preset ? { kind: "preset", preset } : { kind: "custom", ...result.range });
  }

  return (
    <>
      <div role="group" aria-label="Quick ranges" className="flex flex-col p-1">
        {DASHBOARD_PRESETS.map((preset) => {
          const selected = preset === activePreset;
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect({ kind: "preset", preset })}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
                selected && "font-semibold",
              )}
            >
              <span className="flex-1">{DASHBOARD_PRESET_LABELS[preset]}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {formatRangeLabel(presetRange(preset, today))}
              </span>
              <Check
                className={cn("size-4 shrink-0 text-primary", !selected && "invisible")}
                strokeWidth={2.5}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
      <Separator />
      <form onSubmit={applyCustom} noValidate className="flex flex-col gap-3 p-3" aria-labelledby={`${formId}-title`}>
        <p id={`${formId}-title`} className="text-sm font-medium text-foreground">
          Custom range
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Field data-invalid={issue?.path === "from" || undefined} className="gap-1.5">
            <FieldLabel htmlFor={`${formId}-from`} className="text-xs">
              From
            </FieldLabel>
            <Input
              id={`${formId}-from`}
              type="date"
              value={from}
              max={today}
              onChange={(event) => {
                setFrom(event.target.value);
                setIssue(null);
              }}
              aria-invalid={issue?.path === "from" || undefined}
              aria-describedby={issue?.path === "from" ? errorId : undefined}
              className="px-2 text-sm"
            />
          </Field>
          <Field data-invalid={issue?.path === "to" || undefined} className="gap-1.5">
            <FieldLabel htmlFor={`${formId}-to`} className="text-xs">
              To
            </FieldLabel>
            <Input
              id={`${formId}-to`}
              type="date"
              value={to}
              max={today}
              onChange={(event) => {
                setTo(event.target.value);
                setIssue(null);
              }}
              aria-invalid={issue?.path === "to" || undefined}
              aria-describedby={issue?.path === "to" ? errorId : undefined}
              className="px-2 text-sm"
            />
          </Field>
        </div>
        {issue ? <FieldError id={errorId}>{issue.message}</FieldError> : null}
        <p className="text-xs text-muted-foreground">
          Up to {DASHBOARD_MAX_RANGE_DAYS} days. Days follow your business time zone ({timeZone}).
        </p>
        <Button type="submit" size="sm" className="self-end">
          Show this range
        </Button>
      </form>
    </>
  );
}
