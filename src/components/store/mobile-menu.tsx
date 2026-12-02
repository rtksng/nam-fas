"use client";

import { MessageCircle, Plus, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { whatsappHref } from "@/lib/store/format";

import type { NavData, NavLink } from "./site-nav";

const BIG = "font-heading text-[2.1rem] leading-none text-store-ink";

function Group({
  title,
  groups,
  onNavigate,
}: {
  title: string;
  groups: { title: string; links: NavLink[] }[];
  onNavigate: () => void;
}) {
  if (groups.every((group) => group.links.length === 0)) return null;
  return (
    <li className="border-b border-store-hairline">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between py-5 [&::-webkit-details-marker]:hidden">
          <span className={BIG}>{title}</span>
          <Plus className="size-5 text-store-ink transition-transform group-open:rotate-45" aria-hidden="true" />
        </summary>
        <div className="grid grid-cols-2 gap-x-6 gap-y-7 pb-7">
          {groups.map((group) =>
            group.links.length > 0 ? (
              <div key={group.title} className="flex flex-col gap-3">
                <p className="text-[0.68rem] font-medium tracking-[0.2em] text-store-brass-ink uppercase">
                  {group.title}
                </p>
                <ul className="flex flex-col">
                  {group.links.map((link) => (
                    <li key={link.href}>
                      <Link
                        href={link.href}
                        onClick={onNavigate}
                        className="flex min-h-10 items-center text-[0.95rem] text-store-ink-soft"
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
      </details>
    </li>
  );
}

/** The menu on phones and tablets: a whole page with large links that open in place, then account and help. */
export function MobileMenu({ shopName, whatsapp, data }: { shopName: string; whatsapp: string | null; data: NavData }) {
  const [open, setOpen] = React.useState(false);
  const close = () => setOpen(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        className="flex h-10 items-center gap-2 text-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon lg:hidden"
        aria-label="Open the menu"
      >
        <span className="flex w-5 flex-col gap-[5px]" aria-hidden="true">
          <span className="h-px w-full bg-current" />
          <span className="h-px w-3/4 bg-current" />
        </span>
        <span className="text-[0.8rem] font-medium tracking-[0.04em]">Menu</span>
      </SheetTrigger>
      <SheetContent
        side="top"
        showCloseButton={false}
        className="store-root h-[100svh] max-h-none gap-0 overflow-y-auto border-0 bg-store-paper p-0"
      >
        <div className="sticky top-0 z-10 flex h-16 items-center justify-between border-b border-store-hairline bg-store-paper px-5 sm:px-8">
          <SheetTitle className="font-heading text-2xl font-normal text-store-ink">{shopName}</SheetTitle>
          <SheetDescription className="sr-only">
            The shop&apos;s collections, occasions, your account and help
          </SheetDescription>
          <SheetClose className="flex h-10 items-center gap-2 text-[0.8rem] font-medium text-store-ink">
            Close
            <X className="size-4" aria-hidden="true" />
          </SheetClose>
        </div>
        <nav aria-label="Menu" className="px-5 pb-12 sm:px-8">
          <ul className="flex flex-col">
            <li className="border-b border-store-hairline">
              <Link href="/sarees?sort=newest" onClick={close} className={`${BIG} block py-5`}>
                New in
              </Link>
            </li>
            <Group
              title="Sarees"
              onNavigate={close}
              groups={[
                { title: "Collections", links: [{ href: "/sarees", label: "All sarees" }, ...data.collections] },
                { title: "Style", links: data.weaves },
                { title: "Fabric", links: data.fabrics },
                { title: "Price", links: data.prices },
              ]}
            />
            <Group
              title="Occasions"
              onNavigate={close}
              groups={[
                { title: "The wedding week", links: data.weddingWeek },
                { title: "Every celebration", links: data.celebrations },
              ]}
            />
            <li className="border-b border-store-hairline">
              <Link href="/sarees?featured=1" onClick={close} className={`${BIG} block py-5`}>
                The heirloom edit
              </Link>
            </li>
          </ul>
          <ul className="mt-10 grid grid-cols-2 gap-x-6 text-[0.95rem] text-store-ink-soft">
            {[
              { href: "/account", label: "My account" },
              { href: "/account/orders", label: "Track my order" },
              { href: "/shipping", label: "Delivery" },
              { href: "/returns", label: "Returns" },
              { href: "/contact", label: "Contact us" },
              { href: "/cart", label: "Cart" },
            ].map((link) => (
              <li key={link.href}>
                <Link href={link.href} onClick={close} className="flex min-h-11 items-center">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          {whatsapp ? (
            <a
              href={whatsappHref(whatsapp, `Hello ${shopName}, I have a question about a saree.`)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex min-h-11 items-center gap-2 text-[0.95rem] font-medium text-store-maroon"
            >
              <MessageCircle className="size-4" aria-hidden="true" />
              Ask us on WhatsApp
            </a>
          ) : null}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
