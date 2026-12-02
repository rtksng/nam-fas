"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { FileText, Inbox } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { useBusinessSettings } from "@/components/providers/settings-provider";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { toZonedDateOnly } from "@/lib/datetime";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { InvoiceListRowDto } from "@/modules/invoices/invoices.types";

import { monthOption, recentMonths } from "./invoice-list-model";

const FILTER_KEYS = ["status", "month"] as const;
const STATUS_OPTIONS = [
  { value: "ISSUED", label: "Issued" },
  { value: "CANCELLED", label: "Cancelled" },
];

const COLUMNS: ColumnDef<InvoiceListRowDto>[] = [
  {
    id: "invoice",
    header: "Invoice",
    cell: ({ row }) => (
      <div className="flex min-w-36 flex-col">
        <span className="font-medium whitespace-nowrap tabular-nums">{row.original.invoiceNumber}</span>
        <a
          href={`/api/v1/invoices/${row.original.id}/pdf`}
          target="_blank"
          rel="noopener noreferrer"
          className="w-fit text-xs text-primary underline-offset-4 hover:underline"
        >
          Open PDF
          <span className="sr-only"> of invoice {row.original.invoiceNumber} (opens in a new tab)</span>
        </a>
      </div>
    ),
  },
  {
    id: "issuedAt",
    header: "Issued on",
    cell: ({ row }) => <DateText value={row.original.issuedAt} />,
  },
  {
    id: "order",
    header: "Order",
    cell: ({ row }) => (
      <Link
        href={`${ROUTES.orders}/${row.original.orderId}`}
        className="font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline"
      >
        {row.original.orderNumber}
      </Link>
    ),
  },
  {
    id: "customer",
    header: "Customer",
    cell: ({ row }) => <span className="block max-w-48 truncate">{row.original.customerName}</span>,
  },
  {
    id: "gst",
    header: "GST",
    meta: { align: "right" },
    cell: ({ row }) =>
      row.original.gstApplicable ? (
        <Money value={row.original.taxTotal} />
      ) : (
        <span className="text-muted-foreground">No GST</span>
      ),
  },
  {
    id: "total",
    header: "Total",
    meta: { align: "right" },
    cell: ({ row }) => <Money value={row.original.grandTotal} className="font-medium" />,
  },
  {
    id: "status",
    header: "Status",
    cell: ({ row }) => (
      <div className="flex max-w-56 flex-col gap-0.5">
        <StatusBadge kind="invoice" status={row.original.status} />
        {row.original.status === "CANCELLED" && row.original.cancellationReason ? (
          <span className="truncate text-xs text-muted-foreground" title={row.original.cancellationReason}>
            {row.original.cancellationReason}
          </span>
        ) : null}
      </div>
    ),
  },
];

/** /admin/orders/invoices: every invoice, a page at a time (by month, status or search), for your records. */
export function InvoicesPage() {
  const list = useListParams({ filterKeys: FILTER_KEYS });
  const { timeZone } = useBusinessSettings();
  const months = React.useMemo(() => recentMonths(toZonedDateOnly(new Date(), timeZone)), [timeZone]);
  const month = monthOption(list.params.filters.month);
  const status =
    list.params.filters.status === "ISSUED" || list.params.filters.status === "CANCELLED"
      ? list.params.filters.status
      : undefined;
  const apiQuery = React.useMemo(
    () => ({
      page: list.params.page,
      pageSize: list.params.pageSize,
      status,
      from: month?.from,
      to: month?.to,
      search: list.params.search || undefined,
    }),
    [list.params.page, list.params.pageSize, list.params.search, status, month?.from, month?.to],
  );
  const invoices = useQuery({
    queryKey: queryKeys.invoices.list(apiQuery),
    queryFn: ({ signal }) => apiGetPage<InvoiceListRowDto>("/invoices", apiQuery, { signal }),
    placeholderData: keepPreviousData,
  });
  const filtered = Boolean(status || month || list.params.search);
  const monthOptions = month && !months.some((option) => option.value === month.value) ? [month, ...months] : months;

  return (
    <>
      <PageHeader
        title="Invoices"
        description="Every invoice the shop has issued, newest first. Open one to print or send it."
        breadcrumbs={[{ label: "Orders", href: ROUTES.orders }, { label: "Invoices" }]}
        back={{ href: ROUTES.orders, label: "Orders" }}
      />

      <section aria-label="Invoices" className="flex flex-col gap-3">
        <DataTableToolbar
          searchValue={list.params.search}
          onSearchChange={list.setSearch}
          searchPlaceholder="Search invoice, order or customer…"
          searchLabel="Search invoices by invoice number, order number or customer name"
          filters={
            <>
              <DataTableFilterSelect
                label="Month"
                value={month?.value}
                onChange={(value) => list.setFilter("month", value ?? null)}
                options={monthOptions.map((option) => ({ value: option.value, label: option.label }))}
                allLabel="All months"
              />
              <DataTableFilterSelect
                label="Status"
                value={status}
                onChange={(value) => list.setFilter("status", value ?? null)}
                options={STATUS_OPTIONS}
                allLabel="All"
              />
            </>
          }
          onReset={filtered ? () => list.update({ filters: { status: null, month: null }, search: null }) : undefined}
        />
        <DataTable
          label="Invoices"
          columns={COLUMNS}
          data={invoices.data?.data}
          meta={invoices.data?.meta}
          isLoading={invoices.isPending}
          isFetching={invoices.isFetching && invoices.isPlaceholderData}
          isError={invoices.isError}
          error={invoices.error}
          onRetry={() => void invoices.refetch()}
          emptyState={
            filtered ? (
              <EmptyState
                bordered={false}
                icon={Inbox}
                title="No invoices match"
                description="Try another month or status, or clear the search."
                action={
                  <Button
                    variant="outline"
                    onClick={() => list.update({ filters: { status: null, month: null }, search: null })}
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                bordered={false}
                icon={FileText}
                title="No invoices yet"
                description="Issue an invoice from an order's page; with automatic invoices on (Settings → Shop rules), website orders get theirs by themselves."
              />
            )
          }
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          getRowId={(row) => row.id}
        />
      </section>
    </>
  );
}
