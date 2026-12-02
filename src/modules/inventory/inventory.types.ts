/**
 * Inventory DTOs returned by inventory.service.ts (plain JSON: dates are ISO-8601 strings, money is
 * integer paise). Types only — safe to import from client components.
 */
import type { InventoryMovementType, ProductStatus, VariantStatus } from "@/generated/prisma/enums";

/** One variant's stock position (GET /inventory rows). */
export interface InventoryRowDto {
  inventoryId: string;
  variantId: string;
  productId: string;
  productName: string;
  productCode: string;
  /** NULL for the internal default variant of a single-SKU product. */
  variantName: string | null;
  sku: string;
  categoryId: string;
  categoryName: string;
  productStatus: ProductStatus;
  variantStatus: VariantStatus;
  /** Product or variant archived: only physical counts and damaged write-offs are allowed. */
  isArchived: boolean;
  /** Sellable units on hand (includes reserved units, excludes damaged units). */
  physical: number;
  reserved: number;
  /** physical − reserved */
  available: number;
  damaged: number;
  /** The variant's own low-stock threshold (NULL = business default). */
  threshold: number | null;
  /** threshold ?? settings.defaultLowStockThreshold */
  effectiveThreshold: number;
  /** 0 < available ≤ effectiveThreshold */
  isLowStock: boolean;
  /** available = 0 */
  isOutOfStock: boolean;
  /** Effective cost price per unit (variant cost ?? product cost), paise. */
  unitCost: number;
  /** physical × unitCost, paise. */
  valuation: number;
  lastCountedAt: string | null;
  updatedAt: string;
  thumbnailUrl: string | null;
}

/** One immutable ledger entry (GET /inventory/movements rows). */
export interface InventoryMovementDto {
  id: string;
  inventoryId: string;
  productId: string;
  variantId: string;
  productName: string;
  productCode: string;
  /** NULL for the internal default variant. */
  variantName: string | null;
  sku: string;
  type: InventoryMovementType;
  /** Units involved (always > 0). */
  quantity: number;
  stockDelta: number;
  stockBefore: number;
  stockAfter: number;
  reservedDelta: number;
  reservedBefore: number;
  reservedAfter: number;
  damagedDelta: number;
  damagedBefore: number;
  damagedAfter: number;
  /** stockBefore − reservedBefore */
  availableBefore: number;
  /** stockAfter − reservedAfter */
  availableAfter: number;
  reason: string | null;
  orderId: string | null;
  orderItemId: string | null;
  orderNumber: string | null;
  referenceKey: string | null;
  adminId: string | null;
  /** "system" for automatic movements (webhooks, order processing without an admin). */
  actor: "admin" | "system";
  createdAt: string;
}

/** GET /inventory/{variantId}: the stock row plus its most recent movements (newest first). */
export interface InventoryItemDto extends InventoryRowDto {
  movements: InventoryMovementDto[];
}

/**
 * GET /inventory/summary: unit totals and value over everything on the shelf (not archived, paused items
 * included); the low and out-of-stock counts over items on sale (inventory.scope.ts).
 */
export interface InventorySummaryDto {
  /** Number of variants included in the totals. */
  variantCount: number;
  totalPhysical: number;
  totalAvailable: number;
  totalReserved: number;
  totalDamaged: number;
  lowStockCount: number;
  outOfStockCount: number;
  /** Σ physical × effective unit cost, paise. */
  valuation: number;
  defaultLowStockThreshold: number;
}

/** POST /inventory/{variantId}/adjustments result. */
export interface StockAdjustmentResultDto {
  inventory: InventoryRowDto;
  /** The ledger entry written, or NULL when a physical count matched the recorded stock. */
  movement: InventoryMovementDto | null;
  /** True when a reconciliation count matched (only the last-counted time was updated). */
  countMatched: boolean;
  /** Explanation for the admin when no movement was written. */
  note: string | null;
}
