/**
 * Inventory input validation (client-safe): admin stock adjustments, low-stock thresholds and the
 * list / movement-history query strings.
 */
import { z } from "zod";

import { InventoryMovementType } from "@/generated/prisma/enums";
import {
  dateOnlySchema,
  idSchema,
  paginationQuerySchema,
  positiveIntSchema,
  searchQuerySchema,
} from "@/lib/validation/common";

import { MAX_ADJUSTMENT_QUANTITY, MAX_COUNTED_QUANTITY, MAX_LOW_STOCK_THRESHOLD } from "./inventory.rules";

// ───────────── Adjustments ─────────────

const requiredReasonSchema = z
  .string({ error: "A reason is required." })
  .trim()
  .min(3, { error: "Reason must be at least 3 characters." })
  .max(500, { error: "Reason must be at most 500 characters." });

/** Optional reason (replenishment): blank or null → undefined. */
const optionalReasonSchema = z
  .string({ error: "Reason must be text." })
  .trim()
  .max(500, { error: "Reason must be at most 500 characters." })
  .nullish()
  .transform((value) => (value ? value : undefined))
  // Trailing optional(): the key is optional in the parsed type as well.
  .optional();

const adjustmentQuantitySchema = positiveIntSchema(MAX_ADJUSTMENT_QUANTITY);

export const replenishAdjustmentSchema = z.object({
  kind: z.literal("replenish"),
  quantity: adjustmentQuantitySchema,
  reason: optionalReasonSchema,
});

export const manualAdjustmentSchema = z.object({
  kind: z.literal("adjust"),
  /** Signed change to sellable stock: positive adds units, negative removes them. */
  delta: z
    .number({ error: "Adjustment must be a number." })
    .int({ error: "Adjustment must be a whole number." })
    .min(-MAX_ADJUSTMENT_QUANTITY, { error: `Adjustment must be at least -${MAX_ADJUSTMENT_QUANTITY}.` })
    .max(MAX_ADJUSTMENT_QUANTITY, { error: `Adjustment must be at most ${MAX_ADJUSTMENT_QUANTITY}.` })
    .refine((value) => value !== 0, { error: "The adjustment cannot be zero." }),
  reason: requiredReasonSchema,
});

export const damageAdjustmentSchema = z.object({
  kind: z.literal("damage"),
  quantity: adjustmentQuantitySchema,
  reason: requiredReasonSchema,
});

export const writeOffDamagedAdjustmentSchema = z.object({
  kind: z.literal("write_off_damaged"),
  quantity: adjustmentQuantitySchema,
  reason: requiredReasonSchema,
});

export const reconcileAdjustmentSchema = z.object({
  kind: z.literal("reconcile"),
  /** Sellable units physically counted (excluding damaged units). */
  countedQuantity: z
    .number({ error: "Counted quantity must be a number." })
    .int({ error: "Counted quantity must be a whole number." })
    .min(0, { error: "Counted quantity cannot be negative." })
    .max(MAX_COUNTED_QUANTITY, { error: `Counted quantity must be at most ${MAX_COUNTED_QUANTITY}.` }),
  reason: requiredReasonSchema,
});

/** POST /inventory/{variantId}/adjustments body (discriminated on `kind`). */
export const stockAdjustmentSchema = z.discriminatedUnion(
  "kind",
  [
    replenishAdjustmentSchema,
    manualAdjustmentSchema,
    damageAdjustmentSchema,
    writeOffDamagedAdjustmentSchema,
    reconcileAdjustmentSchema,
  ],
  { error: "Choose a valid adjustment type." },
);

export type StockAdjustmentInput = z.input<typeof stockAdjustmentSchema>;
export type StockAdjustmentData = z.output<typeof stockAdjustmentSchema>;

// ───────────── Threshold ─────────────

/** PATCH /inventory/{variantId} body: a whole number, or null to use the business default. */
export const lowStockThresholdSchema = z.object({
  lowStockThreshold: z
    .number({ error: "Low-stock threshold must be a number, or null to use the default." })
    .int({ error: "Low-stock threshold must be a whole number." })
    .min(0, { error: "Low-stock threshold cannot be negative." })
    .max(MAX_LOW_STOCK_THRESHOLD, { error: `Low-stock threshold must be at most ${MAX_LOW_STOCK_THRESHOLD}.` })
    .nullable(),
});

export type LowStockThresholdInput = z.input<typeof lowStockThresholdSchema>;
export type LowStockThresholdData = z.output<typeof lowStockThresholdSchema>;

// ───────────── Path parameters ─────────────

/** `[variantId]` route segment. */
export const inventoryVariantParamsSchema = z.object({ variantId: idSchema });

// ───────────── List queries ─────────────

/**
 * Stock filters: `in_stock` = available > 0 (includes low stock), `low_stock` = 0 < available ≤
 * effective threshold, `out_of_stock` = available = 0, `damaged` = damaged > 0.
 */
export const INVENTORY_STOCK_FILTERS = ["all", "in_stock", "low_stock", "out_of_stock", "damaged"] as const;
export type InventoryStockFilter = (typeof INVENTORY_STOCK_FILTERS)[number];

export const INVENTORY_SORTS = ["available_asc", "available_desc", "name_asc", "updated_desc"] as const;
export type InventorySort = (typeof INVENTORY_SORTS)[number];

/** Optional id filter: absent or "" → undefined. */
const optionalIdFilter = idSchema
  .or(z.literal(""))
  .optional()
  .transform((value) => value || undefined);

/** Optional YYYY-MM-DD filter: absent or "" → undefined. */
const optionalDateFilter = dateOnlySchema
  .or(z.literal(""))
  .optional()
  .transform((value) => value || undefined);

/** GET /inventory query string. */
export const inventoryListQuerySchema = paginationQuerySchema.extend({
  search: searchQuerySchema,
  categoryId: optionalIdFilter,
  stock: z
    .enum(INVENTORY_STOCK_FILTERS, { error: "Unknown stock filter." })
    .or(z.literal(""))
    .optional()
    .transform((value) => value || "all"),
  /** Include archived products and variants (excluded by default). */
  includeArchived: z
    .enum(["true", "false", "1", "0", ""], { error: "includeArchived must be true or false." })
    .optional()
    .transform((value) => value === "true" || value === "1"),
  sort: z
    .enum(INVENTORY_SORTS, { error: "Unknown sort order." })
    .or(z.literal(""))
    .optional()
    .transform((value) => value || "name_asc"),
});

export type InventoryListQueryInput = z.input<typeof inventoryListQuerySchema>;
export type InventoryListQuery = z.output<typeof inventoryListQuerySchema>;

/** GET /inventory/movements query string (`from`/`to` are business-time-zone dates, inclusive). */
export const inventoryMovementsQuerySchema = paginationQuerySchema
  .extend({
    variantId: optionalIdFilter,
    productId: optionalIdFilter,
    orderId: optionalIdFilter,
    type: z
      .enum(InventoryMovementType, { error: "Unknown movement type." })
      .or(z.literal(""))
      .optional()
      .transform((value) => value || undefined),
    from: optionalDateFilter,
    to: optionalDateFilter,
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    error: "The end date must be on or after the start date.",
    path: ["to"],
  });

export type InventoryMovementsQueryInput = z.input<typeof inventoryMovementsQuerySchema>;
export type InventoryMovementsQuery = z.output<typeof inventoryMovementsQuerySchema>;
