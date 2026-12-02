"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { storeSend } from "@/lib/http/store-client";
import type { CartLine } from "@/lib/store/cart-lines";
import type { CartQuoteDto } from "@/modules/catalog/catalog.types";

/** Live prices, stock and totals for the cart's lines (the server reads stock fresh each time). */
export function useCartQuote(lines: CartLine[], paymentMode: "PREPAID" | "COD" = "PREPAID") {
  return useQuery({
    queryKey: ["store", "cart-quote", paymentMode, lines],
    queryFn: ({ signal }) =>
      storeSend<CartQuoteDto>("POST", "/api/public/cart/quote", { items: lines, paymentMode }, { signal }),
    enabled: lines.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: 1,
  });
}
