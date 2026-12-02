"use client";

import { CircleAlert } from "lucide-react";
import { useFormState, type Control, type FieldValues } from "react-hook-form";

/**
 * Form-level error (e.g. a server message without a field, set by `applyApiFieldErrors` as
 * `errors.root.server`). Used in dialogs instead of `FormErrorSummary`: dialog fields show their own
 * errors, and the summary's links would point at same-named fields of the page behind the dialog.
 */
export function FormRootError<TFieldValues extends FieldValues, TTransformedValues = TFieldValues>({
  control,
}: {
  control: Control<TFieldValues, unknown, TTransformedValues>;
}) {
  const { errors } = useFormState({ control });
  const root = errors.root as { message?: string; server?: { message?: string } } | undefined;
  const message = root?.server?.message ?? root?.message;
  if (!message) return null;
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {message}
    </p>
  );
}
