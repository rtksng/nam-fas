"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { SearchX, UserPlus, Users } from "lucide-react";
import * as React from "react";

import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { DataTable } from "@/components/tables/data-table";
import { DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { SortableHeader } from "@/components/tables/sortable-header";
import { sortingChangeHandler, sortingFromParam, type SortMap } from "@/components/tables/sorting";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { formatPhone } from "@/lib/validation/phone";
import { CUSTOMER_SORTS, type CustomerSort } from "@/modules/customers/customers.schemas";
import type { CustomerListItemDto } from "@/modules/customers/customers.types";

import { CustomerCreateDialog } from "./customer-create-dialog";
import { SortSelect } from "./sort-select";

const DEFAULT_SORT: CustomerSort = "created_desc";

const SORT_OPTIONS: { value: CustomerSort; label: string }[] = [
  { value: "created_desc", label: "Newest first" },
  { value: "name_asc", label: "Name (A–Z)" },
  { value: "last_order_desc", label: "Most recent order" },
];

/** Column headers that sort (the API supports one direction per column). */
const COLUMN_SORTS = {
  name_asc: { id: "name", desc: false },
  last_order_desc: { id: "lastOrderAt", desc: true },
} satisfies SortMap;

function isCustomerSort(value: string | undefined): value is CustomerSort {
  return (CUSTOMER_SORTS as readonly string[]).includes(value ?? "");
}

const count = new Intl.NumberFormat("en-IN");

const COLUMNS: ColumnDef<CustomerListItemDto>[] = [
  {
    accessorKey: "name",
    header: ({ column }) => <SortableHeader column={column} title="Name" />,
    cell: ({ row }) => (
      <span className="block max-w-56 truncate font-medium text-foreground" title={row.original.name}>
        {row.original.name}
      </span>
    ),
  },
  {
    id: "phone",
    header: "Phone",
    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{formatPhone(row.original.phone)}</span>,
  },
  {
    id: "email",
    header: "Email",
    cell: ({ row }) =>
      row.original.email ? (
        <span className="block max-w-56 truncate" title={row.original.email}>
          {row.original.email}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  {
    id: "orderCount",
    header: "Orders",
    meta: { align: "right" },
    cell: ({ row }) => <span className="tabular-nums">{count.format(row.original.orderCount)}</span>,
  },
  {
    id: "deliveredCount",
    header: "Delivered",
    meta: { align: "right" },
    cell: ({ row }) => <span className="tabular-nums">{count.format(row.original.deliveredCount)}</span>,
  },
  {
    id: "totalSpent",
    header: "Total spent",
    meta: { align: "right" },
    cell: ({ row }) => <Money value={row.original.totalSpent} />,
  },
  {
    accessorKey: "lastOrderAt",
    header: ({ column }) => <SortableHeader column={column} title="Last order" />,
    sortDescFirst: true,
    cell: ({ row }) => <DateText value={row.original.lastOrderAt} fallback="No orders yet" />,
  },
];

/** Customers list: search, sort, pagination and "Add customer". */
export function CustomersList() {
  const list = useListParams({ defaultSort: DEFAULT_SORT });
  const [createOpen, setCreateOpen] = React.useState(false);
  const sort: CustomerSort = isCustomerSort(list.params.sort) ? list.params.sort : DEFAULT_SORT;
  const apiQuery = {
    page: list.params.page,
    pageSize: list.params.pageSize,
    sort,
    ...(list.params.search ? { search: list.params.search } : {}),
  };

  const customers = useQuery({
    queryKey: queryKeys.customers.list(apiQuery),
    queryFn: ({ signal }) => apiGetPage<CustomerListItemDto>("/customers", apiQuery, { signal }),
    placeholderData: keepPreviousData,
  });

  const sorting = sortingFromParam(sort, COLUMN_SORTS);
  const onSortingChange = sortingChangeHandler(sorting, COLUMN_SORTS, (next) => list.setSort(next ?? DEFAULT_SORT));
  const page = customers.data?.meta.page ?? list.params.page;
  const addButton = (
    <Button onClick={() => setCreateOpen(true)}>
      <UserPlus aria-hidden="true" />
      Add customer
    </Button>
  );

  const emptyState =
    page > 1 ? undefined : list.params.search ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No customers match your search"
        description={`Nothing found for “${list.params.search}”. Check the spelling, or search by phone number or email.`}
        action={
          <Button variant="outline" onClick={() => list.setSearch("")}>
            Clear search
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={Users}
        title="No customers yet"
        description="Customers are added here, or automatically when you create an order for someone new."
        action={addButton}
      />
    );

  return (
    <>
      <PageHeader
        title="Customers"
        description="Everyone who has ordered from you, with their order history and addresses."
        actions={addButton}
      />
      <section aria-label="Customer list" className="flex flex-col gap-3">
        <DataTableToolbar
          searchValue={list.params.search}
          onSearchChange={list.setSearch}
          searchPlaceholder="Search name, phone or email…"
          searchLabel="Search customers by name, phone number or email"
          actions={<SortSelect value={sort} onChange={(value) => list.setSort(value)} options={SORT_OPTIONS} />}
        />
        <DataTable
          label="Customers"
          columns={COLUMNS}
          data={customers.data?.data}
          meta={customers.data?.meta}
          isLoading={customers.isPending}
          isFetching={customers.isFetching && customers.isPlaceholderData}
          isError={customers.isError}
          error={customers.error}
          onRetry={() => void customers.refetch()}
          emptyState={emptyState}
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          sorting={sorting}
          onSortingChange={onSortingChange}
          getRowId={(row) => row.id}
          rowHref={(row) => `${ROUTES.customers}/${row.id}`}
        />
      </section>
      <CustomerCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}
