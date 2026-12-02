"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, ShoppingBag } from "lucide-react";
import Link from "next/link";

import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { PAYMENT_MODE_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { CustomerOrderSummaryDto } from "@/modules/customers/customers.types";

const COLUMNS: ColumnDef<CustomerOrderSummaryDto>[] = [
  {
    id: "orderNumber",
    header: "Order",
    cell: ({ row }) => (
      <span className="font-medium whitespace-nowrap text-foreground">{row.original.orderNumber}</span>
    ),
  },
  {
    id: "placedAt",
    header: "Placed on",
    cell: ({ row }) => <DateText value={row.original.placedAt} />,
  },
  {
    id: "status",
    header: "Status",
    cell: ({ row }) => (
      <div className="flex flex-wrap gap-1.5">
        <StatusBadge kind="order" status={row.original.status} />
        {row.original.shipmentStatus ? <StatusBadge kind="shipment" status={row.original.shipmentStatus} /> : null}
      </div>
    ),
  },
  {
    id: "payment",
    header: "Payment",
    cell: ({ row }) => (
      <div className="flex flex-col items-start gap-0.5">
        <StatusBadge kind="payment" status={row.original.paymentStatus} />
        <span className="text-xs text-muted-foreground">{PAYMENT_MODE_LABELS[row.original.paymentMode]}</span>
      </div>
    ),
  },
  {
    id: "grandTotal",
    header: "Total",
    meta: { align: "right" },
    cell: ({ row }) => <Money value={row.original.grandTotal} />,
  },
];

/** Paginated order history of one customer; rows open the order. */
export function CustomerOrders({ customerId, createOrderHref }: { customerId: string; createOrderHref: string }) {
  const list = useListParams({ defaultPageSize: 10 });
  const apiQuery = { page: list.params.page, pageSize: list.params.pageSize };
  const orders = useQuery({
    queryKey: queryKeys.customers.orders(customerId, apiQuery),
    queryFn: ({ signal }) =>
      apiGetPage<CustomerOrderSummaryDto>(`/customers/${encodeURIComponent(customerId)}/orders`, apiQuery, { signal }),
    placeholderData: keepPreviousData,
  });
  const page = orders.data?.meta.page ?? list.params.page;

  return (
    <section aria-labelledby="customer-orders-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="customer-orders-title" className="text-base font-semibold text-foreground">
          Order history
        </h2>
      </div>
      <DataTable
        label="Order history, newest first"
        columns={COLUMNS}
        data={orders.data?.data}
        meta={orders.data?.meta}
        isLoading={orders.isPending}
        isFetching={orders.isFetching && orders.isPlaceholderData}
        isError={orders.isError}
        error={orders.error}
        onRetry={() => void orders.refetch()}
        onPageChange={list.setPage}
        onPageSizeChange={list.setPageSize}
        getRowId={(row) => row.id}
        rowHref={(row) => `${ROUTES.orders}/${row.id}`}
        skeletonRows={5}
        emptyState={
          page > 1 ? undefined : (
            <EmptyState
              bordered={false}
              icon={ShoppingBag}
              title="No orders yet"
              description="Orders placed for this customer will appear here."
              action={
                <Button asChild>
                  <Link href={createOrderHref}>
                    <Plus aria-hidden="true" />
                    Create order
                  </Link>
                </Button>
              }
            />
          )
        }
      />
    </section>
  );
}
