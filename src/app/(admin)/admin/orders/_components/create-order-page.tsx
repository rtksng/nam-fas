"use client";

import { useQuery } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";

import { PageHeader } from "@/components/shared/page-header";
import { ROUTES } from "@/config/constants";
import { apiGet, getErrorMessage, isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { idSchema } from "@/lib/validation/common";
import type { CustomerDetailDto } from "@/modules/customers/customers.types";

import { OrderForm } from "./order-form";
import { OrderFormSkeleton } from "./order-form-skeleton";

const BREADCRUMBS = [{ label: "Orders", href: ROUTES.orders }, { label: "Create order" }];

/** /admin/orders/new — `?customerId=` (from the customer page) preselects the customer. */
export function CreateOrderPage({ initialCustomerId }: { initialCustomerId?: string }) {
  const customerId = initialCustomerId && idSchema.safeParse(initialCustomerId).success ? initialCustomerId : null;
  const customer = useQuery({
    queryKey: queryKeys.customers.detail(customerId ?? "none"),
    queryFn: ({ signal }) => apiGet<CustomerDetailDto>(`/customers/${customerId}`, undefined, { signal }),
    enabled: customerId !== null,
  });

  const header = (
    <PageHeader
      title="Create order"
      description="Take an order from WhatsApp, Instagram, a phone call or the shop. Prices and stock are checked again when you save."
      breadcrumbs={BREADCRUMBS}
    />
  );

  if (customerId && customer.isPending) {
    return (
      <>
        {header}
        <OrderFormSkeleton />
      </>
    );
  }

  // A failed background refetch keeps the loaded customer (the form shares this cache entry): no notice.
  const notice =
    !initialCustomerId || customer.data
      ? null
      : !customerId || isApiError(customer.error, "NOT_FOUND")
        ? "The customer from the link could not be found. Search for the customer below or add them as a new customer."
        : customer.isError
          ? `The customer could not be loaded (${getErrorMessage(customer.error)}). Search for them below.`
          : null;

  return (
    <>
      {header}
      {notice ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {notice}
        </p>
      ) : null}
      <OrderForm key={customer.data?.id ?? "new"} mode="create" initialCustomer={customer.data ?? null} />
    </>
  );
}
