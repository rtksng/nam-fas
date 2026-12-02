import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { invalidateStockQueries } from "@/app/(admin)/admin/inventory/_components/inventory-api";
import {
  adjustmentsHref,
  balancesOf,
  bucketChange,
  formatSignedUnits,
  formatUnits,
  inventoryItemName,
  movementsHref,
  pluralUnits,
  rowStockLevel,
} from "@/app/(admin)/admin/inventory/_components/inventory-format";
import { parseMovementFilters, toMovementQuery } from "@/app/(admin)/admin/inventory/_components/movement-filters";
import {
  isMovementType,
  MOVEMENT_TYPE_INFO,
  MOVEMENT_TYPE_OPTIONS,
  movementTypeLabel,
} from "@/app/(admin)/admin/inventory/_components/movement-types";
import { STOCK_BUCKETS, STOCK_TERMS } from "@/app/(admin)/admin/inventory/_components/stock-terms";
import {
  isThresholdUnchanged,
  thresholdDefaults,
  thresholdFormSchema,
  toThresholdPayload,
  validateThresholdValues,
} from "@/app/(admin)/admin/inventory/_components/threshold-model";
import { InventoryMovementType } from "@/generated/prisma/enums";
import { queryKeys } from "@/lib/query-keys";

const VARIANT_ID = "0b6f6a43-2a55-4f6e-8a1e-3a9f9c1d2e01";
const ORDER_ID = "6d1f0e0c-58d8-4d6c-9a5a-1f2e3d4c5b6a";

describe("invalidateStockQueries", () => {
  it("marks everything that shows stock numbers stale after a stock change, and nothing else", async () => {
    const client = new QueryClient();
    const stockKeys: QueryKey[] = [
      queryKeys.inventory.list({ page: 1 }),
      queryKeys.inventory.summary(),
      queryKeys.inventory.item(VARIANT_ID),
      queryKeys.inventory.movements({ variantId: VARIANT_ID }),
      queryKeys.products.list({ page: 1 }),
      queryKeys.products.detail("product-1"),
      queryKeys.products.variantSearch(""),
      queryKeys.orders.quote({ items: [{ variantId: VARIANT_ID, quantity: 1 }] }),
      queryKeys.dashboard({ from: "2026-11-01", to: "2026-11-27" }),
    ];
    const otherKeys: QueryKey[] = [
      queryKeys.orders.detail(ORDER_ID),
      queryKeys.orders.list({ page: 1 }),
      queryKeys.customers.list({ page: 1 }),
      queryKeys.settings(),
    ];
    for (const key of [...stockKeys, ...otherKeys]) client.setQueryData(key, { loaded: true });

    await invalidateStockQueries(client);

    for (const key of stockKeys) expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    for (const key of otherKeys) expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(false);
    client.clear();
  });
});

describe("inventory display helpers", () => {
  it("formats unit counts with Indian grouping and signs", () => {
    expect(formatUnits(1234567)).toBe("12,34,567");
    expect(formatSignedUnits(5)).toBe("+5");
    expect(formatSignedUnits(-1200)).toBe("−1,200");
    expect(formatSignedUnits(0)).toBe("0");
    expect(pluralUnits(1)).toBe("1 unit");
    expect(pluralUnits(3)).toBe("3 units");
  });

  it("names items and derives stock levels from the server flags", () => {
    expect(inventoryItemName({ productName: "Kanjivaram Silk", variantName: "Maroon" })).toBe(
      "Kanjivaram Silk — Maroon",
    );
    expect(inventoryItemName({ productName: "Kanjivaram Silk", variantName: null })).toBe("Kanjivaram Silk");
    expect(rowStockLevel({ isOutOfStock: true, isLowStock: false })).toBe("out_of_stock");
    expect(rowStockLevel({ isOutOfStock: false, isLowStock: true })).toBe("low_stock");
    expect(rowStockLevel({ isOutOfStock: false, isLowStock: false })).toBe("in_stock");
    expect(balancesOf({ physical: 5, reserved: 2, available: 3, damaged: 1 })).toEqual({
      physical: 5,
      reserved: 2,
      available: 3,
      damaged: 1,
    });
  });

  it("describes before → after changes", () => {
    expect(bucketChange(10, 7)).toEqual({ before: 10, after: 7, delta: -3, changed: true });
    expect(bucketChange(4, 4)).toEqual({ before: 4, after: 4, delta: 0, changed: false });
  });

  it("builds deep links between the stock pages", () => {
    expect(movementsHref()).toBe("/admin/inventory/movements");
    expect(movementsHref({ variantId: VARIANT_ID })).toBe(`/admin/inventory/movements?variantId=${VARIANT_ID}`);
    expect(movementsHref({ orderId: ORDER_ID, productId: VARIANT_ID })).toBe(
      `/admin/inventory/movements?productId=${VARIANT_ID}&orderId=${ORDER_ID}`,
    );
    expect(adjustmentsHref()).toBe("/admin/inventory/adjustments");
    expect(adjustmentsHref(VARIANT_ID)).toBe(`/admin/inventory/adjustments?variantId=${VARIANT_ID}`);
  });

  it("explains every stock bucket", () => {
    expect(STOCK_BUCKETS).toEqual(["physical", "reserved", "available", "damaged"]);
    for (const bucket of STOCK_BUCKETS) expect(STOCK_TERMS[bucket].description.length).toBeGreaterThan(20);
  });
});

describe("movement types", () => {
  it("has a plain label and explanation for every movement type", () => {
    const types = Object.values(InventoryMovementType);
    expect(Object.keys(MOVEMENT_TYPE_INFO).sort()).toEqual([...types].sort());
    for (const type of types) {
      expect(MOVEMENT_TYPE_INFO[type].label).not.toMatch(/_/);
      expect(MOVEMENT_TYPE_INFO[type].description).toBeTruthy();
    }
    expect(MOVEMENT_TYPE_OPTIONS).toHaveLength(types.length);
    expect(MOVEMENT_TYPE_OPTIONS[0]).toEqual({ value: "OPENING_STOCK", label: "Opening stock" });
  });

  it("validates and labels values from the URL", () => {
    expect(isMovementType("REPLENISHMENT")).toBe(true);
    expect(isMovementType("replenishment")).toBe(false);
    expect(isMovementType(undefined)).toBe(false);
    expect(movementTypeLabel("ORDER_SHIPMENT")).toBe("Handed over");
    expect(movementTypeLabel("SOMETHING_NEW")).toBe("Something new");
  });
});

describe("movement filters", () => {
  it("keeps valid filters and drops hand-edited values", () => {
    const { filters, rangeError } = parseMovementFilters({
      variantId: VARIANT_ID,
      productId: "not-a-uuid",
      orderId: ORDER_ID,
      type: "DAMAGED",
      from: "2026-11-01",
      to: "2026-02-30",
    });
    expect(filters).toEqual({
      variantId: VARIANT_ID,
      productId: undefined,
      orderId: ORDER_ID,
      type: "DAMAGED",
      from: "2026-11-01",
      to: undefined,
    });
    expect(rangeError).toBeNull();
    expect(parseMovementFilters({ type: "nope" }).filters.type).toBeUndefined();
  });

  it("reports an inverted date range", () => {
    expect(parseMovementFilters({ from: "2026-11-20", to: "2026-11-01" }).rangeError).toBe(
      "The start date must be on or before the end date.",
    );
    expect(parseMovementFilters({ from: "2026-11-01", to: "2026-11-01" }).rangeError).toBeNull();
  });

  it("builds the API query without empty filters", () => {
    expect(toMovementQuery({ variantId: VARIANT_ID, type: "RECONCILIATION" }, { page: 2, pageSize: 50 })).toEqual({
      page: 2,
      pageSize: 50,
      variantId: VARIANT_ID,
      type: "RECONCILIATION",
    });
  });
});

describe("low-stock alert form", () => {
  it("starts from the item's own threshold or the shop default", () => {
    expect(thresholdDefaults({ threshold: null })).toEqual({ mode: "default", value: undefined });
    expect(thresholdDefaults({ threshold: 8 })).toEqual({ mode: "custom", value: 8 });
  });

  it("sends null for the shop default and the number otherwise", () => {
    expect(toThresholdPayload({ mode: "default", value: 4 })).toEqual({ lowStockThreshold: null });
    expect(toThresholdPayload({ mode: "custom", value: 0 })).toEqual({ lowStockThreshold: 0 });
  });

  it("validates the custom number with the module schema", () => {
    expect(validateThresholdValues({ mode: "default", value: undefined })).toBeNull();
    expect(validateThresholdValues({ mode: "custom", value: 12 })).toBeNull();
    expect(validateThresholdValues({ mode: "custom", value: undefined })).toBe(
      "Enter a number of units, or use the shop default.",
    );
    expect(validateThresholdValues({ mode: "custom", value: 2.5 })).toBe("Low-stock threshold must be a whole number.");
    expect(validateThresholdValues({ mode: "custom", value: 100_001 })).toBe(
      "Low-stock threshold must be at most 100000.",
    );
    const parsed = thresholdFormSchema.safeParse({ mode: "custom", value: -1 });
    expect(parsed.success).toBe(false);
    expect(parsed.success ? null : parsed.error.issues[0]?.path).toEqual(["value"]);
  });

  it("detects when nothing changes", () => {
    expect(isThresholdUnchanged({ threshold: null }, { mode: "default", value: undefined })).toBe(true);
    expect(isThresholdUnchanged({ threshold: 5 }, { mode: "custom", value: 5 })).toBe(true);
    expect(isThresholdUnchanged({ threshold: 5 }, { mode: "default", value: 5 })).toBe(false);
  });
});
