"use client";

import Link from "next/link";
import type * as React from "react";
import { useFormState, type Control, type FieldValues } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export interface FormActionsProps<TFieldValues extends FieldValues = FieldValues, TTransformedValues = TFieldValues> {
  /** When given, the submit button shows the pending state while the form is submitting. */
  control?: Control<TFieldValues, unknown, TTransformedValues>;
  /** Explicit pending state (e.g. `mutation.isPending`); combined with the form's `isSubmitting`. */
  isPending?: boolean;
  submitLabel?: string;
  /** Default "Saving…". */
  pendingLabel?: string;
  /** Cancel navigates here… */
  cancelHref?: string;
  /** …or runs this (e.g. close a dialog). Omit both to hide the Cancel button. */
  onCancel?: () => void;
  cancelLabel?: string;
  /** Disables the submit button (e.g. nothing changed yet). */
  disabled?: boolean;
  /** Greys out Cancel as well, e.g. while a photo uploads (when the dialog cannot be closed either). */
  cancelDisabled?: boolean;
  /** `id` of the <form> when the actions are rendered outside it. */
  form?: string;
  /** Red submit button. */
  destructive?: boolean;
  /** Keeps the bar visible at the bottom of the viewport on long forms. */
  sticky?: boolean;
  /** Extra buttons, shown on the left. */
  children?: React.ReactNode;
  className?: string;
}

/** Cancel + submit buttons for a form, with a pending spinner. */
export function FormActions<TFieldValues extends FieldValues = FieldValues, TTransformedValues = TFieldValues>({
  control,
  ...props
}: FormActionsProps<TFieldValues, TTransformedValues>) {
  if (control) return <FormActionsWithState control={control} {...props} />;
  return <FormActionsView {...props} pending={Boolean(props.isPending)} />;
}

function FormActionsWithState<TFieldValues extends FieldValues, TTransformedValues>({
  control,
  ...props
}: FormActionsProps<TFieldValues, TTransformedValues> & {
  control: Control<TFieldValues, unknown, TTransformedValues>;
}) {
  const { isSubmitting } = useFormState({ control });
  return <FormActionsView {...props} pending={isSubmitting || Boolean(props.isPending)} />;
}

function FormActionsView({
  pending,
  submitLabel = "Save",
  pendingLabel = "Saving…",
  cancelHref,
  onCancel,
  cancelLabel = "Cancel",
  disabled,
  cancelDisabled,
  form,
  destructive,
  sticky,
  children,
  className,
}: Omit<FormActionsProps, "control" | "isPending"> & { pending: boolean }) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-end gap-2",
        sticky &&
          "sticky bottom-0 z-10 -mx-4 border-t bg-background/95 px-4 py-3 backdrop-blur-sm md:-mx-6 md:px-6 lg:-mx-8 lg:px-8",
        className,
      )}
    >
      {children ? <div className="mr-auto flex flex-wrap items-center gap-2">{children}</div> : null}
      {cancelHref ? (
        <Button variant="outline" asChild>
          <Link href={cancelHref}>{cancelLabel}</Link>
        </Button>
      ) : onCancel ? (
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending || cancelDisabled}>
          {cancelLabel}
        </Button>
      ) : null}
      <Button
        type="submit"
        form={form}
        disabled={disabled || pending}
        aria-busy={pending || undefined}
        className={cn(destructive && "bg-destructive text-white hover:bg-destructive/90")}
      >
        {pending ? <Spinner aria-hidden="true" /> : null}
        {pending ? pendingLabel : submitLabel}
      </Button>
    </div>
  );
}
