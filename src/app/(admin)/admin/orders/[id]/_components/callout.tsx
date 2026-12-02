import { CircleAlert, CircleCheck, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/utils";

const TONES = {
  info: { className: "border-sky-200 bg-sky-50 text-sky-950", icon: Info, iconClass: "text-sky-700" },
  warning: {
    className: "border-amber-200 bg-amber-50 text-amber-950",
    icon: TriangleAlert,
    iconClass: "text-amber-700",
  },
  danger: { className: "border-red-200 bg-red-50 text-red-950", icon: CircleAlert, iconClass: "text-red-700" },
  success: {
    className: "border-emerald-200 bg-emerald-50 text-emerald-950",
    icon: CircleCheck,
    iconClass: "text-emerald-700",
  },
  neutral: { className: "border-border bg-muted/40 text-foreground", icon: Info, iconClass: "text-muted-foreground" },
} as const;

export type CalloutTone = keyof typeof TONES;

export interface CalloutProps {
  tone?: CalloutTone;
  title?: React.ReactNode;
  children?: React.ReactNode;
  icon?: LucideIcon;
  /** Buttons/links shown after the text. */
  action?: React.ReactNode;
  /** "alert" for problems that need attention now; "status" for live updates; none for static hints. */
  role?: "alert" | "status";
  className?: string;
}

/** Highlighted message box (hint, warning or problem) with an optional action. */
export function Callout({ tone = "info", title, children, icon, action, role, className }: CalloutProps) {
  const config = TONES[tone];
  const Icon = icon ?? config.icon;
  return (
    <div
      role={role}
      className={cn(
        "flex flex-col gap-3 rounded-lg border px-3.5 py-3 text-sm sm:flex-row sm:items-start",
        config.className,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 gap-2.5">
        <Icon className={cn("mt-0.5 size-4 shrink-0", config.iconClass)} aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-1">
          {title ? <p className="font-medium">{title}</p> : null}
          {children ? <div className="text-pretty [&_a]:underline [&_a]:underline-offset-4">{children}</div> : null}
        </div>
      </div>
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2 pl-6.5 sm:pl-0">{action}</div> : null}
    </div>
  );
}

/** Bullet list for consequences inside dialogs and callouts. */
export function ConsequenceList({ items, className }: { items: readonly React.ReactNode[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <ul
      className={cn(
        "flex list-disc flex-col gap-1.5 pl-5 text-sm text-foreground marker:text-muted-foreground",
        className,
      )}
    >
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}
