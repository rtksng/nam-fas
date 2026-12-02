import { describe, expect, it } from "vitest";

import { InventoryMovementType } from "@/generated/prisma/enums";
import {
  effectiveLowStockThreshold,
  isAdjustmentAllowedWhenArchived,
  isLowStock,
  isOutOfStock,
  MAX_STOCK_UNITS,
  MOVEMENT_TYPE_LABELS,
  planStockAdjustment,
  STOCK_ADJUSTMENT_KINDS,
  STOCK_ADJUSTMENT_LABELS,
  type StockAdjustmentCheck,
  type StockBalances,
  stockLevel,
  stockValuation,
} from "@/modules/inventory/inventory.rules";

/** physical 10, reserved 3 (available 7), damaged 1 */
const balances: StockBalances = { physical: 10, reserved: 3, available: 7, damaged: 1 };

function expectOk(check: StockAdjustmentCheck) {
  if (!check.ok) throw new Error(`expected a valid adjustment, got ${check.problem}: ${check.message}`);
  return check.plan;
}

function expectRejected(check: StockAdjustmentCheck) {
  if (check.ok) throw new Error("expected the adjustment to be rejected");
  return check;
}

describe("low-stock rules", () => {
  it("falls back to the business default threshold only when the variant has none", () => {
    expect(effectiveLowStockThreshold(null, 5)).toBe(5);
    expect(effectiveLowStockThreshold(undefined, 5)).toBe(5);
    expect(effectiveLowStockThreshold(0, 5)).toBe(0);
    expect(effectiveLowStockThreshold(12, 5)).toBe(12);
  });

  it("treats 0 < available <= threshold as low stock and available = 0 as out of stock", () => {
    expect(isLowStock(0, 5)).toBe(false);
    expect(isLowStock(1, 5)).toBe(true);
    expect(isLowStock(5, 5)).toBe(true);
    expect(isLowStock(6, 5)).toBe(false);
    expect(isLowStock(1, 0)).toBe(false);
    expect(isOutOfStock(0)).toBe(true);
    expect(isOutOfStock(1)).toBe(false);
    expect(stockLevel(0, 5)).toBe("out_of_stock");
    expect(stockLevel(5, 5)).toBe("low_stock");
    expect(stockLevel(6, 5)).toBe("in_stock");
  });

  it("values sellable stock at the effective unit cost", () => {
    expect(stockValuation(4, 80_000)).toBe(320_000);
    expect(stockValuation(0, 80_000)).toBe(0);
  });

  it("allows only counts and damaged write-offs for archived items", () => {
    expect(STOCK_ADJUSTMENT_KINDS.filter(isAdjustmentAllowedWhenArchived)).toEqual(["write_off_damaged", "reconcile"]);
  });

  it("labels every adjustment kind and movement type", () => {
    for (const kind of STOCK_ADJUSTMENT_KINDS) expect(STOCK_ADJUSTMENT_LABELS[kind]).toBeTruthy();
    for (const type of Object.values(InventoryMovementType)) expect(MOVEMENT_TYPE_LABELS[type]).toBeTruthy();
  });
});

describe("planStockAdjustment", () => {
  it("replenishes sellable stock", () => {
    const plan = expectOk(planStockAdjustment(balances, { kind: "replenish", quantity: 5 }));
    expect(plan).toMatchObject({
      kind: "replenish",
      movementType: "REPLENISHMENT",
      quantity: 5,
      stockDelta: 5,
      damagedDelta: 0,
    });
    expect(plan.before).toEqual(balances);
    expect(plan.after).toEqual({ physical: 15, reserved: 3, available: 12, damaged: 1 });
  });

  it("applies manual adjustments in both directions but never below the reserved units", () => {
    expect(expectOk(planStockAdjustment(balances, { kind: "adjust", delta: 3, reason: "Found" }))).toMatchObject({
      movementType: "MANUAL_ADJUSTMENT",
      quantity: 3,
      stockDelta: 3,
      after: { physical: 13, available: 10 },
    });
    expect(expectOk(planStockAdjustment(balances, { kind: "adjust", delta: -7, reason: "Lost" }))).toMatchObject({
      quantity: 7,
      stockDelta: -7,
      after: { physical: 3, reserved: 3, available: 0 },
    });
    const rejected = expectRejected(planStockAdjustment(balances, { kind: "adjust", delta: -8, reason: "Lost" }));
    expect(rejected).toMatchObject({ problem: "insufficient_available", requested: 8, available: 7 });
    expect(rejected.message).toBe(
      "Only 7 unit(s) are available to remove. 3 unit(s) are reserved for confirmed orders.",
    );
  });

  it("explains an empty shelf without mentioning reservations that do not exist", () => {
    const empty: StockBalances = { physical: 0, reserved: 0, available: 0, damaged: 0 };
    expect(expectRejected(planStockAdjustment(empty, { kind: "adjust", delta: -1, reason: "Lost" })).message).toBe(
      "No units are available to remove.",
    );
  });

  it("marks only available units as damaged", () => {
    expect(expectOk(planStockAdjustment(balances, { kind: "damage", quantity: 7, reason: "Torn" }))).toMatchObject({
      movementType: "DAMAGED",
      quantity: 7,
      stockDelta: -7,
      damagedDelta: 7,
      after: { physical: 3, reserved: 3, available: 0, damaged: 8 },
    });
    expect(
      expectRejected(planStockAdjustment(balances, { kind: "damage", quantity: 8, reason: "Torn" })),
    ).toMatchObject({
      problem: "insufficient_available",
      requested: 8,
      available: 7,
    });
  });

  it("writes off no more than the recorded damaged units", () => {
    expect(
      expectOk(planStockAdjustment(balances, { kind: "write_off_damaged", quantity: 1, reason: "Disposed" })),
    ).toMatchObject({
      movementType: "MANUAL_ADJUSTMENT",
      quantity: 1,
      stockDelta: 0,
      damagedDelta: -1,
      after: { physical: 10, reserved: 3, available: 7, damaged: 0 },
    });
    const rejected = expectRejected(
      planStockAdjustment(balances, { kind: "write_off_damaged", quantity: 2, reason: "Disposed" }),
    );
    expect(rejected).toMatchObject({ problem: "insufficient_damaged", requested: 2, available: 1 });
    expect(rejected.message).toBe("Only 1 damaged unit(s) are recorded for this item.");
    const none: StockBalances = { physical: 4, reserved: 0, available: 4, damaged: 0 };
    expect(
      expectRejected(planStockAdjustment(none, { kind: "write_off_damaged", quantity: 1, reason: "Disposed" })).message,
    ).toBe("No damaged units are recorded for this item.");
  });

  it("reconciles a physical count up, down or not at all", () => {
    expect(
      expectOk(planStockAdjustment(balances, { kind: "reconcile", countedQuantity: 12, reason: "Count" })),
    ).toMatchObject({
      movementType: "RECONCILIATION",
      quantity: 2,
      stockDelta: 2,
      after: { physical: 12, available: 9 },
    });
    expect(
      expectOk(planStockAdjustment(balances, { kind: "reconcile", countedQuantity: 4, reason: "Count" })),
    ).toMatchObject({
      movementType: "RECONCILIATION",
      quantity: 6,
      stockDelta: -6,
      after: { physical: 4, available: 1 },
    });
    const matched = expectOk(
      planStockAdjustment(balances, { kind: "reconcile", countedQuantity: 10, reason: "Count" }),
    );
    expect(matched).toMatchObject({ movementType: null, quantity: 0, stockDelta: 0 });
    expect(matched.after).toEqual(matched.before);
  });

  it("rejects a count below the reserved units but accepts exactly the reserved units", () => {
    const rejected = expectRejected(
      planStockAdjustment(balances, { kind: "reconcile", countedQuantity: 2, reason: "Count" }),
    );
    expect(rejected).toMatchObject({ problem: "below_reserved", requested: 3, available: 2 });
    expect(rejected.message).toContain("reserved for confirmed orders");
    expect(
      expectOk(planStockAdjustment(balances, { kind: "reconcile", countedQuantity: 3, reason: "Count" })).after,
    ).toMatchObject({
      physical: 3,
      available: 0,
    });
  });

  it("derives available units from physical and reserved", () => {
    const inconsistent: StockBalances = { physical: 5, reserved: 2, available: 99, damaged: 0 };
    expect(
      expectRejected(planStockAdjustment(inconsistent, { kind: "damage", quantity: 4, reason: "Torn" })),
    ).toMatchObject({
      available: 3,
    });
  });

  it("rejects invalid quantities and results beyond the database range", () => {
    expect(expectRejected(planStockAdjustment(balances, { kind: "replenish", quantity: 0 })).problem).toBe(
      "invalid_quantity",
    );
    expect(expectRejected(planStockAdjustment(balances, { kind: "replenish", quantity: 1.5 })).problem).toBe(
      "invalid_quantity",
    );
    expect(expectRejected(planStockAdjustment(balances, { kind: "adjust", delta: 0, reason: "None" })).problem).toBe(
      "invalid_quantity",
    );
    expect(
      expectRejected(planStockAdjustment(balances, { kind: "reconcile", countedQuantity: -1, reason: "Count" }))
        .problem,
    ).toBe("invalid_quantity");
    const full: StockBalances = { physical: MAX_STOCK_UNITS, reserved: 0, available: MAX_STOCK_UNITS, damaged: 0 };
    expect(expectRejected(planStockAdjustment(full, { kind: "replenish", quantity: 1 })).problem).toBe("too_large");
  });
});
