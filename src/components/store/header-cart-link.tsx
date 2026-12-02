"use client";

import { ShoppingBag } from "lucide-react";
import Link from "next/link";

import { useCart } from "./cart/use-cart";

/** The cart link with how many items it holds (read from this browser after the page loads). */
export function HeaderCartLink() {
  const { count } = useCart();
  return (
    <Link
      href="/cart"
      className="relative flex h-10 items-center gap-1.5 text-store-ink-soft transition-colors hover:text-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon"
      aria-label={count > 0 ? `Cart, ${count} ${count === 1 ? "item" : "items"}` : "Cart"}
    >
      <ShoppingBag className="size-[1.15rem]" strokeWidth={1.5} aria-hidden="true" />
      <span className="hidden text-[0.85rem] font-medium tracking-[0.02em] xl:inline" aria-hidden="true">
        Cart
      </span>
      {count > 0 ? (
        <span className="text-[0.8rem] font-medium text-store-ink tabular-nums" aria-hidden="true">
          ({count > 99 ? "99+" : count})
        </span>
      ) : null}
    </Link>
  );
}
