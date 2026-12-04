"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Banknote, PhoneCall, Plus, SearchX, ShoppingBag, SlidersHorizontal, Truck, Undo2 } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import {
  labelFor,
  labelOptions,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_MODE_LABELS,
  PAYMENT_STATUS_LABELS,
} from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { getStatusMeta, StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { SortableHeader } from "@/components/tables/sortable-header";
import { sortingChangeHandler, sortingFromParam } from "@/components/tables/sorting";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ROUTES } from "@/config/constants";
import type { OrderSource, OrderStatus, PaymentStatus } from "@/generated/prisma/enums";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/validation/phone";
import type { OrderSort } from "@/modules/orders/orders.schemas";
import type { OrderListRowDto } from "@/modules/orders/orders.types";

import {
  adjustDateRange,
  DEFAULT_ORDER_SORT,
  isOrderSort,
  ORDER_FILTER_KEYS,
  ORDER_SORT_MAP,
  ORDER_SORT_OPTIONS,
  toOrdersApiQuery,
} from "./orders-list-model";

const STATUS_OPTIONS = labelOptions(ORDER_STATUS_LABELS);
const PAYMENT_STATUS_OPTIONS = labelOptions(PAYMENT_STATUS_LABELS);
const SOURCE_OPTIONS = labelOptions(ORDER_SOURCE_LABELS);

/** Columns other than the first are hidden on phones, where the first cell shows a compact summary. */
const DESKTOP_ONLY = { headerClassName: "max-md:hidden", cellClassName: "max-md:hidden" } as const;

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
function formatTime(value: string, timeZone: string): string {
  let formatter = timeFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-IN", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
    timeFormatters.set(timeZone, formatter);
  }
  return formatter.format(new Date(value)).toLowerCase();
}

function unitsText(row: OrderListRowDto): string {
  const units = `${row.itemCount} ${row.itemCount === 1 ? "unit" : "units"}`;
  return row.lineCount > 1 ? `${units} · ${row.lineCount} products` : units;
}

function OrderDate({ value }: { value: string }) {
  const { timeZone } = useBusinessSettings();
  return (
    <div className="flex flex-col">
      <DateText value={value} />
      <span className="text-xs text-muted-foreground tabular-nums" suppressHydrationWarning>
        {formatTime(value, timeZone)}
      </span>
    </div>
  );
}

/** Order, payment and (when it adds information) shipment status. */
function OrderBadges({ row }: { row: OrderListRowDto }) {
  const shipment = row.shipmentStatus;
  const showShipment =
    shipment !== null && getStatusMeta("shipment", shipment).label !== getStatusMeta("order", row.status).label;
  return (
    <div className="flex max-w-52 flex-wrap gap-1">
      <StatusBadge kind="order" status={row.status} />
      <StatusBadge kind="payment" status={row.paymentStatus} />
      {row.phoneCheckPending ? (
        <span
          className="inline-flex h-5 items-center gap-1 rounded-4xl bg-amber-100 px-2 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
          title="Website cash on delivery order: call the customer before packing"
        >
          <PhoneCall className="size-3" aria-hidden="true" />
          Call first
        </span>
      ) : null}
      {row.returnRequestPending ? (
        <span
          className="inline-flex h-5 items-center gap-1 rounded-4xl bg-sky-100 px-2 text-xs font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-200"
          title="The customer asked for a return on the website"
        >
          <Undo2 className="size-3" aria-hidden="true" />
          Return requested
        </span>
      ) : null}
      {showShipment && shipment ? (
        <span className="inline-flex items-center gap-1" title="Shipment status">
          <Truck className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">Shipment:</span>
          <StatusBadge kind="shipment" status={shipment} />
        </span>
      ) : null}
    </div>
  );
}

const columns: ColumnDef<OrderListRowDto>[] = [
  {
    id: "orderNumber",
    header: "Order",
    cell: ({ row }) => {
      const order = row.original;
      return (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium whitespace-nowrap text-foreground">{order.orderNumber}</span>
          <span className="text-xs text-muted-foreground max-md:hidden">{unitsText(order)}</span>
          {/* Phones: the whole order at a glance (the other columns are hidden). */}
          <div className="flex flex-col gap-1 whitespace-normal md:hidden">
            <span className="text-sm text-foreground">
              {order.customer.name} · <Money value={order.grandTotal} className="font-medium" />
            </span>
            <span className="text-xs text-muted-foreground">
              <DateText value={order.placedAt} /> · {unitsText(order)} · {labelFor(ORDER_SOURCE_LABELS, order.source)}
            </span>
            {order.balanceDue > 0 ? (
              <span className="text-xs text-amber-700">
                Due <Money value={order.balanceDue} />
              </span>
            ) : null}
            <OrderBadges row={order} />
          </div>
        </div>
      );
    },
  },
  {
    id: "placedAt",
    accessorKey: "placedAt",
    sortDescFirst: true,
    meta: DESKTOP_ONLY,
    header: ({ column }) => <SortableHeader column={column} title="Date" />,
    cell: ({ row }) => <OrderDate value={row.original.placedAt} />,
  },
  {
    id: "customer",
    header: "Customer",
    meta: DESKTOP_ONLY,
    cell: ({ row }) => (
      <div className="flex max-w-48 min-w-32 flex-col">
        <span className="font-medium break-words text-foreground">{row.original.customer.name}</span>
        <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {formatPhone(row.original.customer.phone)}
        </span>
      </div>
    ),
  },
  {
    id: "grandTotal",
    accessorKey: "grandTotal",
    sortDescFirst: true,
    meta: { align: "right", ...DESKTOP_ONLY },
    header: ({ column }) => <SortableHeader column={column} title="Total" />,
    cell: ({ row }) => <Money value={row.original.grandTotal} className="font-medium" />,
  },
  {
    id: "paid",
    header: "Paid / due",
    meta: { align: "right", ...DESKTOP_ONLY },
    cell: ({ row }) => {
      const { amountPaid, balanceDue } = row.original;
      return (
        <div className="flex flex-col items-end">
          <Money value={amountPaid} muted={amountPaid === 0} />
          {balanceDue > 0 ? (
            <span className="text-xs whitespace-nowrap text-amber-700">
              Due <Money value={balanceDue} />
            </span>
          ) : null}
        </div>
      );
    },
  },
  {
    id: "status",
    header: "Status",
    meta: DESKTOP_ONLY,
    cell: ({ row }) => <OrderBadges row={row.original} />,
  },
  {
    id: "channel",
    header: "Source & payment",
    meta: DESKTOP_ONLY,
    cell: ({ row }) => (
      <div className="flex flex-col whitespace-nowrap">
        <span>{labelFor(ORDER_SOURCE_LABELS, row.original.source)}</span>
        <span className="text-xs text-muted-foreground">{labelFor(PAYMENT_MODE_LABELS, row.original.paymentMode)}</span>
      </div>
    ),
  },
];

/** /admin/orders — searchable, filterable, server-paginated list of every order. */
export function OrdersListPage() {
  const list = useListParams({ filterKeys: ORDER_FILTER_KEYS, defaultSort: DEFAULT_ORDER_SORT });
  const apiQuery = React.useMemo(() => toOrdersApiQuery(list.query), [list.query]);
  const [filtersOpen, setFiltersOpen] = React.useState(false);

  const orders = useQuery({
    queryKey: queryKeys.orders.list(apiQuery),
    queryFn: ({ signal }) => apiGetPage<OrderListRowDto>("/orders", apiQuery, { signal }),
    placeholderData: keepPreviousData,
  });

  const sort: OrderSort = isOrderSort(list.params.sort) ? list.params.sort : DEFAULT_ORDER_SORT;
  const sorting = sortingFromParam(sort, ORDER_SORT_MAP);
  const onSortingChange = sortingChangeHandler(sorting, ORDER_SORT_MAP, list.setSort);
  const { filters } = list.params;
  const activeFilterCount = Object.keys(filters).filter((key) => key !== "to" || !filters.from).length;
  const meta = orders.data?.meta;

  const emptyState =
    meta && meta.page > 1 ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="This page is empty"
        description="There are fewer orders now than when this page was opened."
        action={
          <Button variant="outline" onClick={() => list.setPage(1)}>
            Go to first page
          </Button>
        }
      />
    ) : list.hasActiveFilters ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No orders match your search"
        description="Try a different order number, name or phone number, or clear the filters."
        action={
          <Button variant="outline" onClick={list.reset}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={ShoppingBag}
        title="No orders yet"
        description="Orders you take on WhatsApp, Instagram, phone or in store will appear here."
        action={
          <Button asChild>
            <Link href={ROUTES.orderNew}>
              <Plus aria-hidden="true" />
              Create order
            </Link>
          </Button>
        }
      />
    );

  return (
    <>
      <PageHeader
        title="Orders"
        description="Every order from every channel. Open an order to confirm it, record payments, ship it or print the invoice."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href={`${ROUTES.orders}/cod-settlements`}>
                <Banknote aria-hidden="true" />
                COD settlements
              </Link>
            </Button>
            <Button asChild>
              <Link href={ROUTES.orderNew}>
                <Plus aria-hidden="true" />
                Create order
              </Link>
            </Button>
          </>
        }
      />

      <div className="flex flex-col gap-3">
        <DataTableToolbar
          searchValue={list.params.search}
          onSearchChange={list.setSearch}
          searchPlaceholder="Order number, customer name or phone"
          searchLabel="Search orders"
          onReset={list.hasActiveFilters ? list.reset : undefined}
          filters={
            <>
              <Button
                type="button"
                variant="outline"
                className={cn("md:hidden", activeFilterCount > 0 && "border-primary bg-primary/5")}
                aria-expanded={filtersOpen}
                aria-controls="order-filters"
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <SlidersHorizontal aria-hidden="true" />
                {filtersOpen ? "Hide filters and sorting" : "Filters and sorting"}
                {activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </Button>
              <div
                id="order-filters"
                className={cn(
                  "flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center md:contents",
                  !filtersOpen && "max-md:hidden",
                )}
              >
                <DataTableFilterSelect<OrderStatus>
                  label="Status"
                  allLabel="All statuses"
                  value={filters.status as OrderStatus | undefined}
                  onChange={(value) => list.setFilter("status", value)}
                  options={STATUS_OPTIONS}
                />
                <DataTableFilterSelect<PaymentStatus>
                  label="Payment"
                  allLabel="All"
                  value={filters.paymentStatus as PaymentStatus | undefined}
                  onChange={(value) => list.setFilter("paymentStatus", value)}
                  options={PAYMENT_STATUS_OPTIONS}
                />
                <DataTableFilterSelect<OrderSource>
                  label="Source"
                  allLabel="All sources"
                  value={filters.source as OrderSource | undefined}
                  onChange={(value) => list.setFilter("source", value)}
                  options={SOURCE_OPTIONS}
                />
                <DateRangeFilter
                  from={filters.from}
                  to={filters.to}
                  onChange={(range) => list.setFilters({ from: range.from, to: range.to })}
                />
                <SortSelect
                  value={sort}
                  onChange={(value) => list.setSort(value === DEFAULT_ORDER_SORT ? null : value)}
                />
              </div>
            </>
          }
        />

        <DataTable
          label="Orders"
          columns={columns}
          data={orders.data?.data}
          meta={meta}
          isLoading={orders.isPending}
          isFetching={orders.isFetching}
          isError={orders.isError}
          error={orders.error}
          onRetry={() => void orders.refetch()}
          emptyState={emptyState}
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          sorting={sorting}
          onSortingChange={onSortingChange}
          getRowId={(row) => row.id}
          rowHref={(row) => `${ROUTES.orders}/${row.id}`}
        />
      </div>
    </>
  );
}

function SortSelect({ value, onChange }: { value: OrderSort; onChange: (value: OrderSort) => void }) {
  const selected = ORDER_SORT_OPTIONS.find((option) => option.value === value);
  return (
    <Select value={value} onValueChange={(next) => isOrderSort(next) && onChange(next)}>
      <SelectTrigger aria-label="Sort orders" className="w-full min-w-44 sm:w-auto">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <span className="shrink-0 text-muted-foreground">Sort:</span>
          <SelectValue className="min-w-0 break-words">{selected?.label}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {ORDER_SORT_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Inclusive order-date range in the business time zone ("YYYY-MM-DD" values, as the API expects). */
function DateRangeFilter({
  from,
  to,
  onChange,
}: {
  from: string | undefined;
  to: string | undefined;
  onChange: (range: { from: string | null; to: string | null }) => void;
}) {
  const active = Boolean(from || to);
  return (
    <div
      role="group"
      aria-label="Order date"
      className={cn(
        // Edges of 3:1 or more, chosen or not (WCAG 1.4.11).
        "flex w-full items-center gap-2 rounded-lg border border-input px-2.5 py-1 text-sm sm:w-auto",
        active && "border-primary bg-primary/5",
      )}
    >
      <label className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none">
        <span className="shrink-0 text-muted-foreground">From</span>
        <Input
          type="date"
          value={from ?? ""}
          max={to}
          onChange={(event) => onChange(adjustDateRange({ from, to }, { from: event.target.value }))}
          className="h-7 min-w-0 flex-1 border-0 bg-transparent px-1 shadow-none focus-visible:ring-2 sm:w-[8.75rem] sm:flex-none"
        />
      </label>
      <label className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none">
        <span className="shrink-0 text-muted-foreground">To</span>
        <Input
          type="date"
          value={to ?? ""}
          min={from}
          onChange={(event) => onChange(adjustDateRange({ from, to }, { to: event.target.value }))}
          className="h-7 min-w-0 flex-1 border-0 bg-transparent px-1 shadow-none focus-visible:ring-2 sm:w-[8.75rem] sm:flex-none"
        />
      </label>
    </div>
  );
}
