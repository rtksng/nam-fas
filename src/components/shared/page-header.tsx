"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type * as React from "react";

import { useSetBreadcrumbs } from "@/components/layouts/breadcrumbs-provider";
import type { BreadcrumbEntry } from "@/components/shared/breadcrumbs";
import { cn } from "@/lib/utils";

export interface PageHeaderProps {
  /** Page title, rendered as the page's only <h1>. */
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Primary page actions (buttons/links), right-aligned on wide screens. */
  actions?: React.ReactNode;
  /** Replaces the URL-derived header breadcrumbs, e.g. [{ label: "Orders", href: "/admin/orders" }, { label: "ORD-2026-00012" }]. */
  breadcrumbs?: BreadcrumbEntry[];
  /** Small "back" link above the title (useful on mobile where breadcrumbs collapse). */
  back?: { href: string; label: string };
  /** Inline content next to the title, e.g. status badges. */
  meta?: React.ReactNode;
  className?: string;
}

/** Standard page heading: title, description, actions; optionally sets the header breadcrumbs. */
export function PageHeader({ title, description, actions, breadcrumbs, back, meta, className }: PageHeaderProps) {
  useSetBreadcrumbs(breadcrumbs);
  return (
    <div className={cn("flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between", className)}>
      <div className="flex min-w-0 flex-col gap-1">
        {back ? (
          <Link
            href={back.href}
            className="mb-1 inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {back.label}
          </Link>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-balance text-foreground">{title}</h1>
          {meta}
        </div>
        {description ? <div className="max-w-3xl text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
