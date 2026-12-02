"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiGet, isApiError } from "@/lib/http/client";
import { orderRelatedKeys, queryKeys } from "@/lib/query-keys";
import type { InvoiceSummaryDto } from "@/modules/invoices/invoices.types";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import type { OrderPaymentsDto } from "@/modules/payments/payments.types";
import type { ShipmentDto, ShippingProviderDto } from "@/modules/shipping/shipping.types";

import { collapseQueryKeys, type Serialized } from "./order-detail-rules";

export type ShipmentView = Serialized<ShipmentDto>;
export type ShipmentEventView = ShipmentView["events"][number];

export function useOrderDetail(orderId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.orders.detail(orderId),
    queryFn: ({ signal }) => apiGet<OrderDetailDto>(`/orders/${orderId}`, undefined, { signal }),
    enabled,
  });
}

export function useOrderPayments(orderId: string) {
  return useQuery({
    queryKey: queryKeys.payments.forOrder(orderId),
    queryFn: ({ signal }) => apiGet<OrderPaymentsDto>("/payments", { orderId }, { signal }),
  });
}

export function useOrderShipments(orderId: string) {
  return useQuery({
    queryKey: queryKeys.shipping.forOrder(orderId),
    queryFn: ({ signal }) => apiGet<ShipmentView[]>("/shipping/shipments", { orderId }, { signal }),
  });
}

export function useShippingProviders(enabled = true) {
  return useQuery({
    queryKey: queryKeys.shipping.providers(),
    queryFn: ({ signal }) => apiGet<ShippingProviderDto[]>("/shipping/providers", undefined, { signal }),
    staleTime: 5 * 60_000,
    enabled,
  });
}

export function useOrderInvoices(orderId: string) {
  return useQuery({
    queryKey: queryKeys.invoices.forOrder(orderId),
    queryFn: ({ signal }) => apiGet<InvoiceSummaryDto[]>("/invoices", { orderId }, { signal }),
  });
}

export interface SessionAdmin {
  id: string;
  name: string;
  email: string;
}

/** The signed-in admin (used to name the person in the order history). */
export function useSessionAdmin() {
  return useQuery({
    queryKey: queryKeys.session(),
    queryFn: ({ signal }) => apiGet<SessionAdmin>("/auth/session", undefined, { signal }),
    staleTime: 10 * 60_000,
  });
}

/**
 * Refreshes everything an order change can affect: the order, its payments, shipments and invoices,
 * stock, the dashboard and lists (orderRelatedKeys), plus COD settlements, customer totals and the
 * product stock figures (product list/detail and the order form's item search show available stock,
 * which changes with every reservation, shipment, cancellation and return).
 */
export function invalidateOrderData(queryClient: QueryClient, orderId: string): Promise<void> {
  const keys = collapseQueryKeys([
    ...orderRelatedKeys(orderId),
    ["payments"],
    queryKeys.customers.all(),
    queryKeys.products.all(),
  ]);
  return Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))).then(() => undefined);
}

/**
 * A mutation on this order. On success it waits for the refreshed data (so dialogs close onto the
 * updated page); after a failure it refreshes in the background, because the order may have changed.
 */
export function useOrderMutation<TVariables, TData>(
  orderId: string,
  mutationFn: (variables: TVariables) => Promise<TData>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => invalidateOrderData(queryClient, orderId),
    onError: () => {
      void invalidateOrderData(queryClient, orderId);
    },
  });
}

/** True when the server rejected a reused Idempotency-Key (the earlier attempt went through). */
export function isKeyReused(error: unknown): boolean {
  return isApiError(error, "IDEMPOTENCY_KEY_REUSED");
}

export const KEY_REUSED_MESSAGE =
  "This was already submitted with different details. The page has been refreshed — check the latest information before trying again.";
