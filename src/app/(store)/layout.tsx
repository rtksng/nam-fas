import type { Metadata } from "next";
import { Hanken_Grotesk, Newsreader } from "next/font/google";
import { connection } from "next/server";
import type * as React from "react";

import { AppProviders } from "@/components/providers/app-providers";
import { StoreFooter } from "@/components/store/store-footer";
import { StoreHeader } from "@/components/store/store-header";
import { Toaster } from "@/components/ui/sonner";
import { storeBaseUrl } from "@/lib/store/base-url";
import { cn } from "@/lib/utils";
import { getPublicFilters, getPublicShop, listPublicCategories } from "@/modules/catalog/catalog.service";

/**
 * Display type: Newsreader (SIL Open Font License), a serif made for screens, with its optical sizes;
 * downloaded at build time and served by the shop. Upright only: the shop sets nothing in italics.
 */
const serif = Newsreader({
  subsets: ["latin"],
  style: ["normal"],
  axes: ["opsz"],
  variable: "--font-store-serif",
  display: "swap",
});

/** Text, menus and buttons: Hanken Grotesk (SIL Open Font License), served by the shop too. */
const sans = Hanken_Grotesk({
  subsets: ["latin"],
  variable: "--font-store-sans",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const shop = await getPublicShop();
  return {
    metadataBase: storeBaseUrl(),
    title: { default: `${shop.name}: sarees online`, template: `%s · ${shop.name}` },
    description: `Handpicked sarees from ${shop.name}: silk, cotton and more, delivered across India. Pay online or cash on delivery.`,
    openGraph: { type: "website", siteName: shop.name, locale: "en_IN" },
    robots: { index: true, follow: true },
    formatDetection: { telephone: false, email: false, address: false },
  };
}

/**
 * The shop's pages (the shop app; also served by one app for both). Rendered per request: every page
 * carries its own CSP nonce. Catalog data comes from the shop app's catalog cache.
 */
export default async function StoreLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const [shop, categories, filters] = await Promise.all([
    getPublicShop(),
    listPublicCategories(),
    getPublicFilters({}),
  ]);
  return (
    <div className={cn(serif.variable, sans.variable, "store-root flex min-h-svh flex-col bg-background")}>
      {/* The two fonts for the whole page: menus, panels and dialogs open outside this wrapper. */}
      <style>{`:root{--font-store-serif:${serif.style.fontFamily};--font-store-sans:${sans.style.fontFamily}}`}</style>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to the content
      </a>
      <AppProviders>
        <StoreHeader shop={shop} categories={categories} filters={filters} />
        <main id="main" className="flex-1">
          {children}
        </main>
        <StoreFooter shop={shop} categories={categories} filters={filters} />
        <Toaster richColors closeButton position="top-center" theme="light" />
      </AppProviders>
    </div>
  );
}
