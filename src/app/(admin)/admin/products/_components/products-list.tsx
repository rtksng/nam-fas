"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Package, Plus, SearchX, Star, Tags } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { ImageThumb } from "@/components/shared/image-thumb";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { SortableHeader } from "@/components/tables/sortable-header";
import { sortingChangeHandler, sortingFromParam, type SortMap } from "@/components/tables/sorting";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import type { ProductStatus } from "@/generated/prisma/enums";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  PRODUCT_SORTS,
  PRODUCT_STOCK_FILTERS,
  type ProductSort,
  type ProductStockFilter,
} from "@/modules/products/products.rules";
import type { ProductListItemDto } from "@/modules/products/products.types";

import { categoryDetailQuery } from "./catalog-api";
import {
  PRODUCT_SORT_OPTIONS,
  PRODUCT_STATUS_FILTER_OPTIONS,
  PRODUCT_STATUSES,
  STOCK_FILTER_OPTIONS,
} from "./catalog-labels";
import { formatCount, listRowStockLevel, pickAllowed, sanitizeListQuery } from "./catalog-utils";
import { SortSelect } from "./sort-select";
import { useCategoryOptions } from "./use-catalog-hooks";

const FILTER_KEYS = ["categoryId", "status", "stock"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];

const DEFAULT_SORT: ProductSort = "created_desc";

/** Product sorts ↔ table header sorting (only name A→Z and price both ways have a column). */
const SORT_MAP = {
  created_desc: { id: "createdAt", desc: true },
  created_asc: { id: "createdAt", desc: false },
  price_asc: { id: "price", desc: false },
  price_desc: { id: "price", desc: true },
  name_asc: { id: "name", desc: false },
} satisfies SortMap<ProductSort>;

const QUERY_RULES = {
  status: PRODUCT_STATUSES,
  stock: PRODUCT_STOCK_FILTERS,
  sort: PRODUCT_SORTS,
  categoryId: "uuid",
} as const;

/** "All products": searchable, filterable, server-paginated product table. */
export function ProductsListPage() {
  const list = useListParams<FilterKey>({ filterKeys: FILTER_KEYS, defaultSort: DEFAULT_SORT });
  const { defaultLowStockThreshold } = useBusinessSettings();
  const query = React.useMemo(() => sanitizeListQuery(list.query, QUERY_RULES), [list.query]);
  const products = useQuery({
    queryKey: queryKeys.products.list(query),
    queryFn: ({ signal }) => apiGetPage<ProductListItemDto>("/products", query, { signal }),
    placeholderData: keepPreviousData,
  });

  const sort = pickAllowed(list.params.sort, PRODUCT_SORTS) ?? DEFAULT_SORT;
  const status = pickAllowed<ProductStatus>(list.params.filters.status, PRODUCT_STATUSES);
  const stock = pickAllowed<ProductStockFilter>(list.params.filters.stock, PRODUCT_STOCK_FILTERS);
  const categoryId = typeof query.categoryId === "string" ? query.categoryId : undefined;
  const sorting = sortingFromParam(sort, SORT_MAP);
  const onSortingChange = sortingChangeHandler(sorting, SORT_MAP, list.setSort);

  const columns = React.useMemo(
    () => productColumns({ defaultLowStockThreshold, stockFilter: stock }),
    [defaultLowStockThreshold, stock],
  );

  const addProductButton = (
    <Button asChild>
      <Link href={ROUTES.productNew}>
        <Plus aria-hidden="true" />
        Add product
      </Link>
    </Button>
  );

  const emptyState =
    list.params.page > 1 ? undefined : list.hasActiveFilters ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No products match"
        description="Try a different search or clear the filters to see all products."
        action={
          <Button variant="outline" onClick={list.reset}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={Package}
        title="No products yet"
        description="Add your first saree with its price and stock. You can add photos and colour variants after saving it."
        action={
          <Button asChild>
            <Link href={ROUTES.productNew}>
              <Plus aria-hidden="true" />
              Add your first product
            </Link>
          </Button>
        }
      />
    );

  return (
    <>
      <PageHeader
        title="Products"
        description="Every saree in your catalogue. Archived products are hidden unless you filter for them."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href={ROUTES.categories}>
                <Tags aria-hidden="true" />
                Categories
              </Link>
            </Button>
            {addProductButton}
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <DataTableToolbar
          searchValue={list.params.search}
          onSearchChange={list.setSearch}
          searchPlaceholder="Search name, SKU or product code"
          searchLabel="Search products"
          filters={
            <>
              <CategoryFilter value={categoryId} onChange={(value) => list.setFilter("categoryId", value)} />
              <DataTableFilterSelect
                label="Status"
                value={status}
                onChange={(value) => list.setFilter("status", value)}
                options={PRODUCT_STATUS_FILTER_OPTIONS}
                allLabel="All but archived"
              />
              <DataTableFilterSelect
                label="Stock"
                value={stock}
                onChange={(value) => list.setFilter("stock", value)}
                options={STOCK_FILTER_OPTIONS}
                allLabel="Any"
              />
              <SortSelect
                value={sort}
                options={PRODUCT_SORT_OPTIONS}
                onChange={(value) => list.setSort(value === DEFAULT_SORT ? null : value)}
              />
            </>
          }
          onReset={list.hasActiveFilters ? list.reset : undefined}
        />
        <DataTable
          columns={columns}
          data={products.data?.data}
          meta={products.data?.meta}
          isLoading={products.isPending}
          isFetching={products.isFetching && products.isPlaceholderData}
          isError={products.isError}
          error={products.error}
          onRetry={() => void products.refetch()}
          emptyState={emptyState}
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          sorting={sorting}
          onSortingChange={onSortingChange}
          getRowId={(product) => product.id}
          rowHref={(product) => `${ROUTES.products}/${product.id}`}
          label="Products"
        />
        {products.data && products.data.meta.total > 0 ? (
          <p className="text-xs text-muted-foreground">
            Stock shows pieces available to sell out of the pieces in hand. &ldquo;Low stock&rdquo; uses your shop
            setting ({formatCount(defaultLowStockThreshold)} pieces) unless you filter by stock.
          </p>
        ) : null}
      </div>
    </>
  );
}

function productColumns(options: {
  defaultLowStockThreshold: number;
  stockFilter: ProductStockFilter | undefined;
}): ColumnDef<ProductListItemDto>[] {
  return [
    {
      id: "name",
      accessorKey: "name",
      header: ({ column }) => <SortableHeader column={column} title="Product" />,
      meta: { cellClassName: "min-w-64 max-w-md" },
      cell: ({ row }) => {
        const product = row.original;
        const level = listRowStockLevel(product.stock, options.defaultLowStockThreshold, options.stockFilter);
        return (
          <span className="flex min-w-0 items-center gap-3">
            {/* Decorative: the name next to it already labels the row link. */}
            <ImageThumb src={product.primaryImage?.thumbnailUrl} alt="" size="md" />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium break-words text-foreground">{product.name}</span>
              <span className="font-mono text-xs text-muted-foreground">{product.productCode}</span>
              {/* Phones: the key figures without scrolling sideways (the other columns repeat them). */}
              <span
                aria-hidden="true"
                className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground md:hidden"
              >
                <Money value={product.finalPrice} className="font-medium text-foreground" />
                <span>{formatCount(product.stock.available)} available</span>
                {level !== "in_stock" ? (
                  <StatusBadge kind="stock" status={level} />
                ) : (
                  <StatusBadge kind="product" status={product.status} />
                )}
              </span>
            </span>
          </span>
        );
      },
    },
    {
      id: "sku",
      header: "SKU",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-col">
          <span className="font-mono text-sm">{row.original.sku}</span>
          {row.original.variantCount > 1 ? (
            <span className="text-xs text-muted-foreground">{row.original.variantCount} variants</span>
          ) : null}
        </div>
      ),
    },
    {
      id: "category",
      header: "Category",
      enableSorting: false,
      cell: ({ row }) => <span className="whitespace-nowrap">{row.original.category.name}</span>,
    },
    {
      id: "price",
      accessorFn: (product) => product.finalPrice,
      header: ({ column }) => <SortableHeader column={column} title="Price" />,
      meta: { align: "right" },
      cell: ({ row }) => {
        const { finalPrice, mrp } = row.original;
        return (
          <div className="flex flex-col items-end">
            <Money value={finalPrice} className="font-medium" />
            {mrp > finalPrice ? (
              <span className="text-xs text-muted-foreground">
                <span className="sr-only">MRP </span>
                <Money value={mrp} className="line-through" />
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "stock",
      header: "Stock",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const { stock } = row.original;
        const level = listRowStockLevel(stock, options.defaultLowStockThreshold, options.stockFilter);
        return (
          <div className="flex flex-col items-end gap-1">
            <span className="whitespace-nowrap tabular-nums">
              <span className="font-medium">{formatCount(stock.available)}</span>
              <span className="text-muted-foreground"> of {formatCount(stock.physical)}</span>
              <span className="sr-only"> available to sell, in hand</span>
            </span>
            {level !== "in_stock" ? <StatusBadge kind="stock" status={level} /> : null}
          </div>
        );
      },
    },
    {
      id: "status",
      header: "Status",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge kind="product" status={row.original.status} />
          {row.original.isFeatured ? (
            <span className="inline-flex items-center gap-1 text-xs text-amber-700">
              <Star className="size-3.5 fill-current" aria-hidden="true" />
              Featured
            </span>
          ) : null}
        </div>
      ),
    },
    {
      id: "updatedAt",
      header: "Updated",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.updatedAt} className="text-muted-foreground" />,
    },
  ];
}

/** Category filter; also names a selected category that is not in the picker (e.g. an archived one). */
function CategoryFilter({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const { categories, isSuccess } = useCategoryOptions();
  const known = value ? categories.some((category) => category.id === value) : true;
  const selected = useQuery({ ...categoryDetailQuery(value ?? ""), enabled: Boolean(value) && isSuccess && !known });
  const options = categories.map((category) => ({
    value: category.id,
    label: category.status === "INACTIVE" ? `${category.name} (inactive)` : category.name,
  }));
  if (value && !known) {
    const name = selected.data
      ? `${selected.data.name}${selected.data.status === "ARCHIVED" ? " (archived)" : ""}`
      : "Selected category";
    options.push({ value, label: name });
  }
  return (
    <DataTableFilterSelect
      label="Category"
      value={value}
      onChange={onChange}
      options={options}
      allLabel="All categories"
    />
  );
}
