"use client";

import { useQuery } from "@tanstack/react-query";
import { Boxes, History, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { DataTable } from "@/components/tables/data-table";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { idSchema } from "@/lib/validation/common";
import type { InventoryRowDto, StockAdjustmentResultDto } from "@/modules/inventory/inventory.types";

import { AdjustmentResult } from "../../_components/adjustment-result";
import { fetchInventoryItem } from "../../_components/inventory-api";
import { balancesOf, movementsHref } from "../../_components/inventory-format";
import { InventoryItemHeader } from "../../_components/inventory-item-header";
import { InventoryItemPicker } from "../../_components/inventory-item-picker";
import { movementColumns } from "../../_components/movement-columns";
import { Notice } from "../../_components/notice";
import { StockAdjustmentForm } from "../../_components/stock-adjustment-form";
import { StockBalanceGrid } from "../../_components/stock-balances";

const FILTER_KEYS = ["variantId"] as const;
const PICKER_ID = "stock-adjustment-item";

/** Stock adjustments: pick an item, see its balances, record a change and review its recent movements. */
export function StockAdjustments() {
  const list = useListParams<(typeof FILTER_KEYS)[number]>({ filterKeys: FILTER_KEYS });
  const rawVariantId = list.params.filters.variantId;
  const variantId = rawVariantId && idSchema.safeParse(rawVariantId).success ? rawVariantId : null;
  const [picked, setPicked] = React.useState<InventoryRowDto | null>(null);
  const [lastResult, setLastResult] = React.useState<{ variantId: string; result: StockAdjustmentResultDto } | null>(
    null,
  );

  const itemQuery = useQuery({
    queryKey: queryKeys.inventory.item(variantId ?? "none"),
    queryFn: ({ signal }) => fetchInventoryItem(variantId as string, signal),
    enabled: variantId !== null,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const item = variantId ? (itemQuery.data ?? null) : null;
  const pickerValue = item ?? (picked && picked.variantId === variantId ? picked : null);
  const notFound = isApiError(itemQuery.error) && (itemQuery.error.status === 404 || itemQuery.error.status === 400);
  const movementTable = React.useMemo(() => movementColumns({ showItem: false }), []);
  const result = lastResult && lastResult.variantId === variantId ? lastResult.result : null;

  function selectItem(next: InventoryRowDto | null) {
    setPicked(next);
    setLastResult(null);
    list.setFilter("variantId", next?.variantId ?? null);
  }

  return (
    <>
      <PageHeader
        title="Stock adjustments"
        description="Record new stock, corrections, damaged units and physical counts. Every change is kept in the movement history."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href={ROUTES.inventory}>
                <Boxes aria-hidden="true" />
                Stock overview
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href={ROUTES.inventoryMovements}>
                <History aria-hidden="true" />
                Movement history
              </Link>
            </Button>
          </>
        }
      />

      <SectionCard title="Choose an item" description="Find the product or variant whose stock changed.">
        <div className="flex flex-col gap-4">
          <div className="flex max-w-xl flex-col gap-2">
            <Label htmlFor={PICKER_ID}>Product or SKU</Label>
            <InventoryItemPicker
              id={PICKER_ID}
              value={pickerValue}
              onChange={selectItem}
              clearable
              aria-describedby={`${PICKER_ID}-hint`}
            />
            <p id={`${PICKER_ID}-hint`} className="text-sm text-muted-foreground">
              Type part of the name or SKU. Archived items are included for counts and write-offs.
            </p>
          </div>
          {variantId && itemQuery.isPending ? (
            <div role="status" aria-label="Loading the item" className="flex flex-col gap-3">
              <Skeleton className="h-12 w-full max-w-md" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : null}
          {variantId && itemQuery.isError && !itemQuery.data ? (
            notFound ? (
              <Notice tone="warning" title="This item could not be found">
                It may have been removed. Choose another item above.
              </Notice>
            ) : (
              <ErrorState
                bordered={false}
                title="Couldn't load the item"
                error={itemQuery.error}
                onRetry={() => void itemQuery.refetch()}
                retrying={itemQuery.isFetching}
              />
            )
          ) : null}
          {item ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <InventoryItemHeader item={item} />
                <Button variant="ghost" size="sm" asChild>
                  <Link href={movementsHref({ variantId: item.variantId })}>
                    <History aria-hidden="true" />
                    Full history
                  </Link>
                </Button>
              </div>
              <h3 className="sr-only">Current stock</h3>
              <StockBalanceGrid balances={balancesOf(item)} showDescriptions />
            </div>
          ) : null}
        </div>
      </SectionCard>

      {item ? (
        <SectionCard
          title="Record a change"
          description="Choose what happened, enter the units and check the result before saving."
        >
          <StockAdjustmentForm
            key={item.variantId}
            item={item}
            layout="page"
            onSubmitStart={() => setLastResult(null)}
            onSuccess={(saved) => setLastResult({ variantId: item.variantId, result: saved })}
          />
        </SectionCard>
      ) : !variantId ? (
        <EmptyState
          icon={SlidersHorizontal}
          title="Choose an item to get started"
          description="You will see its current stock and can add new stock, correct the count, mark damaged units, write them off or record a physical count."
        />
      ) : null}

      {result ? <AdjustmentResult result={result} /> : null}

      {item ? (
        <section aria-labelledby="recent-movements-title" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <h2 id="recent-movements-title" className="text-base font-semibold text-foreground">
                Recent movements
              </h2>
              <p className="text-sm text-muted-foreground">The last 20 stock changes for this item, newest first.</p>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href={movementsHref({ variantId: item.variantId })}>See full history</Link>
            </Button>
          </div>
          <DataTable
            label="Recent movements of this item"
            columns={movementTable}
            data={item.movements}
            isFetching={itemQuery.isFetching}
            getRowId={(row) => row.id}
            rowClassName={(row) => (result?.movement?.id === row.id ? "bg-emerald-50/70" : undefined)}
            emptyState={
              <EmptyState
                bordered={false}
                icon={History}
                title="No movements yet"
                description="Changes to this item's stock will be listed here."
              />
            }
          />
        </section>
      ) : null}
    </>
  );
}
