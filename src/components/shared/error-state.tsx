"use client";

import { RefreshCw, TriangleAlert } from "lucide-react";
import type * as React from "react";

import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/http/client";
import { cn } from "@/lib/utils";

export interface ErrorStateProps {
  /** Heading (default "Something went wrong"). */
  title?: React.ReactNode;
  /** Explicit message; otherwise derived from `error` with `getErrorMessage`. */
  message?: React.ReactNode;
  error?: unknown;
  /** Shows a "Try again" button. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Retry in progress (spinner on the button). */
  retrying?: boolean;
  /** Extra actions next to the retry button (e.g. a link back). */
  actions?: React.ReactNode;
  /** Dashed border box (default true); set false inside cards/tables. */
  bordered?: boolean;
  /** The title's element: "h1" when the state is the whole page (a page needs one main heading). */
  titleAs?: "h1" | "h2" | "p";
  className?: string;
}

/** Error message with a retry action, for failed queries and error boundaries. Never shows stack traces. */
export function ErrorState({
  title = "Something went wrong",
  message,
  error,
  onRetry,
  retryLabel = "Try again",
  retrying = false,
  actions,
  bordered = true,
  titleAs: Title = "p",
  className,
}: ErrorStateProps) {
  const text = message ?? getErrorMessage(error, "We couldn't load this information. Please try again.");
  return (
    <div
      role="alert"
      className={cn(
        "flex w-full flex-col items-center justify-center gap-3 rounded-xl px-6 py-10 text-center",
        bordered && "border border-dashed border-destructive/30 bg-card",
        className,
      )}
    >
      <div className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <TriangleAlert className="size-5" aria-hidden="true" />
      </div>
      <div className="flex max-w-md flex-col gap-1">
        <Title className="text-base font-semibold text-foreground">{title}</Title>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      {onRetry || actions ? (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {onRetry ? (
            <Button variant="outline" onClick={onRetry} disabled={retrying}>
              <RefreshCw className={cn(retrying && "animate-spin")} aria-hidden="true" />
              {retryLabel}
            </Button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
