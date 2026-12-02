/**
 * Inventory API calls and query keys used by the stock pages (client-safe).
 */
import type { QueryClient } from "@tanstack/react-query";

import { apiGet, apiGetPage, apiSend } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { StockAdjustmentInput } from "@/modules/inventory/inventory.schemas";
import type {
  InventoryItemDto,
  InventoryRowDto,
  InventorySummaryDto,
  StockAdjustmentResultDto,
} from "@/modules/inventory/inventory.types";

/** Options of the item picker (shares the "inventory" prefix, so stock changes refresh it too). */
export const inventoryPickerKey = (search: string) => [...queryKeys.inventory.all(), "picker", search] as const;

export function fetchInventoryItem(variantId: string, signal?: AbortSignal): Promise<InventoryItemDto> {
  return apiGet<InventoryItemDto>(`/inventory/${encodeURIComponent(variantId)}`, undefined, { signal });
}

export function fetchInventorySummary(signal?: AbortSignal): Promise<InventorySummaryDto> {
  return apiGet<InventorySummaryDto>("/inventory/summary", undefined, { signal });
}

/** Item picker search: active and archived items (archived ones still allow counts and write-offs). */
export async function searchInventoryItems(search: string, signal?: AbortSignal): Promise<InventoryRowDto[]> {
  const page = await apiGetPage<InventoryRowDto>(
    "/inventory",
    { search, pageSize: 20, includeArchived: "true", sort: "name_asc" },
    { signal },
  );
  return page.data;
}

export function postStockAdjustment(
  variantId: string,
  body: StockAdjustmentInput,
  idempotencyKey: string,
): Promise<StockAdjustmentResultDto> {
  return apiSend<StockAdjustmentResultDto>("POST", `/inventory/${encodeURIComponent(variantId)}/adjustments`, body, {
    idempotencyKey,
  });
}

export function patchLowStockThreshold(variantId: string, lowStockThreshold: number | null): Promise<InventoryRowDto> {
  return apiSend<InventoryRowDto>("PATCH", `/inventory/${encodeURIComponent(variantId)}`, { lowStockThreshold });
}

/**
 * Everything that shows stock numbers: inventory lists/items/movements, product lists and details (incl.
 * the order form's variant search), order-form quotes (stock warnings) and the dashboard.
 */
export function invalidateStockQueries(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.products.all() }),
    queryClient.invalidateQueries({ queryKey: [...queryKeys.orders.all(), "quote"] }),
    queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
  ]);
}
