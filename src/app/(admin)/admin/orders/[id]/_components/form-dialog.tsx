"use client";

import * as React from "react";
import { useFormState, type Control, type FieldValues, type UseFormSetError } from "react-hook-form";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { applyApiFieldErrors, getErrorMessage, type ApplyFieldErrorsOptions } from "@/lib/http/client";
import { cn } from "@/lib/utils";

import { isKeyReused, KEY_REUSED_MESSAGE } from "./use-order-data";

/**
 * Shows a failed submission inside the form: field issues on their fields, everything else as a
 * form-level message. A reused Idempotency-Key gets a fresh key (`renewKey`) and an explanation.
 */
export function reportSubmitError<TFieldValues extends FieldValues>(
  form: { setError: UseFormSetError<TFieldValues> },
  error: unknown,
  options: { renewKey?: () => void; mapPath?: ApplyFieldErrorsOptions["mapPath"] } = {},
): void {
  if (isKeyReused(error)) {
    options.renewKey?.();
    form.setError("root.server", { type: "server", message: KEY_REUSED_MESSAGE });
    return;
  }
  if (applyApiFieldErrors(form, error, { mapPath: options.mapPath })) return;
  form.setError("root.server", { type: "server", message: getErrorMessage(error) });
}

const SIZE_CLASSES = { md: "sm:max-w-md", lg: "sm:max-w-lg", xl: "sm:max-w-2xl" } as const;

export interface FormDialogHelpers {
  /** Closes the dialog (use after a successful submit). */
  close: () => void;
  /** While busy, Escape, outside clicks and the close button do not close the dialog. */
  setBusy: (busy: boolean) => void;
}

export interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description: React.ReactNode;
  size?: keyof typeof SIZE_CLASSES;
  /** The form. It mounts fresh every time the dialog opens, so its state never leaks between openings. */
  children: (helpers: FormDialogHelpers) => React.ReactNode;
}

/**
 * Accessible dialog for a form: title and description, a scrollable body and a footer that stays
 * visible (see `DialogFormBody` / `DialogFormFooter`). It cannot be dismissed while the form submits.
 */
export function FormDialog({ open, onOpenChange, title, description, size = "lg", children }: FormDialogProps) {
  const [busy, setBusy] = React.useState(false);
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };
  const helpers = React.useMemo<FormDialogHelpers>(
    () => ({
      close: () => {
        setBusy(false);
        onOpenChange(false);
      },
      setBusy,
    }),
    [onOpenChange],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={cn("flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0", SIZE_CLASSES[size])}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogHeader className="border-b px-4 py-3 pr-12">
          <DialogTitle className="text-base leading-snug font-semibold">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children(helpers)}
      </DialogContent>
    </Dialog>
  );
}

/** Scrollable middle part of a `FormDialog` form. */
export function DialogFormBody({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className={cn("flex flex-col gap-5", className)}>{children}</div>
    </div>
  );
}

/** Footer of a `FormDialog` form (buttons). */
export function DialogFormFooter({ children }: { children: React.ReactNode }) {
  return <div className="border-t bg-muted/50 px-4 py-3">{children}</div>;
}

/** Form-level error from the server (`errors.root.server`), shown inside a dialog. */
export function FormServerError<TFieldValues extends FieldValues, TTransformedValues>({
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
      className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {message}
    </p>
  );
}
