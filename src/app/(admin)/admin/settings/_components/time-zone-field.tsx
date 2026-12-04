"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import * as React from "react";
import { useController, type Control } from "react-hook-form";

import { controlA11yProps, FieldFrame, getFieldIds } from "@/components/forms/field-frame";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import type { SettingsFormOutput, SettingsFormValues } from "./settings-form-model";
import { timeZoneKeywords, timeZoneLabel, timeZoneOffsetLabel, timeZoneOptions } from "./time-zones";

export interface TimeZoneFieldProps {
  control: Control<SettingsFormValues, unknown, SettingsFormOutput>;
  /** Today (business-local date) — offsets are shown for this day, so DST zones read correctly. */
  today: string;
  description?: React.ReactNode;
}

/** Searchable list of IANA time zones (the saved one is always included). */
export function TimeZoneField({ control, today, description }: TimeZoneFieldProps) {
  // Destructured: the compiler treats an object whose `ref` is passed on as a ref (react-hooks/refs).
  const {
    field: { ref: fieldRef, value: fieldValue, onChange: fieldOnChange, onBlur: fieldOnBlur },
    fieldState,
  } = useController({ control, name: "timeZone" });
  const [open, setOpen] = React.useState(false);
  const ids = getFieldIds("timeZone");
  const error = fieldState.error?.message;
  const referenceInstant = React.useMemo(() => new Date(`${today}T12:00:00Z`), [today]);
  const selectedOffset = fieldValue ? timeZoneOffsetLabel(fieldValue, referenceInstant) : "";

  return (
    <FieldFrame
      control={control}
      name="timeZone"
      ids={ids}
      label="Business time zone"
      description={description}
      error={error}
      required
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={fieldRef}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            onBlur={fieldOnBlur}
            className="h-auto min-h-9 w-full justify-between font-normal whitespace-normal"
            {...controlA11yProps(ids, {
              invalid: Boolean(error),
              hasDescription: Boolean(description),
              required: true,
            })}
            aria-label={`Business time zone: ${fieldValue || "not chosen"}${selectedOffset ? ` (${selectedOffset})` : ""}`}
          >
            <span className="min-w-0 text-left break-words">
              {fieldValue ? (
                <>
                  {fieldValue}
                  {selectedOffset ? <span className="text-muted-foreground"> · {selectedOffset}</span> : null}
                </>
              ) : (
                <span className="text-muted-foreground">Choose a time zone</span>
              )}
            </span>
            <ChevronsUpDown className="text-muted-foreground" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label="Choose the business time zone"
          className="w-(--radix-popover-trigger-width) min-w-72 p-0"
        >
          <TimeZoneList
            value={fieldValue}
            referenceInstant={referenceInstant}
            onSelect={(zone) => {
              fieldOnChange(zone);
              setOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
    </FieldFrame>
  );
}

/** Brings the selected zone into view when the list opens. */
function scrollIntoView(node: HTMLDivElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

/** Mounted only while the list is open: builds the options and their offsets once per opening. */
function TimeZoneList({
  value,
  referenceInstant,
  onSelect,
}: {
  value: string;
  referenceInstant: Date;
  onSelect: (zone: string) => void;
}) {
  const options = React.useMemo(
    () =>
      timeZoneOptions(value).map((zone) => ({
        zone,
        label: timeZoneLabel(zone),
        offset: timeZoneOffsetLabel(zone, referenceInstant),
        keywords: timeZoneKeywords(zone),
      })),
    // The list is built when it opens; the selected value does not need to rebuild it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [referenceInstant],
  );
  return (
    <Command defaultValue={value} loop>
      <CommandInput placeholder="Search a city or region, e.g. Kolkata" />
      <CommandList className="max-h-72">
        <CommandEmpty>No time zone found.</CommandEmpty>
        <CommandGroup>
          {options.map((option) => (
            <CommandItem
              key={option.zone}
              ref={option.zone === value ? scrollIntoView : undefined}
              value={option.zone}
              keywords={option.keywords}
              onSelect={() => onSelect(option.zone)}
              className="gap-2"
            >
              <Check
                className={cn("size-4 shrink-0", option.zone === value ? "opacity-100" : "opacity-0")}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 break-words">{option.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{option.offset}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
