"use client";

import { useQuery } from "@tanstack/react-query";

import { ErrorState } from "@/components/shared/error-state";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { queryKeys } from "@/lib/query-keys";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

import { fetchInventoryItem } from "./inventory-api";
import { InventoryItemHeader } from "./inventory-item-header";
import { StockAdjustmentForm } from "./stock-adjustment-form";

export interface AdjustStockDialogProps {
  /** The row the dialog was opened for (its balances are reloaded when the dialog opens). */
  item: InventoryRowDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** "Adjust stock" from the stock overview: the shared adjustment form for one item. */
export function AdjustStockDialog({ item, open, onOpenChange }: AdjustStockDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Adjust stock</DialogTitle>
          <DialogDescription>
            Record new stock, a correction, damaged units or a physical count. Every change is saved in the movement
            history.
          </DialogDescription>
        </DialogHeader>
        {item ? <AdjustStockDialogBody row={item} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AdjustStockDialogBody({ row, onDone }: { row: InventoryRowDto; onDone: () => void }) {
  // Always start from the current server balances, not the (possibly older) list row.
  const itemQuery = useQuery({
    queryKey: queryKeys.inventory.item(row.variantId),
    queryFn: ({ signal }) => fetchInventoryItem(row.variantId, signal),
    staleTime: 0,
  });
  const item = itemQuery.data ?? row;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <InventoryItemHeader item={item} className="rounded-lg border bg-muted/30 p-3" />
      {itemQuery.isPending ? (
        <div role="status" aria-label="Loading the current stock" className="flex flex-col gap-3">
          <Skeleton className="h-8 w-full max-w-md" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : itemQuery.isError ? (
        <ErrorState
          bordered={false}
          title="Couldn't load the current stock"
          error={itemQuery.error}
          onRetry={() => void itemQuery.refetch()}
          retrying={itemQuery.isFetching}
        />
      ) : (
        <StockAdjustmentForm key={row.variantId} item={item} layout="dialog" onCancel={onDone} onSuccess={onDone} />
      )}
    </div>
  );
}
