import { Inbox, type LucideIcon } from "lucide-react";
import type * as React from "react";

import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

export interface EmptyStateProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Lucide icon (default: Inbox). */
  icon?: LucideIcon;
  /** Call to action, e.g. an "Add product" button. */
  action?: React.ReactNode;
  /** Dashed border box (default true); set false inside cards/tables. */
  bordered?: boolean;
  /** "h1" when the state is the whole page (a page needs one main heading); default a plain title. */
  titleAs?: "h1" | "h2";
  className?: string;
}

/** Friendly "nothing here yet" message with an optional next step. */
export function EmptyState({
  title,
  description,
  icon: Icon = Inbox,
  action,
  bordered = true,
  titleAs,
  className,
}: EmptyStateProps) {
  return (
    <Empty className={cn("gap-3 py-10", bordered && "border border-dashed bg-card", className)}>
      <EmptyHeader>
        <EmptyMedia
          variant="icon"
          className="size-10 rounded-full bg-muted text-muted-foreground [&_svg:not([class*='size-'])]:size-5"
        >
          <Icon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-base font-semibold" asHeading={titleAs}>
          {title}
        </EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent className="flex-row flex-wrap justify-center">{action}</EmptyContent> : null}
    </Empty>
  );
}
