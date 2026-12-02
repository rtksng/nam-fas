"use client";

import * as React from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { getErrorMessage } from "@/lib/http/client";
import { cn } from "@/lib/utils";

export interface ConfirmReasonOptions {
  label: string;
  placeholder?: string;
  description?: React.ReactNode;
  /** Default true. */
  required?: boolean;
  /** Minimum trimmed length when provided (default 1 when required). */
  minLength?: number;
  /** Default 500. */
  maxLength?: number;
}

export interface ConfirmDialogProps {
  /** Element that opens the dialog (uncontrolled use). */
  trigger?: React.ReactNode;
  /** Controlled open state (use with `onOpenChange`, e.g. when opened from a dropdown menu). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Extra content between the description and the buttons (e.g. a summary of what will change). */
  children?: React.ReactNode;
  confirmLabel?: string;
  /** Shown on the confirm button while `onConfirm` runs (default "Please wait…"). */
  pendingLabel?: string;
  cancelLabel?: string;
  /** Red confirm button for destructive / irreversible actions. */
  destructive?: boolean;
  /** Ask for a reason (e.g. cancelling an order); passed to `onConfirm`. */
  reason?: ConfirmReasonOptions;
  /**
   * Runs the action. The dialog stays open while the promise is pending and closes when it resolves.
   * If it throws, the error message is shown inside the dialog and it stays open.
   */
  onConfirm: (input: { reason: string }) => unknown;
  /** Extra classes for the dialog box (the shop passes "store-root" for its own look). */
  contentClassName?: string;
}

/** What can take the keyboard focus (for putting it back somewhere sensible). */
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where the focus goes back when the dialog closes: the element that opened it, as usual; or, when the
 * confirmed action removed it (deleting the row it sat in, say), the first focusable element of the
 * nearest container still on the page, else the page's main area. Keyboard and screen-reader users
 * then carry on where they were instead of starting again from the top of the page.
 */
function useFocusReturn() {
  const remembered = React.useRef<{ opener: Element | null; ancestors: Element[] }>({ opener: null, ancestors: [] });
  const onOpenAutoFocus = React.useCallback(() => {
    const opener = document.activeElement;
    const ancestors: Element[] = [];
    for (let node = opener?.parentElement ?? null; node && node !== document.body; node = node.parentElement) {
      ancestors.push(node);
    }
    remembered.current = { opener, ancestors };
  }, []);
  const onCloseAutoFocus = React.useCallback((event: Event) => {
    const { opener, ancestors } = remembered.current;
    if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) return;
    event.preventDefault();
    for (const ancestor of ancestors) {
      if (!ancestor.isConnected) continue;
      const target = ancestor.querySelector<HTMLElement>(FOCUSABLE);
      if (target) {
        target.focus();
        return;
      }
    }
    const main = document.querySelector<HTMLElement>("main");
    if (main) {
      if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
      main.focus();
    }
  }, []);
  return { onOpenAutoFocus, onCloseAutoFocus };
}

/** Confirmation dialog for destructive or irreversible actions, with optional required reason. */
export function ConfirmDialog({
  trigger,
  open: openProp,
  onOpenChange,
  contentClassName,
  ...props
}: ConfirmDialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const focusReturn = useFocusReturn();
  // While the action runs, Escape / Cancel must not close the dialog.
  const busy = React.useRef(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!next && busy.current) return;
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {trigger ? <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger> : null}
      {/* The body mounts with each opening, so the reason/error state starts fresh every time. */}
      <AlertDialogContent
        className={cn("data-[size=default]:sm:max-w-md", contentClassName)}
        onOpenAutoFocus={focusReturn.onOpenAutoFocus}
        onCloseAutoFocus={focusReturn.onCloseAutoFocus}
      >
        <ConfirmDialogBody
          {...props}
          onBusyChange={(value) => {
            busy.current = value;
          }}
          onDone={() => setOpen(false)}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}

type BodyProps = Omit<ConfirmDialogProps, "trigger" | "open" | "onOpenChange"> & {
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
};

function ConfirmDialogBody({
  title,
  description,
  children,
  confirmLabel = "Confirm",
  pendingLabel = "Please wait…",
  cancelLabel = "Cancel",
  destructive = false,
  reason,
  onConfirm,
  onBusyChange,
  onDone,
}: BodyProps) {
  const reasonId = React.useId();
  const [reasonText, setReasonText] = React.useState("");
  const [reasonError, setReasonError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  const reasonRequired = reason ? reason.required !== false : false;
  const minLength = reason?.minLength ?? (reasonRequired ? 1 : 0);
  const maxLength = reason?.maxLength ?? 500;

  async function handleConfirm(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (pending) return;
    const trimmed = reasonText.trim();
    if (reason && trimmed.length < minLength) {
      setReasonError(minLength > 1 ? `Please enter at least ${minLength} characters.` : `${reason.label} is required.`);
      return;
    }
    setReasonError(null);
    setActionError(null);
    setPending(true);
    onBusyChange(true);
    try {
      await onConfirm({ reason: trimmed });
      onBusyChange(false);
      onDone();
    } catch (error) {
      onBusyChange(false);
      setActionError(getErrorMessage(error));
      setPending(false);
    }
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
      </AlertDialogHeader>
      {children}
      {reason ? (
        <Field data-invalid={reasonError ? true : undefined}>
          <FieldLabel htmlFor={reasonId}>
            {reason.label}
            {reasonRequired ? null : <span className="font-normal text-muted-foreground">(optional)</span>}
          </FieldLabel>
          <Textarea
            id={reasonId}
            value={reasonText}
            onChange={(event) => setReasonText(event.target.value)}
            placeholder={reason.placeholder}
            maxLength={maxLength}
            rows={3}
            disabled={pending}
            aria-invalid={reasonError ? true : undefined}
            aria-required={reasonRequired || undefined}
            aria-describedby={
              reasonError ? `${reasonId}-error` : reason.description ? `${reasonId}-description` : undefined
            }
          />
          {reason.description ? (
            <FieldDescription id={`${reasonId}-description`}>{reason.description}</FieldDescription>
          ) : null}
          {reasonError ? <FieldError id={`${reasonId}-error`}>{reasonError}</FieldError> : null}
        </Field>
      ) : null}
      {actionError ? (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {actionError}
        </p>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
        <Button
          type="button"
          variant={destructive ? "destructive" : "default"}
          className={
            destructive
              ? "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/30"
              : undefined
          }
          onClick={handleConfirm}
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? <Spinner aria-hidden="true" /> : null}
          {pending ? pendingLabel : confirmLabel}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
