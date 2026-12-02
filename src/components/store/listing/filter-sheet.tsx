"use client";

import { SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { buttonPrimary } from "@/components/store/ui";

/**
 * The filters in a panel from the right, on every screen. It stays open while values are ticked (each is
 * a link: the list behind it changes at once), and closes with "Show …" once the choice is made.
 */
export function FilterSheet({
  activeCount,
  total,
  clearHref,
  children,
}: {
  activeCount: number;
  /** Sarees the list holds now. */
  total: number;
  /** The list without any filter (the sort kept). */
  clearHref: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className="flex h-10 items-center gap-2.5 text-[0.85rem] font-medium tracking-[0.02em] text-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon">
        <SlidersHorizontal className="size-4" strokeWidth={1.6} aria-hidden="true" />
        Filter
        {activeCount > 0 ? (
          <span className="flex size-5 items-center justify-center rounded-full bg-store-maroon text-[0.68rem] text-store-paper tabular-nums">
            {activeCount}
          </span>
        ) : null}
      </SheetTrigger>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="store-root w-full gap-0 border-l border-store-hairline bg-store-surface p-0 sm:max-w-md"
      >
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-store-hairline px-6">
          <SheetTitle className="font-heading text-2xl font-normal text-store-ink">Filter</SheetTitle>
          <SheetDescription className="sr-only">Narrow down the sarees shown</SheetDescription>
          {/* The page behind is hidden from screen readers while the panel is open: say the new count here. */}
          <p role="status" className="sr-only">
            {total} {total === 1 ? "saree" : "sarees"}
          </p>
          <SheetClose className="flex h-10 items-center gap-2 text-[0.8rem] font-medium text-store-ink">
            Close
            <X className="size-4" aria-hidden="true" />
          </SheetClose>
        </div>
        <div className="flex-1 overflow-y-auto px-6">{children}</div>
        <div className="flex shrink-0 items-center gap-4 border-t border-store-hairline px-6 py-4">
          {activeCount > 0 ? (
            <Link
              href={clearHref}
              scroll={false}
              className="inline-flex min-h-10 items-center text-sm font-medium text-store-ink underline underline-offset-4"
            >
              Clear all
            </Link>
          ) : null}
          <SheetClose className={`${buttonPrimary} ml-auto flex-1 sm:flex-none`}>
            Show {total} {total === 1 ? "saree" : "sarees"}
          </SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  );
}
