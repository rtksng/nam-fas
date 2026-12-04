import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type * as React from "react";

import { cn } from "@/lib/utils";

import { eyebrow as eyebrowClass, pageEnd, pageTop, textLink } from "./ui";

/**
 * A section's title in the shop's editorial style: a small brass label, the title in the display serif,
 * left-aligned; a short line and a "view all" link sit at the right on wide screens.
 */
export function SectionHeading({
  title,
  eyebrow,
  description,
  href,
  linkLabel = "View all",
  className,
  tone = "light",
  as: Heading = "h2",
}: {
  title: React.ReactNode;
  eyebrow?: string;
  description?: React.ReactNode;
  href?: string;
  linkLabel?: string;
  className?: string;
  /** On a dark section: light text. */
  tone?: "light" | "dark";
  as?: "h1" | "h2";
}) {
  const dark = tone === "dark";
  return (
    <div className={cn("grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] md:items-end md:gap-12", className)}>
      <div className="flex flex-col gap-3">
        {eyebrow ? <p className={cn(eyebrowClass, dark && "text-store-brass")}>{eyebrow}</p> : null}
        <Heading
          className={cn(
            "text-[2.15rem] leading-[1.05] sm:text-5xl",
            dark ? "text-store-paper" : "text-store-ink",
            Heading === "h1" && "sm:text-6xl",
          )}
        >
          {title}
        </Heading>
      </div>
      {description || href ? (
        <div className="flex flex-col items-start gap-4 md:pb-1.5">
          {description ? (
            <p className={cn("text-[0.95rem] leading-relaxed", dark ? "text-store-paper/75" : "text-muted-foreground")}>
              {description}
            </p>
          ) : null}
          {href ? (
            <Link
              href={href}
              className={cn(
                textLink,
                dark && "text-store-paper decoration-store-paper/40 hover:decoration-store-paper",
              )}
            >
              {linkLabel}
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The shop's page width: `wide` for the catalogue (home, lists, product pages), else a reading width.
 * `page`: this is the page's whole content, opening with its title: the shop's space below the header
 * and above the footer (ui.ts), the same on every such page.
 */
export function PageContainer({
  className,
  wide = false,
  page = false,
  children,
}: {
  className?: string;
  wide?: boolean;
  page?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto w-full px-5 sm:px-8",
        wide ? "max-w-[90rem] lg:px-14" : "max-w-6xl lg:px-10",
        page && [pageTop, pageEnd],
        className,
      )}
    >
      {children}
    </div>
  );
}
