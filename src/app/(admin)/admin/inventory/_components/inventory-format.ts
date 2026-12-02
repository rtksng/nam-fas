/**
 * Display helpers for the inventory pages (pure, client-safe): unit counts, item names, stock levels,
 * before → after changes and deep links between the stock pages.
 */
import { ROUTES } from "@/config/constants";
import type { StockBalances, StockLevel } from "@/modules/inventory/inventory.rules";
import type { InventoryRowDto } from "@/modules/inventory/inventory.types";

const unitsFormatter = new Intl.NumberFormat("en-IN");

/** 12345 → "12,345" (Indian digit grouping). */
export function formatUnits(value: number): string {
  return unitsFormatter.format(value);
}

/** 5 → "+5", -3 → "−3" (typographic minus), 0 → "0". */
export function formatSignedUnits(value: number): string {
  if (value > 0) return `+${unitsFormatter.format(value)}`;
  if (value < 0) return `−${unitsFormatter.format(-value)}`;
  return "0";
}

/** "1 unit" / "12 units". */
export function pluralUnits(value: number): string {
  return `${formatUnits(value)} ${Math.abs(value) === 1 ? "unit" : "units"}`;
}

/** "Banarasi Silk Saree — Red"; single-SKU products have no variant name. */
export function inventoryItemName(item: { productName: string; variantName: string | null }): string {
  return item.variantName ? `${item.productName} — ${item.variantName}` : item.productName;
}

/** Stock badge level, from the flags the server computed with the effective threshold. */
export function rowStockLevel(row: Pick<InventoryRowDto, "isOutOfStock" | "isLowStock">): StockLevel {
  if (row.isOutOfStock) return "out_of_stock";
  return row.isLowStock ? "low_stock" : "in_stock";
}

/** The four stock buckets of an inventory row. */
export function balancesOf(
  row: Pick<InventoryRowDto, "physical" | "reserved" | "available" | "damaged">,
): StockBalances {
  return { physical: row.physical, reserved: row.reserved, available: row.available, damaged: row.damaged };
}

export interface BucketChange {
  before: number;
  after: number;
  delta: number;
  changed: boolean;
}

/** Before/after of one stock bucket. */
export function bucketChange(before: number, after: number): BucketChange {
  return { before, after, delta: after - before, changed: after !== before };
}

/** Movement history link with optional filters: movementsHref({ variantId }) → "/admin/inventory/movements?variantId=…". */
export function movementsHref(filters: { variantId?: string; productId?: string; orderId?: string } = {}): string {
  const params = new URLSearchParams();
  if (filters.variantId) params.set("variantId", filters.variantId);
  if (filters.productId) params.set("productId", filters.productId);
  if (filters.orderId) params.set("orderId", filters.orderId);
  const query = params.toString();
  return query ? `${ROUTES.inventoryMovements}?${query}` : ROUTES.inventoryMovements;
}

/** Stock adjustments page, optionally with an item preselected. */
export function adjustmentsHref(variantId?: string): string {
  return variantId
    ? `${ROUTES.inventoryAdjustments}?variantId=${encodeURIComponent(variantId)}`
    : ROUTES.inventoryAdjustments;
}
