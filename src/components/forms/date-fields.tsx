"use client";

import { useController, type FieldPath, type FieldValues } from "react-hook-form";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import { controlA11yProps, FieldFrame, getFieldIds, type FormFieldBaseProps } from "./field-frame";
import { fromDateTimeLocalValue, toDateTimeLocalValue } from "./input-parsers";

export interface FormDateFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues> {
  /** "YYYY-MM-DD" bounds. */
  min?: string;
  max?: string;
  /** Value stored when cleared (default undefined; use null for PATCH forms). */
  emptyValue?: null | undefined | "";
  inputClassName?: string;
}

/** Calendar date (native date picker); form value is "YYYY-MM-DD". */
export function FormDateField<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>({
  control,
  name,
  label,
  description,
  required,
  optional,
  disabled,
  hideLabel,
  id,
  className,
  min,
  max,
  emptyValue,
  inputClassName,
}: FormDateFieldProps<TFieldValues, TName, TTransformedValues>) {
  const {
    field: {
      ref: fieldRef,
      name: fieldName,
      value: fieldValue,
      onChange: fieldOnChange,
      onBlur: fieldOnBlur,
      disabled: fieldDisabled,
    },
    fieldState,
  } = useController({ control, name });
  const ids = getFieldIds(name, id);
  const error = fieldState.error?.message;
  const value = typeof fieldValue === "string" ? fieldValue.slice(0, 10) : "";
  return (
    <FieldFrame
      control={control}
      name={name}
      ids={ids}
      label={label}
      description={description}
      error={error}
      required={required}
      optional={optional}
      hideLabel={hideLabel}
      className={className}
    >
      <Input
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        ref={fieldRef}
        name={fieldName}
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(event) => fieldOnChange(event.target.value || emptyValue)}
        onBlur={fieldOnBlur}
        disabled={disabled || fieldDisabled}
        className={cn("w-full sm:max-w-56", inputClassName)}
      />
    </FieldFrame>
  );
}

export interface FormDateTimeFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues> {
  /** Upper bound as an ISO instant (e.g. `new Date().toISOString()` to forbid future times). */
  max?: string;
  min?: string;
  emptyValue?: null | undefined | "";
  inputClassName?: string;
}

/**
 * Date and time in the business time zone (settings); the form value is a UTC ISO string
 * ("2026-11-26T08:35:00.000Z"), as expected by fields such as `paidAt` and `placedAt`.
 */
export function FormDateTimeField<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>({
  control,
  name,
  label,
  description,
  required,
  optional,
  disabled,
  hideLabel,
  id,
  className,
  min,
  max,
  emptyValue,
  inputClassName,
}: FormDateTimeFieldProps<TFieldValues, TName, TTransformedValues>) {
  const { timeZone } = useBusinessSettings();
  const {
    field: {
      ref: fieldRef,
      name: fieldName,
      value: fieldValue,
      onChange: fieldOnChange,
      onBlur: fieldOnBlur,
      disabled: fieldDisabled,
    },
    fieldState,
  } = useController({ control, name });
  const ids = getFieldIds(name, id);
  const error = fieldState.error?.message;
  const value = toDateTimeLocalValue(fieldValue as string | Date | null | undefined, timeZone);
  return (
    <FieldFrame
      control={control}
      name={name}
      ids={ids}
      label={label}
      description={description}
      error={error}
      required={required}
      optional={optional}
      hideLabel={hideLabel}
      className={className}
    >
      <Input
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        ref={fieldRef}
        name={fieldName}
        type="datetime-local"
        value={value}
        min={min ? toDateTimeLocalValue(min, timeZone) : undefined}
        max={max ? toDateTimeLocalValue(max, timeZone) : undefined}
        onChange={(event) => fieldOnChange(fromDateTimeLocalValue(event.target.value, timeZone) ?? emptyValue)}
        onBlur={fieldOnBlur}
        disabled={disabled || fieldDisabled}
        className={cn("w-full sm:max-w-64", inputClassName)}
      />
    </FieldFrame>
  );
}
