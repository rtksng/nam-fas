"use client";

import type * as React from "react";
import type { Control, FieldPath, FieldValues } from "react-hook-form";

import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { cn } from "@/lib/utils";

import { useFieldSummaryEntry } from "./field-registry";
import { fieldIdFor } from "./form-errors";

/** Props shared by every `Form*Field` component. */
export interface FormFieldBaseProps<
  TFieldValues extends FieldValues,
  TName extends FieldPath<TFieldValues>,
  TTransformedValues = TFieldValues,
> {
  /** `form.control` from `useForm()`. */
  control: Control<TFieldValues, unknown, TTransformedValues>;
  /** Field path, e.g. "name" or "shippingAddress.city". */
  name: TName;
  label: React.ReactNode;
  /** Help text under the control (linked with aria-describedby). */
  description?: React.ReactNode;
  /** Marks the field required (asterisk + aria-required). Validation itself comes from the schema. */
  required?: boolean;
  /** Adds an "(optional)" hint to the label. */
  optional?: boolean;
  disabled?: boolean;
  /** Visually hides the label (screen readers still read it). */
  hideLabel?: boolean;
  /** Overrides the generated control id (`field-<name>`). */
  id?: string;
  className?: string;
}

export interface FieldIds {
  id: string;
  descriptionId: string;
  errorId: string;
}

export function getFieldIds(name: string, id?: string): FieldIds {
  const controlId = id ?? fieldIdFor(name);
  return { id: controlId, descriptionId: `${controlId}-description`, errorId: `${controlId}-error` };
}

/** aria/id props for the control element of a field. */
export function controlA11yProps(
  ids: FieldIds,
  options: { invalid: boolean; hasDescription: boolean; required?: boolean },
): { id: string; "aria-invalid"?: true; "aria-describedby"?: string; "aria-required"?: true } {
  const describedBy = [options.hasDescription ? ids.descriptionId : null, options.invalid ? ids.errorId : null]
    .filter(Boolean)
    .join(" ");
  return {
    id: ids.id,
    ...(options.invalid ? { "aria-invalid": true as const } : {}),
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(options.required ? { "aria-required": true as const } : {}),
  };
}

export function FieldLabelText({
  label,
  required,
  optional,
}: {
  label: React.ReactNode;
  required?: boolean;
  optional?: boolean;
}) {
  return (
    <>
      {label}
      {required ? (
        <span aria-hidden="true" className="-ml-1 text-destructive">
          *
        </span>
      ) : null}
      {optional && !required ? <span className="-ml-0.5 font-normal text-muted-foreground">(optional)</span> : null}
    </>
  );
}

interface FieldFrameProps {
  /** The form's `control` and the field name: used to feed `FormErrorSummary` (label + shown message). */
  control: object;
  name: string;
  ids: FieldIds;
  label: React.ReactNode;
  description?: React.ReactNode;
  error?: string;
  required?: boolean;
  optional?: boolean;
  hideLabel?: boolean;
  className?: string;
  /**
   * "control-first" renders the control before the label (checkboxes); "label-first-inline" puts the
   * label/description on the left and the control on the right (switches).
   */
  layout?: "stacked" | "control-first" | "label-first-inline";
  children: React.ReactNode;
}

/** Label + control + description + error, wired for accessibility. */
export function FieldFrame({
  control,
  name,
  ids,
  label,
  description,
  error,
  required,
  optional,
  hideLabel,
  className,
  layout = "stacked",
  children,
}: FieldFrameProps) {
  useFieldSummaryEntry(control, name, label, error);
  const invalid = Boolean(error);
  const labelNode = (
    <FieldLabel htmlFor={ids.id} className={cn(hideLabel && "sr-only")}>
      <FieldLabelText label={label} required={required} optional={optional} />
    </FieldLabel>
  );
  const descriptionNode = description ? (
    <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
  ) : null;
  const errorNode = error ? <FieldError id={ids.errorId}>{error}</FieldError> : null;

  if (layout === "stacked") {
    return (
      <Field data-invalid={invalid || undefined} className={className}>
        {labelNode}
        {children}
        {descriptionNode}
        {errorNode}
      </Field>
    );
  }

  if (layout === "control-first") {
    return (
      <Field orientation="horizontal" data-invalid={invalid || undefined} className={cn("items-start", className)}>
        {children}
        <FieldContent>
          {labelNode}
          {descriptionNode}
          {errorNode}
        </FieldContent>
      </Field>
    );
  }

  return (
    <Field
      orientation="horizontal"
      data-invalid={invalid || undefined}
      className={cn("items-start justify-between gap-4", className)}
    >
      <FieldContent>
        {labelNode}
        {descriptionNode}
        {errorNode}
      </FieldContent>
      {children}
    </Field>
  );
}
