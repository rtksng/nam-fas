"use client";

import { CircleAlert } from "lucide-react";
import * as React from "react";
import { useFormState, type Control, type FieldValues } from "react-hook-form";

import { cn } from "@/lib/utils";

import { getFieldRegistry } from "./field-registry";
import { fieldIdFor, flattenFieldErrors } from "./form-errors";

export interface FormErrorSummaryProps<
  TFieldValues extends FieldValues = FieldValues,
  TTransformedValues = TFieldValues,
> {
  control: Control<TFieldValues, unknown, TTransformedValues>;
  /** Heading (default "Please correct the following:"). */
  title?: string;
  /**
   * Names for field paths, overriding the field labels ({ "shippingAddress.pincode": "Shipping PIN code" })
   * — useful when a form has two fields with the same label (shipping and billing "City").
   */
  fieldLabels?: Record<string, string>;
  className?: string;
}

function withLabel(label: string | undefined, message: string): string {
  if (!label || message.toLowerCase().startsWith(label.toLowerCase())) return message;
  return `${label}: ${message}`;
}

/**
 * After a failed submit, lists every field error — labelled and linked to its field, using the same
 * wording the field shows — plus form-level errors (`errors.root`, e.g. set by `applyApiFieldErrors`).
 * Renders nothing before the first submit or when there are no errors.
 */
export function FormErrorSummary<TFieldValues extends FieldValues = FieldValues, TTransformedValues = TFieldValues>({
  control,
  title = "Please correct the following:",
  fieldLabels,
  className,
}: FormErrorSummaryProps<TFieldValues, TTransformedValues>) {
  const { errors, submitCount } = useFormState({ control });
  const registry = getFieldRegistry(control);
  // Re-render when fields publish their labels / displayed messages.
  React.useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);

  const fieldErrors = flattenFieldErrors(errors).map((item) => {
    const entry = registry.get(item.path);
    return {
      path: item.path,
      text: withLabel(fieldLabels?.[item.path] ?? entry?.label, entry?.message ?? item.message),
    };
  });
  const root = errors.root as { message?: string; server?: { message?: string } } | undefined;
  const formMessage = root?.server?.message ?? root?.message;
  if (submitCount === 0 || (fieldErrors.length === 0 && !formMessage)) return null;

  function focusField(event: React.MouseEvent<HTMLAnchorElement>, path: string) {
    const target = document.getElementById(fieldIdFor(path));
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }

  return (
    <div
      role="alert"
      className={cn("flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm", className)}
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="font-medium text-destructive">{fieldErrors.length > 0 ? title : formMessage}</p>
        {fieldErrors.length > 0 && formMessage ? <p className="text-foreground">{formMessage}</p> : null}
        {fieldErrors.length > 0 ? (
          <ul className="flex list-disc flex-col gap-1 pl-4 text-foreground">
            {fieldErrors.map((item) => (
              <li key={item.path}>
                <a
                  href={`#${fieldIdFor(item.path)}`}
                  onClick={(event) => focusField(event, item.path)}
                  className="underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  {item.text}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
