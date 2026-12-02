"use client";

import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import * as React from "react";
import { useController, type Control, type FieldPath, type FieldValues } from "react-hook-form";

import { FieldLabelText } from "@/components/forms/field-frame";
import { useFieldSummaryEntry } from "@/components/forms/field-registry";
import { fieldIdFor } from "@/components/forms/form-errors";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { cn } from "@/lib/utils";

export interface ChoiceOption<V extends string> {
  value: V;
  label: string;
  /** Second line (card layout only). */
  description?: string;
}

export interface ChoiceChipsFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> {
  control: Control<TFieldValues, unknown, TTransformedValues>;
  name: TName;
  label: string;
  description?: React.ReactNode;
  options: readonly ChoiceOption<string>[];
  required?: boolean;
  /** "chips": compact pills that wrap; "cards": equal-width options with a description line. */
  layout?: "chips" | "cards";
  /** Called after the field value changed through this control. */
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * Single choice shown as selectable pills or cards (a radio group: arrow keys move between options).
 * Bound to a string field; wired into `FormErrorSummary` like the shared form fields.
 */
export function ChoiceChipsField<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>({
  control,
  name,
  label,
  description,
  options,
  required,
  layout = "chips",
  onValueChange,
  disabled,
  className,
}: ChoiceChipsFieldProps<TFieldValues, TName, TTransformedValues>) {
  const {
    field: { ref: fieldRef, value: fieldValue, onChange: fieldOnChange, onBlur: fieldOnBlur, disabled: fieldDisabled },
    fieldState,
  } = useController({ control, name });
  const error = fieldState.error?.message;
  useFieldSummaryEntry(control, name, label, error);
  const baseId = fieldIdFor(name);
  const labelId = `${baseId}-label`;
  const descriptionId = `${baseId}-description`;
  const errorId = `${baseId}-error`;
  const value = typeof fieldValue === "string" ? fieldValue : "";
  const focusIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const describedBy =
    [description ? descriptionId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <Field data-invalid={error ? true : undefined} className={className}>
      <div id={labelId} className="flex w-fit gap-2 text-sm leading-snug font-medium">
        <FieldLabelText label={label} required={required} />
      </div>
      <RadioGroupPrimitive.Root
        value={value}
        onValueChange={(next) => {
          fieldOnChange(next);
          onValueChange?.(next);
        }}
        disabled={disabled || fieldDisabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        className={cn(layout === "chips" ? "flex flex-wrap gap-2" : "grid grid-cols-1 gap-2 sm:grid-cols-2")}
      >
        {options.map((option, index) => (
          <RadioGroupPrimitive.Item
            key={option.value}
            value={option.value}
            // RHF and the error summary focus the selected (or first) option.
            ref={index === focusIndex ? fieldRef : undefined}
            id={index === focusIndex ? baseId : undefined}
            onBlur={fieldOnBlur}
            className={cn(
              "group border-input bg-background text-sm transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
              "data-[state=checked]:border-primary data-[state=checked]:bg-primary/10 data-[state=checked]:text-foreground",
              error && "border-destructive/60",
              layout === "chips"
                ? "inline-flex h-9 items-center rounded-full border px-3.5 data-[state=checked]:font-medium"
                : "flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left",
            )}
          >
            {layout === "cards" ? (
              <>
                <span className="flex items-center gap-2 font-medium">
                  <span
                    aria-hidden="true"
                    className="flex size-4 shrink-0 items-center justify-center rounded-full border border-input group-data-[state=checked]:border-primary"
                  >
                    <RadioGroupPrimitive.Indicator className="size-2 rounded-full bg-primary" />
                  </span>
                  {option.label}
                </span>
                {option.description ? (
                  <span className="pl-6 text-xs text-muted-foreground">{option.description}</span>
                ) : null}
              </>
            ) : (
              option.label
            )}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
      {description ? <FieldDescription id={descriptionId}>{description}</FieldDescription> : null}
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </Field>
  );
}
