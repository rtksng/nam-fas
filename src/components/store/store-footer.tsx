import { Mail, MessageCircle, Phone } from "lucide-react";
import Link from "next/link";
import type * as React from "react";

import { formatShopPhone, whatsappHref } from "@/lib/store/format";
import { shortCollectionName } from "@/lib/store/weaves";
import type { PublicCategoryDto, PublicFiltersDto, PublicShopDto } from "@/modules/catalog/catalog.types";

import { shopPromiseLines } from "./shop-promises";

function FooterColumn({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-5">
      <h2 className="font-sans text-[0.68rem] font-medium tracking-[0.2em] text-store-brass uppercase">{title}</h2>
      {children}
    </div>
  );
}

function FooterLinks({ links }: { links: { href: string; label: string }[] }) {
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {links.map((link) => (
        <li key={link.href}>
          <Link
            href={link.href}
            className="inline-flex min-h-7 items-center text-store-paper/70 underline-offset-4 transition-colors hover:text-store-paper hover:underline"
          >
            {link.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function StoreFooter({
  shop,
  categories,
}: {
  shop: PublicShopDto;
  categories: PublicCategoryDto[];
  filters?: PublicFiltersDto;
}) {
  const shown = categories.filter((category) => category.productCount > 0).slice(0, 6);
  const year = new Date().getFullYear();
  const contact = "inline-flex min-h-7 items-center gap-2.5 text-store-paper/80 hover:text-store-paper";
  return (
    <footer className="store-on-dark mt-28 bg-store-ink text-store-paper">
      <div className="mx-auto grid max-w-[90rem] gap-14 px-5 pt-16 pb-12 sm:px-8 lg:grid-cols-12 lg:px-14 lg:pt-20">
        <div className="flex flex-col gap-6 lg:col-span-4">
          <p className="font-heading text-4xl leading-none">{shop.name}</p>
          <p className="max-w-sm text-sm leading-relaxed text-store-paper/65">
            Sarees from India&apos;s weaving towns, chosen one by one: silks for the days you will remember, cottons and
            linens for every other day.
          </p>
          <ul className="flex flex-col gap-3 text-sm">
            {shop.whatsapp ? (
              <li>
                <a href={whatsappHref(shop.whatsapp)} className={contact} rel="noopener noreferrer" target="_blank">
                  <MessageCircle className="size-4 text-store-brass" aria-hidden="true" />
                  WhatsApp {formatShopPhone(shop.whatsapp)}
                </a>
              </li>
            ) : null}
            {shop.phone ? (
              <li>
                <a href={`tel:${shop.phone}`} className={contact}>
                  <Phone className="size-4 text-store-brass" aria-hidden="true" />
                  {formatShopPhone(shop.phone)}
                </a>
              </li>
            ) : null}
            {shop.email ? (
              <li>
                <a href={`mailto:${shop.email}`} className={`${contact} break-all`}>
                  <Mail className="size-4 shrink-0 text-store-brass" aria-hidden="true" />
                  {shop.email}
                </a>
              </li>
            ) : null}
          </ul>
        </div>
        <div className="grid gap-10 sm:grid-cols-2 lg:col-span-8 lg:grid-cols-4">
          <FooterColumn title="Shop">
            <FooterLinks
              links={[
                { href: "/sarees?sort=newest", label: "New in" },
                { href: "/sarees?featured=1", label: "The heirloom edit" },
                ...shown.map((category) => ({
                  href: `/category/${category.slug}`,
                  label: shortCollectionName(category.name),
                })),
                { href: "/sarees", label: "All sarees" },
              ]}
            />
          </FooterColumn>
          <FooterColumn title="Help">
            <FooterLinks
              links={[
                { href: "/account/orders", label: "Track my order" },
                { href: "/account", label: "My account" },
                { href: "/shipping", label: "Delivery and cash on delivery" },
                { href: "/returns", label: "Cancellations and returns" },
                { href: "/contact", label: "Contact us" },
              ]}
            />
          </FooterColumn>
          <FooterColumn title="Our promise">
            <ul className="flex flex-col gap-4 text-sm">
              {shopPromiseLines(shop).map((promise) => (
                <li key={promise.title} className="flex flex-col gap-1">
                  <span className="text-store-paper">{promise.title}</span>
                  <span className="text-[0.8rem] leading-relaxed text-store-paper/55">{promise.text}</span>
                </li>
              ))}
            </ul>
          </FooterColumn>
          <FooterColumn title="About">
            <FooterLinks
              links={[
                { href: "/privacy", label: "Privacy policy" },
                { href: "/terms", label: "Terms of sale" },
              ]}
            />
          </FooterColumn>
        </div>
      </div>
      <div className="border-t border-store-paper/15">
        <div className="mx-auto flex max-w-[90rem] flex-col gap-2 px-5 py-6 text-xs text-store-paper/55 sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-14">
          <p>
            © {year} {shop.name}
            {shop.gstin ? ` · GSTIN ${shop.gstin}` : ""}
          </p>
          <p>Payments secured by Razorpay: UPI, cards, net banking and wallets.</p>
        </div>
      </div>
    </footer>
  );
}
