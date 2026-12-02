import type * as React from "react";

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

export interface SectionCardProps extends Omit<React.ComponentProps<"section">, "title"> {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Buttons shown at the top right of the card. */
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  /** Remove the content padding (for edge-to-edge tables). */
  flush?: boolean;
  contentClassName?: string;
}

/**
 * Titled panel for detail pages and forms (e.g. "Payments", "Shipping address"). Rendered as a
 * <section> labelled by its title.
 */
export function SectionCard({
  title,
  description,
  actions,
  footer,
  flush = false,
  className,
  contentClassName,
  children,
  id,
  ...props
}: SectionCardProps) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("scroll-mt-20", className)} {...props}>
      <Card className="gap-4">
        <CardHeader className={cn(description ? "gap-1" : undefined)}>
          <CardTitle id={headingId} className="text-base font-semibold">
            <h2>{title}</h2>
          </CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
          {actions ? <CardAction className="flex flex-wrap items-center gap-2">{actions}</CardAction> : null}
        </CardHeader>
        <CardContent className={cn(flush && "px-0", contentClassName)}>{children}</CardContent>
        {footer ? <CardFooter className="justify-end gap-2">{footer}</CardFooter> : null}
      </Card>
    </section>
  );
}
