import Link from "next/link";
import * as React from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { cn } from "@/lib/utils";

export interface BreadcrumbEntry {
  label: string;
  /** Omit for the current page (the last crumb is always rendered as the current page). */
  href?: string;
}

export interface BreadcrumbsProps {
  items: readonly BreadcrumbEntry[];
  /** On small screens only the current page is shown (default true). */
  collapseOnMobile?: boolean;
  className?: string;
}

/** Breadcrumb trail; the last item is marked as the current page. */
export function Breadcrumbs({ items, collapseOnMobile = true, className }: BreadcrumbsProps) {
  if (items.length === 0) return null;
  return (
    <Breadcrumb className={cn("min-w-0", className)}>
      <BreadcrumbList className="flex-wrap">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          const hideOnMobile = collapseOnMobile && !isLast;
          return (
            <React.Fragment key={`${index}-${item.label}`}>
              <BreadcrumbItem className={cn("min-w-0", hideOnMobile && "hidden md:inline-flex")}>
                {isLast ? (
                  <BreadcrumbPage className="font-medium break-words">{item.label}</BreadcrumbPage>
                ) : item.href ? (
                  <BreadcrumbLink asChild>
                    <Link href={item.href} className="break-words">
                      {item.label}
                    </Link>
                  </BreadcrumbLink>
                ) : (
                  <span className="break-words">{item.label}</span>
                )}
              </BreadcrumbItem>
              {!isLast && <BreadcrumbSeparator className={cn(hideOnMobile && "hidden md:block")} />}
            </React.Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
