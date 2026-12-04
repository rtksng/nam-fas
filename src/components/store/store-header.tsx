import { UserRound } from "lucide-react";
import Link from "next/link";

import { formatPrice } from "@/lib/store/format";
import { PRICE_BANDS, priceBandsFor } from "@/lib/store/listing";
import { groupOccasions, shortCollectionName } from "@/lib/store/weaves";
import type { PublicCategoryDto, PublicFiltersDto, PublicShopDto } from "@/modules/catalog/catalog.types";

import { HeaderCartLink } from "./header-cart-link";
import { MobileMenu } from "./mobile-menu";
import { SearchPanel } from "./search-panel";
import { type NavData, SiteNav } from "./site-nav";

/** What a visitor should know at once, from the shop rules. */
export function shopPromises(shop: PublicShopDto): string[] {
  const promises: string[] = [];
  if (shop.delivery.charge === 0) promises.push("Free delivery across India");
  else if (shop.delivery.freeFrom !== null)
    promises.push(`Free delivery on orders over ${formatPrice(shop.delivery.freeFrom)}`);
  if (shop.cod.enabled) promises.push("Cash on delivery available");
  if (shop.returns.windowDays > 0) {
    promises.push(
      `Returns within ${shop.returns.windowDays} ${shop.returns.windowDays === 1 ? "day" : "days"} of delivery`,
    );
  }
  return promises;
}

const filterHref = (name: string, value: string) => `/sarees?${name}=${encodeURIComponent(value)}`;

/** The menus' links, from the shop's categories and the values its sarees have. */
export function navData(categories: PublicCategoryDto[], filters: PublicFiltersDto): NavData {
  const shown = categories.filter((category) => category.productCount > 0);
  const bands = priceBandsFor(filters.price);
  const occasions = groupOccasions(filters.occasions);
  const toLink = (name: string) => (entry: { value: string; count: number }) => ({
    href: filterHref(name, entry.value),
    label: entry.value,
    count: entry.count,
  });
  const featureCategory = shown.find((category) => category.imageUrl);
  return {
    collections: shown.map((category) => ({
      href: `/category/${category.slug}`,
      label: shortCollectionName(category.name),
      count: category.productCount,
    })),
    weaves: filters.sareeTypes.slice(0, 10).map(toLink("type")),
    fabrics: filters.fabrics.slice(0, 7).map(toLink("fabric")),
    colours: filters.colors.slice(0, 14).map(toLink("color")),
    prices: (bands.length > 0 ? bands : PRICE_BANDS).map((band) => {
      const params = new URLSearchParams();
      if (band.min !== undefined) params.set("min", String(band.min));
      if (band.max !== undefined) params.set("max", String(band.max));
      return { href: `/sarees?${params.toString()}`, label: band.label };
    }),
    weddingWeek: occasions.weddingWeek.map(toLink("occasion")),
    celebrations: occasions.celebrations.map(toLink("occasion")),
    feature: featureCategory?.imageUrl
      ? { href: "/sarees", label: "Every saree in the shop", imageUrl: featureCategory.imageUrl }
      : null,
  };
}

export function StoreHeader({
  shop,
  categories,
  filters,
}: {
  shop: PublicShopDto;
  categories: PublicCategoryDto[];
  filters: PublicFiltersDto;
}) {
  const promises = shopPromises(shop);
  const data = navData(categories, filters);
  return (
    <>
      {promises.length > 0 ? (
        <div className="border-b border-store-hairline bg-store-paper-deep">
          <p className="mx-auto max-w-[90rem] px-5 py-2 text-center text-[0.72rem] tracking-[0.06em] text-store-ink-soft sm:px-8">
            <span className="sm:hidden">{promises[0]}</span>
            <span className="hidden sm:inline">{promises.join("  ·  ")}</span>
          </p>
        </div>
      ) : null}
      <header className="sticky top-0 z-40 border-b border-store-hairline bg-store-paper/95 backdrop-blur-sm supports-[backdrop-filter]:bg-store-paper/85">
        <div className="mx-auto flex h-16 max-w-[90rem] items-center justify-between gap-6 px-5 sm:px-8 lg:h-[4.5rem] lg:px-14">
          <Link
            href="/"
            className="flex min-w-0 shrink items-center gap-3 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-store-maroon"
          >
            {shop.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- the shop's own logo, any size
              <img src={shop.logoUrl} alt="" className="h-8 w-auto max-w-24 object-contain lg:h-10" />
            ) : null}
            <span className="font-heading text-[1.3rem] leading-[1.05] tracking-[0.01em] text-balance text-store-maroon min-[400px]:text-[1.55rem] lg:text-[1.8rem]">
              {shop.name}
            </span>
          </Link>
          <SiteNav data={data} />
          <div className="flex shrink-0 items-center gap-4 sm:gap-6">
            <SearchPanel
              weaves={data.collections.slice(0, 8)}
              occasions={[...data.weddingWeek, ...data.celebrations].slice(0, 8)}
            />
            <Link
              href="/account"
              className="hidden size-10 items-center justify-center text-store-ink-soft transition-colors hover:text-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon sm:flex"
              aria-label="My account"
            >
              <UserRound className="size-[1.15rem]" strokeWidth={1.5} aria-hidden="true" />
            </Link>
            <HeaderCartLink />
            <MobileMenu shopName={shop.name} whatsapp={shop.whatsapp} data={data} />
          </div>
        </div>
      </header>
    </>
  );
}
