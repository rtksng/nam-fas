import type * as React from "react";

import { formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";

export interface MoneyProps extends Omit<React.ComponentProps<"span">, "children"> {
  /** Amount in integer paise; null/undefined renders "—". */
  value: number | null | undefined;
  /** Secondary styling (muted colour). */
  muted?: boolean;
  /** Show as a deduction: "-₹50.00" in the destructive colour (e.g. discounts, refunds). */
  negative?: boolean;
  /** Colour negative values red (default true). */
  highlightNegative?: boolean;
}

/** Formats paise as Indian rupees ("₹1,499.50") with tabular figures. */
export function Money({ value, muted, negative, highlightNegative = true, className, ...props }: MoneyProps) {
  const isNumber = typeof value === "number" && Number.isFinite(value);
  const isNegative = isNumber && (value < 0 || (negative === true && value > 0));
  const text = !isNumber ? formatINR(null) : negative && value > 0 ? formatINR(-value) : formatINR(value);
  return (
    <span
      className={cn(
        "whitespace-nowrap tabular-nums",
        muted && "text-muted-foreground",
        isNegative && highlightNegative && "text-destructive",
        className,
      )}
      {...props}
    >
      {text}
    </span>
  );
}
