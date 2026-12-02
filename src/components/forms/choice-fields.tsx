"use client";

import type * as React from "react";
import { useController, type FieldPath, type FieldValues } from "react-hook-form";

import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import { controlA11yProps, FieldFrame, getFieldIds, type FormFieldBaseProps } from "./field-frame";

export interface SelectOption<V extends string | number = string> {
  value: V;
  label: React.ReactNode;
  disabled?: boolean;
}

const NONE_VALUE = "__none__";

export interface FormSelectFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues> {
  /** Options; numeric values (e.g. GST rates in bps) are stored as numbers. */
  options: readonly SelectOption<string | number>[];
  placeholder?: string;
  /** Adds a first option (e.g. "No category") that sets the field to `emptyValue`. */
  noneLabel?: string;
  /** Value stored for the none option (default undefined; use null for PATCH forms that clear a field). */
  emptyValue?: null | undefined | "";
  triggerClassName?: string;
}

/** Dropdown (Radix Select) bound to a string or number field. */
export function FormSelectField<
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
  options,
  placeholder = "Select…",
  noneLabel,
  emptyValue,
  triggerClassName,
}: FormSelectFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  const current = fieldValue as string | number | null | undefined;
  const selected =
    current === null || current === undefined || current === "" ? (noneLabel ? NONE_VALUE : "") : String(current);
  const selectedOption = options.find((option) => String(option.value) === selected);
  // Explicit text so the choice is in the server-rendered HTML (Radix fills it in only after hydration).
  const selectedText = selected === NONE_VALUE ? noneLabel : selected ? (selectedOption?.label ?? selected) : undefined;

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
      <Select
        name={fieldName}
        value={selected}
        onValueChange={(next) => {
          if (next === NONE_VALUE) {
            fieldOnChange(emptyValue);
            return;
          }
          const option = options.find((candidate) => String(candidate.value) === next);
          fieldOnChange(option ? option.value : next);
        }}
        disabled={disabled || fieldDisabled}
      >
        <SelectTrigger
          ref={fieldRef}
          onBlur={fieldOnBlur}
          className={cn("w-full", triggerClassName)}
          {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        >
          <SelectValue placeholder={placeholder}>{selectedText}</SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-72">
          {noneLabel ? (
            <>
              <SelectItem value={NONE_VALUE}>{noneLabel}</SelectItem>
              <SelectSeparator />
            </>
          ) : null}
          {options.map((option) => (
            <SelectItem key={String(option.value)} value={String(option.value)} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldFrame>
  );
}

export type FormSwitchFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> = Omit<FormFieldBaseProps<TFieldValues, TName, TTransformedValues>, "required" | "optional">;

/** On/off switch bound to a boolean field; label and description on the left. */
export function FormSwitchField<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>({
  control,
  name,
  label,
  description,
  disabled,
  hideLabel,
  id,
  className,
}: FormSwitchFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  return (
    <FieldFrame
      control={control}
      name={name}
      ids={ids}
      label={label}
      description={description}
      error={error}
      hideLabel={hideLabel}
      className={cn("rounded-lg border bg-card p-3", className)}
      layout="label-first-inline"
    >
      <Switch
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description) })}
        ref={fieldRef}
        name={fieldName}
        checked={Boolean(fieldValue)}
        onCheckedChange={(checked) => fieldOnChange(checked)}
        onBlur={fieldOnBlur}
        disabled={disabled || fieldDisabled}
        className="mt-0.5"
      />
    </FieldFrame>
  );
}

export type FormCheckboxFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> = Omit<FormFieldBaseProps<TFieldValues, TName, TTransformedValues>, "optional">;

/** Checkbox bound to a boolean field; label to the right of the box. */
export function FormCheckboxField<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>({
  control,
  name,
  label,
  description,
  required,
  disabled,
  hideLabel,
  id,
  className,
}: FormCheckboxFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  return (
    <FieldFrame
      control={control}
      name={name}
      ids={ids}
      label={label}
      description={description}
      error={error}
      required={required}
      hideLabel={hideLabel}
      className={className}
      layout="control-first"
    >
      <Checkbox
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        ref={fieldRef}
        name={fieldName}
        checked={fieldValue === true}
        onCheckedChange={(checked) => fieldOnChange(checked === true)}
        onBlur={fieldOnBlur}
        disabled={disabled || fieldDisabled}
        className="mt-0.5"
      />
    </FieldFrame>
  );
}
