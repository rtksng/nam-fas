"use client";

import * as React from "react";
import { useController, type FieldPath, type FieldValues } from "react-hook-form";

import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

import { controlA11yProps, FieldFrame, getFieldIds, type FormFieldBaseProps } from "./field-frame";
import {
  formatBpsForInput,
  formatIntegerForInput,
  formatPaiseForInput,
  isBlankValue,
  parseIntegerInput,
  parseMoneyInput,
  parsePercentInput,
  type ParsedInput,
} from "./input-parsers";

type NumberValue = number | null | undefined;
type NativeInputProps = Omit<React.ComponentProps<"input">, "value" | "onChange" | "defaultValue" | "type" | "prefix">;

interface ParsedNumberInputProps extends NativeInputProps {
  value: NumberValue;
  /** Receives the parsed number, `emptyValue` for an empty input, or NaN when the text is invalid. */
  onValueChange: (value: NumberValue) => void;
  parse: (text: string) => ParsedInput<number>;
  format: (value: NumberValue) => string;
  emptyValue?: null | undefined;
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  groupClassName?: string;
}

function sameNumber(a: NumberValue, b: NumberValue): boolean {
  return Object.is(a, b) || (a == null && b == null);
}

/**
 * Text input that keeps what the user types and reports a parsed number. The text is re-derived from
 * `value` only when the value changes from outside (form reset, setValue).
 */
function ParsedNumberInput({
  value,
  onValueChange,
  parse,
  format,
  emptyValue,
  prefix,
  suffix,
  groupClassName,
  onBlur,
  ...inputProps
}: ParsedNumberInputProps) {
  const [text, setText] = React.useState(() => format(value));
  const [syncedValue, setSyncedValue] = React.useState<NumberValue>(value);
  if (!sameNumber(value, syncedValue)) {
    setSyncedValue(value);
    setText(format(value));
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const nextText = event.target.value;
    const parsed = parse(nextText);
    const next = parsed.kind === "valid" ? parsed.value : parsed.kind === "empty" ? emptyValue : Number.NaN;
    setText(nextText);
    setSyncedValue(next);
    onValueChange(next);
  }

  function handleBlur(event: React.FocusEvent<HTMLInputElement>) {
    const parsed = parse(text);
    if (parsed.kind === "valid") setText(format(parsed.value));
    onBlur?.(event);
  }

  return (
    <InputGroup className={groupClassName}>
      <InputGroupInput
        {...inputProps}
        type="text"
        autoComplete="off"
        value={text}
        onChange={handleChange}
        onBlur={handleBlur}
        className={cn("tabular-nums", inputProps.className)}
      />
      {prefix ? (
        <InputGroupAddon align="inline-start">
          <InputGroupText className="text-foreground/70">{prefix}</InputGroupText>
        </InputGroupAddon>
      ) : null}
      {suffix ? (
        <InputGroupAddon align="inline-end">
          <InputGroupText>{suffix}</InputGroupText>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

export interface MoneyInputProps extends NativeInputProps {
  /** Amount in integer paise. */
  value: NumberValue;
  /** Paise, `emptyValue` when cleared, or NaN while the text is not a valid amount. */
  onValueChange: (paise: NumberValue) => void;
  emptyValue?: null | undefined;
  groupClassName?: string;
}

/**
 * Rupee amount input: shows "₹ 1499.50", reports integer paise (149950). Accepts "1,499.50", "1499.5",
 * "₹1499" — never uses floating point.
 */
export function MoneyInput({ placeholder = "0.00", ...props }: MoneyInputProps) {
  return (
    <ParsedNumberInput
      {...props}
      placeholder={placeholder}
      inputMode="decimal"
      parse={parseMoneyInput}
      format={formatPaiseForInput}
      prefix="₹"
    />
  );
}

export interface PercentInputProps extends NativeInputProps {
  /** Basis points (1% = 100). */
  value: NumberValue;
  onValueChange: (bps: NumberValue) => void;
  emptyValue?: null | undefined;
  groupClassName?: string;
}

/** Percentage input: shows "12.5 %", reports basis points (1250). 0–100 %, up to 2 decimals. */
export function PercentInput({ placeholder = "0", ...props }: PercentInputProps) {
  return (
    <ParsedNumberInput
      {...props}
      placeholder={placeholder}
      inputMode="decimal"
      parse={parsePercentInput}
      format={formatBpsForInput}
      suffix="%"
    />
  );
}

export interface IntegerInputProps extends NativeInputProps {
  value: NumberValue;
  onValueChange: (value: NumberValue) => void;
  emptyValue?: null | undefined;
  allowNegative?: boolean;
  /** Unit after the number, e.g. "units", "g", "cm". */
  suffix?: React.ReactNode;
  groupClassName?: string;
}

/** Whole-number input (quantities, thresholds, dimensions). */
export function IntegerInput({ allowNegative = false, ...props }: IntegerInputProps) {
  const parse = React.useCallback((text: string) => parseIntegerInput(text, { allowNegative }), [allowNegative]);
  return (
    <ParsedNumberInput
      {...props}
      inputMode={allowNegative ? "text" : "numeric"}
      parse={parse}
      format={formatIntegerForInput}
    />
  );
}

// ───────────────────────────── React Hook Form fields ─────────────────────────────

interface NumericFieldExtraProps {
  placeholder?: string;
  /** Value stored when the input is cleared (default undefined; use null for PATCH forms). */
  emptyValue?: null | undefined;
  /** Message shown when the field is empty and the schema rejects it (default "This field is required."). */
  requiredMessage?: string;
  inputClassName?: string;
}

function numericErrorMessage(
  value: unknown,
  schemaMessage: string | undefined,
  invalidMessage: string,
  requiredMessage: string,
) {
  if (!schemaMessage) return undefined;
  if (typeof value === "number" && Number.isNaN(value)) return invalidMessage;
  if (isBlankValue(value)) return requiredMessage;
  return schemaMessage;
}

export interface FormMoneyFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>
  extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues>, NumericFieldExtraProps {}

/**
 * Money field: the admin types rupees, the form value is integer paise (number), `emptyValue` when
 * empty, NaN while the text is not a valid amount (so the schema blocks submission).
 */
export function FormMoneyField<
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
  emptyValue,
  requiredMessage = "Enter an amount.",
  inputClassName,
}: FormMoneyFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  const error = numericErrorMessage(
    fieldValue,
    fieldState.error?.message,
    "Enter a valid amount in rupees, for example 1499 or 1499.50.",
    requiredMessage,
  );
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
      <MoneyInput
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        ref={fieldRef}
        name={fieldName}
        value={fieldValue as NumberValue}
        onValueChange={fieldOnChange}
        onBlur={fieldOnBlur}
        emptyValue={emptyValue}
        disabled={disabled || fieldDisabled}
        placeholder={placeholder}
        className={inputClassName}
      />
    </FieldFrame>
  );
}

export type FormPercentFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> = FormMoneyFieldProps<TFieldValues, TName, TTransformedValues>;

/** Percentage field: the admin types "12.5", the form value is basis points (1250). */
export function FormPercentField<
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
  emptyValue,
  requiredMessage = "Enter a percentage.",
  inputClassName,
}: FormPercentFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  const error = numericErrorMessage(
    fieldValue,
    fieldState.error?.message,
    "Enter a percentage between 0 and 100, for example 5 or 12.5.",
    requiredMessage,
  );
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
      <PercentInput
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        ref={fieldRef}
        name={fieldName}
        value={fieldValue as NumberValue}
        onValueChange={fieldOnChange}
        onBlur={fieldOnBlur}
        emptyValue={emptyValue}
        disabled={disabled || fieldDisabled}
        placeholder={placeholder}
        className={inputClassName}
      />
    </FieldFrame>
  );
}

export interface FormNumberFieldProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
>
  extends FormFieldBaseProps<TFieldValues, TName, TTransformedValues>, NumericFieldExtraProps {
  allowNegative?: boolean;
  /** Unit shown after the number ("units", "g", "cm"). */
  suffix?: React.ReactNode;
}

/** Whole-number field (quantities, thresholds, weights); form value is a number. */
export function FormNumberField<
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
  emptyValue,
  requiredMessage = "Enter a number.",
  inputClassName,
  allowNegative = false,
  suffix,
}: FormNumberFieldProps<TFieldValues, TName, TTransformedValues>) {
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
  const error = numericErrorMessage(
    fieldValue,
    fieldState.error?.message,
    allowNegative ? "Enter a whole number, for example 5 or -2." : "Enter a whole number, for example 5.",
    requiredMessage,
  );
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
      <IntegerInput
        {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: Boolean(description), required })}
        ref={fieldRef}
        name={fieldName}
        value={fieldValue as NumberValue}
        onValueChange={fieldOnChange}
        onBlur={fieldOnBlur}
        emptyValue={emptyValue}
        allowNegative={allowNegative}
        suffix={suffix}
        disabled={disabled || fieldDisabled}
        placeholder={placeholder}
        className={inputClassName}
      />
    </FieldFrame>
  );
}
