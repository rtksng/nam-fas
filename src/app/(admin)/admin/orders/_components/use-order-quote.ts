"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import * as React from "react";
import { useWatch, type Control } from "react-hook-form";

import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { apiSend } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { QuoteOrderInput } from "@/modules/orders/orders.schemas";
import type { OrderQuoteDto } from "@/modules/orders/orders.types";

import { toQuoteRequest, type OrderFormInput, type OrderFormOutput, type QuoteRequest } from "./order-form-model";

const QUOTE_DEBOUNCE_MS = 350;

export interface OrderQuoteState {
  /** What the form would send right now (payload null = blocked, with the reason). */
  request: QuoteRequest;
  /** Latest server quote (may belong to slightly older input while `isCurrent` is false). */
  quote: OrderQuoteDto | undefined;
  /** The quote matches the form exactly as it is now. */
  isCurrent: boolean;
  /** The admin is typing or a request is in flight. */
  isUpdating: boolean;
  error: unknown;
  retry: () => void;
}

/**
 * Live, server-calculated totals for the order form: POST /orders/quote with the items, discount,
 * shipping charge and (for COD) the COD fee, debounced while the admin types. Previous totals stay
 * visible while new ones load. Each quote also says what the shop rules give the order.
 */
export function useOrderQuote(control: Control<OrderFormInput, unknown, OrderFormOutput>): OrderQuoteState {
  const [items, orderDiscount, shippingCharge, paymentMode, codFee] = useWatch({
    control,
    name: ["items", "orderDiscount", "shippingCharge", "paymentMode", "codFee"],
  });
  const request = toQuoteRequest({ items, orderDiscount, shippingCharge, paymentMode, codFee });
  const requestKey = request.payload ? JSON.stringify(request.payload) : null;
  const debouncedKey = useDebouncedValue(requestKey, QUOTE_DEBOUNCE_MS);
  const payload = React.useMemo(
    () => (debouncedKey ? (JSON.parse(debouncedKey) as QuoteOrderInput) : null),
    [debouncedKey],
  );

  const query = useQuery({
    queryKey: queryKeys.orders.quote(debouncedKey),
    queryFn: ({ signal }) => apiSend<OrderQuoteDto>("POST", "/orders/quote", payload, { signal }),
    enabled: payload !== null,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: false,
  });

  const settled = requestKey !== null && requestKey === debouncedKey;
  return {
    request,
    quote: query.data,
    isCurrent: settled && query.isSuccess && !query.isPlaceholderData,
    isUpdating: (requestKey !== null && !settled) || query.isFetching,
    error: settled && query.isError ? query.error : null,
    retry: () => void query.refetch(),
  };
}
