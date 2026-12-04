"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Boxes, History, SearchX, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { AsyncCombobox } from "@/components/shared/async-combobox";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { toZonedDateOnly } from "@/lib/datetime";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { InventoryMovementDto, InventoryRowDto } from "@/modules/inventory/inventory.types";
import type { OrderListRowDto } from "@/modules/orders/orders.types";

import { fetchInventoryItem } from "../../_components/inventory-api";
import { adjustmentsHref } from "../../_components/inventory-format";
import { InventoryItemPicker } from "../../_components/inventory-item-picker";
import { movementColumns } from "../../_components/movement-columns";
import {
  MOVEMENT_FILTER_KEYS,
  parseMovementFilters,
  toMovementQuery,
  type MovementFilterKey,
} from "../../_components/movement-filters";
import { MOVEMENT_TYPE_OPTIONS } from "../../_components/movement-types";
import { Notice } from "../../_components/notice";

/** Order filter option: a search result, or the order of a `?orderId=` link (number from the loaded rows). */
interface OrderOption {
  id: string;
  orderNumber: string | null;
  customerName: string | null;
}

const orderFilterKey = (search: string) => [...queryKeys.orders.all(), "movement-filter", search] as const;

async function searchOrders(search: string, signal: AbortSignal): Promise<OrderOption[]> {
  const page = await apiGetPage<OrderListRowDto>("/orders", { search, pageSize: 20 }, { signal });
  return page.data.map((order) => ({
    id: order.id,
    orderNumber: order.orderNumber,
    customerName: order.customer.name,
  }));
}

/** Inventory → Movement history: the immutable stock ledger with item, type, order and date filters. */
export function MovementHistory() {
  const { timeZone } = useBusinessSettings();
  const list = useListParams<MovementFilterKey>({ filterKeys: MOVEMENT_FILTER_KEYS });
  const { filters, rangeError } = parseMovementFilters(list.params.filters);
  const apiQuery = toMovementQuery(filters, list.params);
  const today = toZonedDateOnly(new Date(), timeZone);

  const movements = useQuery({
    queryKey: queryKeys.inventory.movements(apiQuery),
    queryFn: ({ signal }) => apiGetPage<InventoryMovementDto>("/inventory/movements", apiQuery, { signal }),
    enabled: rangeError === null,
    placeholderData: keepPreviousData,
  });

  // The picker shows the selected item: the option just picked, or the item loaded for a ?variantId= link.
  const [picked, setPicked] = React.useState<InventoryRowDto | null>(null);
  const variantId = filters.variantId ?? null;
  const pickedMatches = picked !== null && picked.variantId === variantId;
  const itemQuery = useQuery({
    queryKey: queryKeys.inventory.item(variantId ?? "none"),
    queryFn: ({ signal }) => fetchInventoryItem(variantId as string, signal),
    enabled: variantId !== null && !pickedMatches,
  });
  const selectedItem = variantId ? (pickedMatches ? picked : (itemQuery.data ?? null)) : null;

  const columns = React.useMemo(() => movementColumns({ showItem: true }), []);
  const rows = movements.data?.data;
  const firstRow = rows?.[0];
  const productName = filters.productId && firstRow?.productId === filters.productId ? firstRow.productName : null;
  const orderNumber = filters.orderId && firstRow?.orderId === filters.orderId ? firstRow.orderNumber : null;

  // The order picker shows the order just picked, or the order of a ?orderId= link.
  const [pickedOrder, setPickedOrder] = React.useState<OrderOption | null>(null);
  const orderId = filters.orderId ?? null;
  const selectedOrder: OrderOption | null = orderId
    ? pickedOrder?.id === orderId
      ? pickedOrder
      : { id: orderId, orderNumber, customerName: null }
    : null;

  const page = movements.data?.meta.page ?? list.params.page;
  const emptyState =
    page > 1 ? undefined : list.hasActiveFilters ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No movements match these filters"
        description="Try another item, order, type or date range, or clear the filters."
        action={
          <Button variant="outline" onClick={list.reset}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={History}
        title="No stock movements yet"
        description="Every change to your stock (new stock, orders, returns, corrections) will be listed here."
      />
    );

  return (
    <>
      <PageHeader
        title="Movement history"
        description="Every change to your stock, newest first. Entries are permanent: a mistake is fixed with a new adjustment, never by editing history."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href={ROUTES.inventory}>
                <Boxes aria-hidden="true" />
                Stock overview
              </Link>
            </Button>
            <Button asChild>
              <Link href={adjustmentsHref(variantId ?? undefined)}>
                <SlidersHorizontal aria-hidden="true" />
                Adjust stock
              </Link>
            </Button>
          </>
        }
      />

      <section aria-label="Stock movements" className="flex flex-col gap-3">
        <DataTableToolbar
          filters={
            <>
              <InventoryItemPicker
                value={selectedItem}
                onChange={(item) => {
                  setPicked(item);
                  list.setFilter("variantId", item?.variantId ?? null);
                }}
                placeholder={
                  variantId ? (itemQuery.isError ? "Unknown item (clear filters)" : "Loading item…") : "All items"
                }
                clearable
                aria-label="Filter by item"
                className="w-full sm:w-80"
              />
              <AsyncCombobox<OrderOption>
                value={selectedOrder}
                onChange={(order) => {
                  setPickedOrder(order);
                  list.setFilter("orderId", order?.id ?? null);
                }}
                queryKey={orderFilterKey}
                fetchOptions={searchOrders}
                getOptionKey={(order) => order.id}
                renderOption={(order) => (
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium break-words">{order.orderNumber}</span>
                    {order.customerName ? (
                      <span className="text-xs break-words text-muted-foreground">{order.customerName}</span>
                    ) : null}
                  </span>
                )}
                renderValue={(order) => (order.orderNumber ? `Order ${order.orderNumber}` : "One order")}
                placeholder="All orders"
                searchPlaceholder="Order number, customer name or phone…"
                emptyMessage="No orders match this search."
                clearable
                aria-label="Filter by order"
                className="w-full sm:w-60"
              />
              <DataTableFilterSelect
                label="Type"
                value={filters.type}
                onChange={(value) => list.setFilter("type", value)}
                options={MOVEMENT_TYPE_OPTIONS}
                allLabel="All types"
              />
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-2">
                  <Label htmlFor="movements-from" className="font-normal text-muted-foreground">
                    From
                  </Label>
                  <Input
                    id="movements-from"
                    type="date"
                    value={filters.from ?? ""}
                    max={filters.to ?? today}
                    onChange={(event) => list.setFilter("from", event.target.value || null)}
                    aria-invalid={rangeError ? true : undefined}
                    aria-describedby={rangeError ? "movements-range-error" : undefined}
                    className="w-40"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Label htmlFor="movements-to" className="font-normal text-muted-foreground">
                    To
                  </Label>
                  <Input
                    id="movements-to"
                    type="date"
                    value={filters.to ?? ""}
                    min={filters.from}
                    max={today}
                    onChange={(event) => list.setFilter("to", event.target.value || null)}
                    aria-invalid={rangeError ? true : undefined}
                    aria-describedby={rangeError ? "movements-range-error" : undefined}
                    className="w-40"
                  />
                </div>
              </div>
            </>
          }
          onReset={list.hasActiveFilters ? list.reset : undefined}
        />

        {filters.productId ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Showing only:</span>
            <FilterChip
              label={productName ? `Product: ${productName}` : "One product (all its variants)"}
              onRemove={() => list.setFilter("productId", null)}
            />
          </div>
        ) : null}

        {rangeError ? (
          <Notice tone="error" live className="max-w-xl">
            <span id="movements-range-error">{rangeError}</span>
          </Notice>
        ) : (
          <DataTable
            label="Stock movements, newest first"
            columns={columns}
            data={rows}
            meta={movements.data?.meta}
            isLoading={movements.isPending}
            isFetching={movements.isFetching && movements.isPlaceholderData}
            isError={movements.isError}
            error={movements.error}
            onRetry={() => void movements.refetch()}
            emptyState={emptyState}
            onPageChange={list.setPage}
            onPageSizeChange={list.setPageSize}
            getRowId={(row) => row.id}
          />
        )}
      </section>
    </>
  );
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Badge
      variant="outline"
      className="h-auto min-h-7 max-w-full gap-1 rounded-full bg-primary/5 py-0.5 pr-1 pl-3 text-sm font-normal whitespace-normal"
    >
      <span className="min-w-0 break-words">{label}</span>
      <Button type="button" variant="ghost" size="icon-xs" className="rounded-full" onClick={onRemove}>
        <X aria-hidden="true" />
        <span className="sr-only">Remove filter: {label}</span>
      </Button>
    </Badge>
  );
}
