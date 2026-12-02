import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/utils";

const TONES = {
  info: { icon: Info, className: "border-sky-200 bg-sky-50 text-sky-900", iconClassName: "text-sky-700" },
  warning: {
    icon: TriangleAlert,
    className: "border-amber-200 bg-amber-50 text-amber-900",
    iconClassName: "text-amber-700",
  },
  error: {
    icon: CircleAlert,
    className: "border-destructive/30 bg-destructive/5 text-destructive",
    iconClassName: "text-destructive",
  },
} as const;

export interface NoticeProps {
  tone?: keyof typeof TONES;
  title?: React.ReactNode;
  children?: React.ReactNode;
  /** Announce the message to screen readers when it appears (errors and live warnings). */
  live?: boolean;
  className?: string;
}

/** Inline message box (information, warning or error) with an icon. */
export function Notice({ tone = "info", title, children, live = false, className }: NoticeProps) {
  const { icon: Icon, className: toneClassName, iconClassName } = TONES[tone];
  return (
    <div
      role={live ? (tone === "error" ? "alert" : "status") : undefined}
      className={cn("flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm", toneClassName, className)}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", iconClassName)} aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-0.5">
        {title ? <p className="font-medium">{title}</p> : null}
        {children ? <div className={cn(title && "text-foreground/80")}>{children}</div> : null}
      </div>
    </div>
  );
}
