"use client";

import * as React from "react";

import { ProductCard } from "@/components/store/product-card";
import { Rail, RailItem } from "@/components/store/product-rail";
import { SectionHeading } from "@/components/store/section-heading";
import { productSection } from "@/components/store/ui";
import { cn } from "@/lib/utils";
import type { PublicProductCardDto } from "@/modules/catalog/catalog.types";

/**
 * "Recently viewed": the last sarees this browser opened, kept in this browser only (localStorage), as
 * the cards showed them then. Their stock is not shown: it may have changed since.
 */

const KEY = "store.recently-viewed.v1";
const MAX_ITEMS = 12;
const CHANGED = "store:recently-viewed";

function read(): PublicProductCardDto[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value)
      ? (value as PublicProductCardDto[]).filter((item) => typeof item?.slug === "string")
      : [];
  } catch {
    return [];
  }
}

let cache: { raw: string | null; items: PublicProductCardDto[] } = { raw: null, items: [] };

/** The stored list, the same array while the stored text is unchanged (what useSyncExternalStore needs). */
function snapshot(): PublicProductCardDto[] {
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) cache = { raw, items: read() };
  return cache.items;
}

const EMPTY: PublicProductCardDto[] = [];

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function toCard(product: PublicProductCardDto): PublicProductCardDto {
  return {
    name: product.name,
    slug: product.slug,
    category: product.category,
    price: product.price,
    priceMax: product.priceMax,
    mrp: product.mrp,
    discountPercent: product.discountPercent,
    image: product.image,
    hoverImage: product.hoverImage,
    stockStatus: "IN_STOCK",
    isFeatured: product.isFeatured,
    isNew: false,
    colors: product.colors,
  };
}

/** Adds the product being looked at to the front of the list (renders nothing). */
export function RememberViewed({ product }: { product: PublicProductCardDto }) {
  React.useEffect(() => {
    try {
      const items = [toCard(product), ...read().filter((item) => item.slug !== product.slug)].slice(0, MAX_ITEMS);
      window.localStorage.setItem(KEY, JSON.stringify(items));
      window.dispatchEvent(new Event(CHANGED));
    } catch {
      // Storage full or blocked: the list is a nicety.
    }
  }, [product]);
  return null;
}

/** The sarees opened before this one, newest first (nothing when there are none). */
export function RecentlyViewed({ currentSlug }: { currentSlug: string }) {
  const items = React.useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  const others = items.filter((item) => item.slug !== currentSlug);
  if (others.length === 0) return null;
  return (
    <section className={cn("flex flex-col gap-10", productSection)}>
      <SectionHeading eyebrow="Your browsing" title="Recently viewed" />
      <Rail label="Recently viewed sarees">
        {others.map((product) => (
          <RailItem key={product.slug}>
            <ProductCard product={product} />
          </RailItem>
        ))}
      </Rail>
    </section>
  );
}
