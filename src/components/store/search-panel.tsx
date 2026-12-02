"use client";

import { ArrowRight, Search, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

import { eyebrow } from "./ui";

/** Search: a panel from the top with one large search line and places to start. */
export function SearchPanel({
  weaves,
  occasions,
}: {
  weaves: { href: string; label: string }[];
  occasions: { href: string; label: string }[];
}) {
  const [open, setOpen] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        className="flex h-10 items-center gap-2 text-store-ink-soft transition-colors hover:text-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon"
        aria-label="Search sarees"
      >
        <Search className="size-[1.15rem]" strokeWidth={1.5} aria-hidden="true" />
        <span className="hidden text-[0.85rem] font-medium tracking-[0.02em] xl:inline">Search</span>
      </SheetTrigger>
      <SheetContent
        side="top"
        showCloseButton={false}
        className="store-root gap-0 border-b border-store-hairline bg-store-surface p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <SheetTitle className="sr-only">Search sarees</SheetTitle>
        <SheetDescription className="sr-only">Search by name, weave, fabric or colour</SheetDescription>
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-5 pt-8 pb-12 sm:px-8 lg:pt-12">
          <div className="flex items-start justify-between gap-6">
            <p className={eyebrow}>Search the collection</p>
            <SheetClose className="-mt-2 flex h-10 items-center gap-2 text-[0.8rem] font-medium text-store-ink">
              Close
              <X className="size-4" aria-hidden="true" />
            </SheetClose>
          </div>
          <form action="/sarees" method="get" role="search" onSubmit={() => setOpen(false)}>
            <label htmlFor="store-search" className="sr-only">
              Search sarees
            </label>
            <div className="flex items-end gap-4 border-b border-store-ink pb-3 outline-offset-8 outline-store-maroon has-[input:focus-visible]:outline-2">
              <input
                ref={inputRef}
                id="store-search"
                name="q"
                type="search"
                maxLength={60}
                autoComplete="off"
                placeholder="Kanjivaram, organza, mustard…"
                className="store-focus-parent min-w-0 flex-1 bg-transparent font-heading text-3xl text-store-ink outline-none placeholder:text-muted-foreground sm:text-5xl"
              />
              <button
                type="submit"
                className="mb-1 flex size-11 shrink-0 items-center justify-center bg-store-maroon text-store-paper hover:bg-store-maroon-deep"
                aria-label="Search"
              >
                <ArrowRight className="size-5" aria-hidden="true" />
              </button>
            </div>
          </form>
          <div className="grid gap-8 sm:grid-cols-2">
            {[
              { title: "Collections", links: weaves },
              { title: "Occasions", links: occasions },
            ].map((group) =>
              group.links.length > 0 ? (
                <div key={group.title} className="flex flex-col gap-3">
                  <p className={eyebrow}>{group.title}</p>
                  <ul className="flex flex-wrap gap-x-5 gap-y-1">
                    {group.links.map((link) => (
                      <li key={link.href}>
                        <Link
                          href={link.href}
                          onClick={() => setOpen(false)}
                          className="inline-flex min-h-8 items-center text-[0.95rem] text-store-ink-soft underline-offset-4 hover:text-store-ink hover:underline"
                        >
                          {link.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null,
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
