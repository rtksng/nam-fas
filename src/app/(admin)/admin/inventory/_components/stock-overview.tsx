"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Boxes, EllipsisVertical, History, Package, Pencil, SearchX, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { EmptyState } from "@/components/shared/empty-state";
import { ImageThumb } from "@/components/shared/image-thumb";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { SortableHeader } from "@/components/tables/sortable-header";
import { sortingChangeHandler, sortingFromParam, type SortMap } from "@/components/tables/sorting";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { idSchema } from "@/lib/validation/common";
import type { CategoryDto } from "@/modules/categories/categories.types";
import { INVENTORY_SORTS, type InventorySort, type InventoryStockFilter } from "@/modules/inventory/inventory.schemas";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

import { AdjustStockDialog } from "./adjust-stock-dialog";
import { fetchInventorySummary } from "./inventory-api";
import { formatUnits, inventoryItemName, movementsHref, rowStockLevel } from "./inventory-format";
import { InventorySummaryCards } from "./inventory-summary-cards";
import { SortSelect } from "./sort-select";
import { StockTermsLegend } from "./stock-terms-legend";
import { ThresholdDialog } from "./threshold-dialog";

const FILTER_KEYS = ["categoryId", "stock", "includeArchived"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];

const DEFAULT_SORT: InventorySort = "name_asc";

/** Narrower cell padding so the whole table fits a laptop screen. */
const TIGHT = { cellClassName: "px-3", headerClassName: "px-3" };

const SORT_OPTIONS: { value: InventorySort; label: string }[] = [
  { value: "name_asc", label: "Name (A–Z)" },
  { value: "available_asc", label: "Available (lowest first)" },
  { value: "available_desc", label: "Available (highest first)" },
  { value: "updated_desc", label: "Recently changed" },
];

/** Column sorting the API supports (the other orders are chosen in the Sort dropdown). */
const COLUMN_SORTS = {
  available_asc: { id: "available", desc: false },
  available_desc: { id: "available", desc: true },
} satisfies SortMap;

type StockFilter = Exclude<InventoryStockFilter, "all">;

const STOCK_FILTER_OPTIONS: { value: StockFilter; label: string }[] = [
  { value: "in_stock", label: "In stock" },
  { value: "low_stock", label: "Low stock" },
  { value: "out_of_stock", label: "Out of stock" },
  { value: "damaged", label: "Has damaged units" },
];

function isStockFilter(value: string | undefined): value is StockFilter {
  return STOCK_FILTER_OPTIONS.some((option) => option.value === value);
}

function isInventorySort(value: string | undefined): value is InventorySort {
  return (INVENTORY_SORTS as readonly string[]).includes(value ?? "");
}

const CATEGORY_OPTIONS_KEY = [...queryKeys.categories.all(), "options", "inventory-filter"] as const;

type DialogState = { open: boolean; item: InventoryRowDto | null };
const CLOSED: DialogState = { open: false, item: null };

/** Stock overview: totals, explanation of the stock columns and the variant-level stock table. */
export function StockOverview() {
  const settings = useBusinessSettings();
  const list = useListParams<FilterKey>({ filterKeys: FILTER_KEYS, defaultSort: DEFAULT_SORT });
  const [adjust, setAdjust] = React.useState<DialogState>(CLOSED);
  const [threshold, setThreshold] = React.useState<DialogState>(CLOSED);
  const tableRef = React.useRef<HTMLElement>(null);

  // Ignore hand-edited URL values the API would reject (it would answer 400).
  const { filters } = list.params;
  const categoryId =
    filters.categoryId && idSchema.safeParse(filters.categoryId).success ? filters.categoryId : undefined;
  const stock = isStockFilter(filters.stock) ? filters.stock : undefined;
  const includeArchived = filters.includeArchived === "true";
  const sort: InventorySort = isInventorySort(list.params.sort) ? list.params.sort : DEFAULT_SORT;
  const apiQuery = {
    page: list.params.page,
    pageSize: list.params.pageSize,
    sort,
    ...(list.params.search ? { search: list.params.search } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(stock ? { stock } : {}),
    ...(includeArchived ? { includeArchived: "true" } : {}),
  };

  const inventory = useQuery({
    queryKey: queryKeys.inventory.list(apiQuery),
    queryFn: ({ signal }) => apiGetPage<InventoryRowDto>("/inventory", apiQuery, { signal }),
    placeholderData: keepPreviousData,
  });
  const summary = useQuery({
    queryKey: queryKeys.inventory.summary(),
    queryFn: ({ signal }) => fetchInventorySummary(signal),
  });
  const categories = useQuery({
    queryKey: CATEGORY_OPTIONS_KEY,
    queryFn: ({ signal }) => apiGetPage<CategoryDto>("/categories", { pageSize: 100, sort: "name" }, { signal }),
    staleTime: 5 * 60_000,
  });
  const categoryOptions = React.useMemo(() => {
    const options = (categories.data?.data ?? []).map((category) => ({ value: category.id, label: category.name }));
    // A category from the URL that is not in the list (still loading, or archived): never show its raw id.
    if (categoryId && !options.some((option) => option.value === categoryId)) {
      options.unshift({ value: categoryId, label: categories.isPending ? "Loading…" : "Selected category" });
    }
    return options;
  }, [categories.data, categories.isPending, categoryId]);

  const defaultThreshold = summary.data?.defaultLowStockThreshold ?? settings.defaultLowStockThreshold;
  const sorting = sortingFromParam(sort, COLUMN_SORTS);
  const onSortingChange = sortingChangeHandler(sorting, COLUMN_SORTS, (next) => list.setSort(next ?? DEFAULT_SORT));

  const columns = React.useMemo<ColumnDef<InventoryRowDto>[]>(
    () =>
      buildColumns({
        onAdjust: (item) => setAdjust({ open: true, item }),
        onEditThreshold: (item) => setThreshold({ open: true, item }),
      }),
    [],
  );

  const page = inventory.data?.meta.page ?? list.params.page;
  const emptyState =
    page > 1 ? undefined : list.hasActiveFilters ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No items match these filters"
        description="Try a different search or clear the filters to see all items."
        action={
          <Button variant="outline" onClick={list.reset}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={Boxes}
        title="No stock to show yet"
        description="Items appear here as soon as you add products with their opening stock."
        action={
          <Button asChild>
            <Link href={ROUTES.productNew}>Add a product</Link>
          </Button>
        }
      />
    );

  return (
    <>
      <PageHeader
        title="Stock overview"
        description="How many units of each item you have, what is reserved for orders and what you can still sell."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href={ROUTES.inventoryMovements}>
                <History aria-hidden="true" />
                Movement history
              </Link>
            </Button>
            <Button asChild>
              <Link href={ROUTES.inventoryAdjustments}>
                <SlidersHorizontal aria-hidden="true" />
                Adjust stock
              </Link>
            </Button>
          </>
        }
      />

      <InventorySummaryCards
        summary={summary}
        onShowStock={(level) => {
          // The low and out-of-stock counts cover items on sale: the list's filter shows exactly those,
          // whatever was filtered before.
          list.update({ filters: { stock: level, categoryId: null, includeArchived: null }, search: null });
          tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />

      <StockTermsLegend />

      <section ref={tableRef} aria-label="Stock by item" className="flex scroll-mt-20 flex-col gap-3">
        <DataTableToolbar
          searchValue={list.params.search}
          onSearchChange={list.setSearch}
          searchPlaceholder="Search name or SKU…"
          searchLabel="Search items by name or SKU"
          filters={
            <>
              <DataTableFilterSelect
                label="Category"
                value={categoryId}
                onChange={(value) => list.setFilter("categoryId", value)}
                options={categoryOptions}
                allLabel="All categories"
              />
              <DataTableFilterSelect
                label="Stock"
                value={stock}
                onChange={(value) => list.setFilter("stock", value)}
                options={STOCK_FILTER_OPTIONS}
                allLabel="All items"
              />
              <div className="flex h-9 items-center gap-2 rounded-lg border px-3">
                <Switch
                  id="inventory-include-archived"
                  checked={includeArchived}
                  onCheckedChange={(checked) => list.setFilter("includeArchived", checked ? "true" : null)}
                />
                <Label htmlFor="inventory-include-archived" className="font-normal whitespace-nowrap">
                  Show archived
                </Label>
              </div>
              <SortSelect value={sort} onChange={(value) => list.setSort(value)} options={SORT_OPTIONS} />
            </>
          }
          onReset={list.hasActiveFilters ? list.reset : undefined}
        />
        <DataTable
          label="Stock by item"
          columns={columns}
          data={inventory.data?.data}
          meta={inventory.data?.meta}
          isLoading={inventory.isPending}
          isFetching={inventory.isFetching && inventory.isPlaceholderData}
          isError={inventory.isError}
          error={inventory.error}
          onRetry={() => void inventory.refetch()}
          emptyState={emptyState}
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          sorting={sorting}
          onSortingChange={onSortingChange}
          getRowId={(row) => row.variantId}
          rowClassName={(row) => (row.isArchived ? "bg-muted/40" : undefined)}
        />
      </section>

      <AdjustStockDialog
        item={adjust.item}
        open={adjust.open}
        onOpenChange={(open) => setAdjust((state) => ({ ...state, open }))}
      />
      <ThresholdDialog
        item={threshold.item}
        defaultThreshold={defaultThreshold}
        open={threshold.open}
        onOpenChange={(open) => setThreshold((state) => ({ ...state, open }))}
      />
    </>
  );
}

function buildColumns(actions: {
  onAdjust: (item: InventoryRowDto) => void;
  onEditThreshold: (item: InventoryRowDto) => void;
}): ColumnDef<InventoryRowDto>[] {
  const count = (value: number) => <span className="tabular-nums">{formatUnits(value)}</span>;
  return [
    {
      id: "item",
      header: "Item",
      cell: ({ row }) => {
        const item = row.original;
        const name = inventoryItemName(item);
        return (
          <div className="flex min-w-48 items-center gap-3">
            {/* Decorative: the name is right next to it. */}
            <ImageThumb src={item.thumbnailUrl} alt="" size="sm" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="max-w-60 truncate font-medium text-foreground" title={name}>
                {name}
              </span>
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                <span className="font-mono">{item.sku}</span>
                <span aria-hidden="true">·</span>
                <span>{item.categoryName}</span>
                {item.isArchived ? (
                  <Badge variant="outline" className="h-4 px-1.5 text-[0.6875rem] text-muted-foreground">
                    Archived
                  </Badge>
                ) : null}
              </span>
              {/* Small screens: the key numbers without scrolling sideways. */}
              <span className="text-xs text-foreground tabular-nums md:hidden">
                <span className="font-semibold">{formatUnits(item.available)}</span> available ·{" "}
                {formatUnits(item.physical)} on hand
              </span>
            </div>
          </div>
        );
      },
    },
    {
      id: "physical",
      header: "On hand",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => count(row.original.physical),
    },
    {
      id: "reserved",
      header: "Reserved",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => count(row.original.reserved),
    },
    {
      accessorKey: "available",
      header: ({ column }) => <SortableHeader column={column} title="Available" />,
      sortDescFirst: false,
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => (
        <span className="font-semibold text-foreground tabular-nums">{formatUnits(row.original.available)}</span>
      ),
    },
    {
      id: "damaged",
      header: "Damaged",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) =>
        row.original.damaged > 0 ? (
          <span className="font-medium text-red-700 tabular-nums">{formatUnits(row.original.damaged)}</span>
        ) : (
          <span className="text-muted-foreground tabular-nums">0</span>
        ),
    },
    {
      id: "threshold",
      header: "Low-stock alert",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => {
        const item = row.original;
        const name = inventoryItemName(item);
        return (
          <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap">
            <span className="tabular-nums">{formatUnits(item.effectiveThreshold)}</span>
            {item.threshold === null ? <span className="text-xs text-muted-foreground">(default)</span> : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => actions.onEditThreshold(item)}
              aria-label={`Change the low-stock alert for ${name}`}
              title="Change low-stock alert"
            >
              <Pencil aria-hidden="true" />
            </Button>
          </span>
        );
      },
    },
    {
      id: "stock",
      header: "Stock",
      meta: TIGHT,
      cell: ({ row }) => <StatusBadge kind="stock" status={rowStockLevel(row.original)} />,
    },
    {
      id: "valuation",
      header: "Value at cost",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => (
        <span className="flex flex-col items-end gap-0.5">
          <Money value={row.original.valuation} />
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            <Money value={row.original.unitCost} /> each
          </span>
        </span>
      ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => <RowActions item={row.original} {...actions} />,
    },
  ];
}

function RowActions({
  item,
  onAdjust,
  onEditThreshold,
}: {
  item: InventoryRowDto;
  onAdjust: (item: InventoryRowDto) => void;
  onEditThreshold: (item: InventoryRowDto) => void;
}) {
  const name = inventoryItemName(item);
  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onAdjust(item)}
        aria-label={`Adjust stock of ${name}`}
      >
        Adjust
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${name}`}>
            <EllipsisVertical aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem asChild>
            <Link href={movementsHref({ variantId: item.variantId })}>
              <History aria-hidden="true" />
              Movements
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onEditThreshold(item)}>
            <Pencil aria-hidden="true" />
            Change low-stock alert
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href={`${ROUTES.products}/${item.productId}`}>
              <Package aria-hidden="true" />
              View product
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
