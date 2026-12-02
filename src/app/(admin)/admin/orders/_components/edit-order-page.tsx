"use client";

import { useQuery } from "@tanstack/react-query";
import { Lock, SearchX } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { PageHeaderSkeleton } from "@/components/shared/skeletons";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { apiGet, isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { statusPhrase } from "@/modules/orders/order-workflow.rules";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { OrderForm } from "./order-form";
import { OrderFormSkeleton } from "./order-form-skeleton";

/** /admin/orders/{id}/edit — full editing while the order is pending; otherwise explains what can change. */
export function EditOrderPage({ orderId }: { orderId: string }) {
  const orderHref = `${ROUTES.orders}/${orderId}`;
  const query = useQuery({
    queryKey: queryKeys.orders.detail(orderId),
    queryFn: ({ signal }) => apiGet<OrderDetailDto>(`/orders/${orderId}`, undefined, { signal }),
  });

  if (query.isPending) {
    return (
      <>
        <PageHeaderSkeleton actions={false} />
        <OrderFormSkeleton />
      </>
    );
  }

  // Only a failed first load replaces the page: a failed background refetch keeps the loaded order on
  // screen, so the form (and the admin's unsaved edits) stays mounted.
  const order = query.data;
  if (!order) {
    if (isApiError(query.error, "NOT_FOUND")) {
      return (
        <>
          <PageHeader
            title="Edit order"
            breadcrumbs={[{ label: "Orders", href: ROUTES.orders }, { label: "Not found" }]}
          />
          <EmptyState
            icon={SearchX}
            title="We couldn't find this order"
            description="It may have been removed, or the link may be wrong."
            action={
              <Button asChild>
                <Link href={ROUTES.orders}>Go to orders</Link>
              </Button>
            }
          />
        </>
      );
    }
    return (
      <>
        <PageHeader title="Edit order" breadcrumbs={[{ label: "Orders", href: ROUTES.orders }, { label: "Edit" }]} />
        <ErrorState
          title="The order could not be loaded"
          error={query.error}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </>
    );
  }

  const header = (
    <PageHeader
      title={`Edit order ${order.orderNumber}`}
      meta={<StatusBadge kind="order" status={order.status} />}
      breadcrumbs={[
        { label: "Orders", href: ROUTES.orders },
        { label: order.orderNumber, href: orderHref },
        { label: "Edit" },
      ]}
      back={{ href: orderHref, label: `Back to ${order.orderNumber}` }}
    />
  );

  if (order.status !== "PENDING") {
    return (
      <>
        {header}
        <EmptyState
          icon={Lock}
          title={`This order is ${statusPhrase(order.status)}, so it can no longer be fully edited`}
          description={
            order.editability.addresses
              ? "Items, prices, discount, shipping charge, source and payment mode can only be changed while an order is pending. You can still update the delivery and billing addresses and the notes on the order page."
              : "Items, prices and addresses can only be changed while an order is pending. Internal notes can still be updated on the order page."
          }
          action={
            <Button asChild>
              <Link href={orderHref}>Go to the order</Link>
            </Button>
          }
        />
      </>
    );
  }

  return (
    <>
      {header}
      <OrderForm key={order.id} mode="edit" order={order} />
    </>
  );
}
