"use client";

import type * as React from "react";
import { useController, type FieldPath, type FieldValues } from "react-hook-form";

import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { controlA11yProps, FieldFrame, getFieldIds, type FormFieldBaseProps } from "./field-frame";

export interface FormTextFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues> {
  type?: "text" | "email" | "tel" | "url" | "search" | "password";
  placeholder?: string;
  autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  maxLength?: number;
  autoFocus?: boolean;
  readOnly?: boolean;
  /** Text or icon inside the input, before the value (e.g. "+91"). */
  prefix?: React.ReactNode;
  /** Text or icon inside the input, after the value (e.g. "cm"). */
  suffix?: React.ReactNode;
  /** Transforms the text on every change (e.g. `(v) => v.toUpperCase()` for SKUs). */
  transform?: (value: string) => string;
  inputClassName?: string;
}

/** Text input bound to a string field (null/undefined values display as ""). */
export function FormTextField<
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
  type = "text",
  placeholder,
  autoComplete,
  inputMode,
  maxLength,
  autoFocus,
  readOnly,
  prefix,
  suffix,
  transform,
  inputClassName,
}: FormTextFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  const inputProps = {
    ...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required }),
    ref: fieldRef,
    name: fieldName,
    type,
    value: (fieldValue as string | null | undefined) ?? "",
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      fieldOnChange(transform ? transform(event.target.value) : event.target.value),
    onBlur: fieldOnBlur,
    disabled: disabled || fieldDisabled,
    placeholder,
    autoComplete,
    inputMode,
    maxLength,
    autoFocus,
    readOnly,
  };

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
      {prefix || suffix ? (
        <InputGroup className={inputClassName}>
          <InputGroupInput {...inputProps} />
          {prefix ? (
            <InputGroupAddon align="inline-start">
              <InputGroupText>{prefix}</InputGroupText>
            </InputGroupAddon>
          ) : null}
          {suffix ? (
            <InputGroupAddon align="inline-end">
              <InputGroupText>{suffix}</InputGroupText>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
      ) : (
        <Input {...inputProps} className={inputClassName} />
      )}
    </FieldFrame>
  );
}

export interface FormTextareaFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues> {
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  /** Shows "used / max" under the field when `maxLength` is set. */
  showCount?: boolean;
  textareaClassName?: string;
}

/** Multi-line text bound to a string field. */
export function FormTextareaField<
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
  placeholder,
  rows = 3,
  maxLength,
  showCount = false,
  textareaClassName,
}: FormTextareaFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  const value = (fieldValue as string | null | undefined) ?? "";
  const counter =
    showCount && maxLength ? (
      <span className="ml-auto tabular-nums" aria-live="polite">
        {value.length}/{maxLength}
      </span>
    ) : null;

  return (
    <FieldFrame
      control={control}
      name={name}
      ids={ids}
      label={label}
      description={
        description || counter ? (
          <span className="flex items-start gap-3">
            {description ? <span>{description}</span> : null}
            {counter}
          </span>
        ) : undefined
      }
      error={error}
      required={required}
      optional={optional}
      hideLabel={hideLabel}
      className={className}
    >
      <Textarea
        {...controlA11yProps(ids, {
          invalid: Boolean(error),
          hasDescription: Boolean(description || counter),
          required,
        })}
        ref={fieldRef}
        name={fieldName}
        value={value}
        onChange={(event) => fieldOnChange(event.target.value)}
        onBlur={fieldOnBlur}
        disabled={disabled || fieldDisabled}
        placeholder={placeholder}
        rows={rows}
        maxLength={maxLength}
        className={cn("min-h-20", textareaClassName)}
      />
    </FieldFrame>
  );
}
