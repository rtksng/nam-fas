import { describe, expect, it } from "vitest";

import {
  inventoryListQuerySchema,
  inventoryMovementsQuerySchema,
  inventoryVariantParamsSchema,
  lowStockThresholdSchema,
  stockAdjustmentSchema,
} from "@/modules/inventory/inventory.schemas";

const VALID_ID = "019ac1f2-7a3b-7c4d-8e5f-0123456789ab";

function issues(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return (result.error?.issues ?? []).map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

describe("stockAdjustmentSchema", () => {
  it("accepts a replenishment with or without a reason", () => {
    expect(stockAdjustmentSchema.parse({ kind: "replenish", quantity: 5 })).toEqual({ kind: "replenish", quantity: 5 });
    expect(stockAdjustmentSchema.parse({ kind: "replenish", quantity: 5, reason: "  New stock  " })).toEqual({
      kind: "replenish",
      quantity: 5,
      reason: "New stock",
    });
    expect(stockAdjustmentSchema.parse({ kind: "replenish", quantity: 5, reason: "   " }).reason).toBeUndefined();
    expect(stockAdjustmentSchema.parse({ kind: "replenish", quantity: 5, reason: null }).reason).toBeUndefined();
  });

  it("bounds quantities to whole numbers between 1 and 100000", () => {
    expect(stockAdjustmentSchema.safeParse({ kind: "replenish", quantity: 100_000 }).success).toBe(true);
    for (const quantity of [0, -1, 100_001, 1.5, "5", null]) {
      expect(stockAdjustmentSchema.safeParse({ kind: "replenish", quantity }).success).toBe(false);
      expect(stockAdjustmentSchema.safeParse({ kind: "damage", quantity, reason: "Torn pallu" }).success).toBe(false);
      expect(stockAdjustmentSchema.safeParse({ kind: "write_off_damaged", quantity, reason: "Disposed" }).success).toBe(
        false,
      );
    }
  });

  it("requires a non-zero delta and a reason for manual adjustments", () => {
    expect(stockAdjustmentSchema.parse({ kind: "adjust", delta: -100_000, reason: "Audit" })).toEqual({
      kind: "adjust",
      delta: -100_000,
      reason: "Audit",
    });
    expect(stockAdjustmentSchema.safeParse({ kind: "adjust", delta: 100_000, reason: "Audit" }).success).toBe(true);
    const zero = stockAdjustmentSchema.safeParse({ kind: "adjust", delta: 0, reason: "Audit" });
    expect(issues(zero)).toEqual([{ path: "delta", message: "The adjustment cannot be zero." }]);
    expect(stockAdjustmentSchema.safeParse({ kind: "adjust", delta: -100_001, reason: "Audit" }).success).toBe(false);
    expect(stockAdjustmentSchema.safeParse({ kind: "adjust", delta: 2.5, reason: "Audit" }).success).toBe(false);
    expect(issues(stockAdjustmentSchema.safeParse({ kind: "adjust", delta: 2 }))).toEqual([
      { path: "reason", message: "A reason is required." },
    ]);
  });

  it("requires a 3-500 character reason for damage, write-off and reconciliation", () => {
    for (const base of [
      { kind: "damage", quantity: 1 },
      { kind: "write_off_damaged", quantity: 1 },
      { kind: "reconcile", countedQuantity: 4 },
    ]) {
      expect(stockAdjustmentSchema.safeParse(base).success).toBe(false);
      expect(stockAdjustmentSchema.safeParse({ ...base, reason: " ab " }).success).toBe(false);
      expect(stockAdjustmentSchema.safeParse({ ...base, reason: "x".repeat(501) }).success).toBe(false);
      expect(stockAdjustmentSchema.safeParse({ ...base, reason: "x".repeat(500) }).success).toBe(true);
      expect(stockAdjustmentSchema.parse({ ...base, reason: "  Torn  " }).reason).toBe("Torn");
    }
  });

  it("accepts counts from 0 to 1000000", () => {
    expect(stockAdjustmentSchema.safeParse({ kind: "reconcile", countedQuantity: 0, reason: "Count" }).success).toBe(
      true,
    );
    expect(
      stockAdjustmentSchema.safeParse({ kind: "reconcile", countedQuantity: 1_000_000, reason: "Count" }).success,
    ).toBe(true);
    expect(stockAdjustmentSchema.safeParse({ kind: "reconcile", countedQuantity: -1, reason: "Count" }).success).toBe(
      false,
    );
    expect(
      stockAdjustmentSchema.safeParse({ kind: "reconcile", countedQuantity: 1_000_001, reason: "Count" }).success,
    ).toBe(false);
  });

  it("rejects unknown kinds and strips fields of other kinds", () => {
    expect(stockAdjustmentSchema.safeParse({ kind: "steal", quantity: 1 }).success).toBe(false);
    expect(stockAdjustmentSchema.safeParse({ quantity: 1 }).success).toBe(false);
    expect(stockAdjustmentSchema.parse({ kind: "replenish", quantity: 2, delta: -50, countedQuantity: 0 })).toEqual({
      kind: "replenish",
      quantity: 2,
    });
  });
});

describe("lowStockThresholdSchema", () => {
  it("accepts whole numbers from 0 to 100000 or null", () => {
    expect(lowStockThresholdSchema.parse({ lowStockThreshold: null })).toEqual({ lowStockThreshold: null });
    expect(lowStockThresholdSchema.parse({ lowStockThreshold: 0 })).toEqual({ lowStockThreshold: 0 });
    expect(lowStockThresholdSchema.parse({ lowStockThreshold: 100_000 })).toEqual({ lowStockThreshold: 100_000 });
    for (const lowStockThreshold of [-1, 100_001, 2.5, "5", undefined]) {
      expect(lowStockThresholdSchema.safeParse({ lowStockThreshold }).success).toBe(false);
    }
    expect(lowStockThresholdSchema.safeParse({}).success).toBe(false);
  });
});

describe("inventoryVariantParamsSchema", () => {
  it("requires a UUID variant id", () => {
    expect(inventoryVariantParamsSchema.parse({ variantId: VALID_ID })).toEqual({ variantId: VALID_ID });
    expect(inventoryVariantParamsSchema.safeParse({ variantId: "summary" }).success).toBe(false);
  });
});

describe("inventoryListQuerySchema", () => {
  it("applies defaults", () => {
    expect(inventoryListQuerySchema.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      search: undefined,
      categoryId: undefined,
      stock: "all",
      includeArchived: false,
      sort: "name_asc",
    });
  });

  it("parses query-string values and treats blank values as absent", () => {
    expect(
      inventoryListQuerySchema.parse({
        page: "3",
        pageSize: "50",
        search: "  silk ",
        categoryId: VALID_ID,
        stock: "low_stock",
        includeArchived: "true",
        sort: "available_asc",
      }),
    ).toEqual({
      page: 3,
      pageSize: 50,
      search: "silk",
      categoryId: VALID_ID,
      stock: "low_stock",
      includeArchived: true,
      sort: "available_asc",
    });
    expect(
      inventoryListQuerySchema.parse({ search: "  ", categoryId: "", stock: "", includeArchived: "", sort: "" }),
    ).toMatchObject({
      search: undefined,
      categoryId: undefined,
      stock: "all",
      includeArchived: false,
      sort: "name_asc",
    });
    expect(inventoryListQuerySchema.parse({ includeArchived: "1" }).includeArchived).toBe(true);
    expect(inventoryListQuerySchema.parse({ includeArchived: "false" }).includeArchived).toBe(false);
  });

  it("rejects unknown filters, sorts and out-of-range pages", () => {
    expect(inventoryListQuerySchema.safeParse({ stock: "plenty" }).success).toBe(false);
    expect(inventoryListQuerySchema.safeParse({ sort: "price_desc" }).success).toBe(false);
    expect(inventoryListQuerySchema.safeParse({ includeArchived: "yes" }).success).toBe(false);
    expect(inventoryListQuerySchema.safeParse({ categoryId: "abc" }).success).toBe(false);
    expect(inventoryListQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(inventoryListQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});

describe("inventoryMovementsQuerySchema", () => {
  it("parses filters and the business-date range", () => {
    expect(
      inventoryMovementsQuerySchema.parse({
        variantId: VALID_ID,
        productId: "",
        orderId: VALID_ID,
        type: "REPLENISHMENT",
        from: "2026-03-01",
        to: "2026-03-01",
        page: "2",
      }),
    ).toEqual({
      page: 2,
      pageSize: 20,
      variantId: VALID_ID,
      productId: undefined,
      orderId: VALID_ID,
      type: "REPLENISHMENT",
      from: "2026-03-01",
      to: "2026-03-01",
    });
    expect(inventoryMovementsQuerySchema.parse({ type: "", from: "", to: "" })).toMatchObject({
      type: undefined,
      from: undefined,
      to: undefined,
    });
  });

  it("rejects unknown types, invalid dates and reversed ranges", () => {
    expect(inventoryMovementsQuerySchema.safeParse({ type: "THEFT" }).success).toBe(false);
    expect(inventoryMovementsQuerySchema.safeParse({ from: "2026-02-30" }).success).toBe(false);
    expect(inventoryMovementsQuerySchema.safeParse({ to: "01-03-2026" }).success).toBe(false);
    expect(issues(inventoryMovementsQuerySchema.safeParse({ from: "2026-03-02", to: "2026-03-01" }))).toEqual([
      { path: "to", message: "The end date must be on or after the start date." },
    ]);
  });
});
