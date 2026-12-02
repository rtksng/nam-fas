/**
 * Inventory rules (pure, client-safe): stock levels, low-stock thresholds, valuation and admin
 * adjustment planning. The server repeats every check under a row lock (inventory.core.ts) and the
 * database CHECK constraints are the last line of defence; these helpers let the UI preview the
 * same outcome before submitting. See docs/lifecycles.md §2.
 */
import { QUANTITY_LIMITS } from "@/config/constants";
import type { InventoryMovementType } from "@/generated/prisma/enums";

export const STOCK_ADJUSTMENT_KINDS = ["replenish", "adjust", "damage", "write_off_damaged", "reconcile"] as const;
export type StockAdjustmentKind = (typeof STOCK_ADJUSTMENT_KINDS)[number];

/** Largest quantity (or |delta|) of a single replenish / adjust / damage / write-off. */
export const MAX_ADJUSTMENT_QUANTITY = QUANTITY_LIMITS.maxStockAdjustment;
/** Largest physical count accepted by a reconciliation. */
export const MAX_COUNTED_QUANTITY = 1_000_000;
/** Largest per-variant low-stock threshold. */
export const MAX_LOW_STOCK_THRESHOLD = 100_000;
/** Upper bound of a stock bucket (PostgreSQL INTEGER). */
export const MAX_STOCK_UNITS = 2_147_483_647;

/** Admin adjustment request (same shape as the validated `stockAdjustmentSchema` output). */
export type StockAdjustmentRequest =
  | { kind: "replenish"; quantity: number; reason?: string | null }
  | { kind: "adjust"; delta: number; reason: string }
  | { kind: "damage"; quantity: number; reason: string }
  | { kind: "write_off_damaged"; quantity: number; reason: string }
  | { kind: "reconcile"; countedQuantity: number; reason: string };

export interface StockBalances {
  /** Sellable units on hand (includes reserved units, excludes damaged units). */
  physical: number;
  reserved: number;
  /** physical − reserved */
  available: number;
  /** Units on hand that must never be sold. */
  damaged: number;
}

export type AdjustmentMovementType = Extract<
  InventoryMovementType,
  "REPLENISHMENT" | "MANUAL_ADJUSTMENT" | "DAMAGED" | "RECONCILIATION"
>;

export interface StockAdjustmentPlan {
  kind: StockAdjustmentKind;
  /** Ledger entry the adjustment writes, or null when a physical count matches the recorded stock. */
  movementType: AdjustmentMovementType | null;
  /** Units moved (0 when a count matches). */
  quantity: number;
  stockDelta: number;
  damagedDelta: number;
  before: StockBalances;
  after: StockBalances;
}

export type StockAdjustmentProblem =
  "insufficient_available" | "insufficient_damaged" | "below_reserved" | "invalid_quantity" | "too_large";

export type StockAdjustmentCheck =
  | { ok: true; plan: StockAdjustmentPlan }
  | {
      ok: false;
      problem: StockAdjustmentProblem;
      /** Plain-language explanation for the shop owner. */
      message: string;
      /** Units the adjustment needs (for reconciliation: the reserved units that must remain). */
      requested: number;
      /** Units that can be used (for reconciliation: the counted quantity). */
      available: number;
    };

/** Only these adjustments are allowed for archived products/variants (counting and disposing stock). */
export const ARCHIVED_ALLOWED_ADJUSTMENTS: readonly StockAdjustmentKind[] = ["reconcile", "write_off_damaged"];

/** Whether an adjustment kind may be applied to an archived product or variant. */
export function isAdjustmentAllowedWhenArchived(kind: StockAdjustmentKind): boolean {
  return ARCHIVED_ALLOWED_ADJUSTMENTS.includes(kind);
}

/** The variant's own threshold, or the business default when it has none. */
export function effectiveLowStockThreshold(threshold: number | null | undefined, defaultThreshold: number): number {
  return threshold ?? defaultThreshold;
}

/** Low stock: some units are still available, but no more than the effective threshold. */
export function isLowStock(available: number, effectiveThreshold: number): boolean {
  return available > 0 && available <= effectiveThreshold;
}

/** Out of stock: nothing left to sell (all physical units, if any, are reserved). */
export function isOutOfStock(available: number): boolean {
  return available <= 0;
}

export type StockLevel = "in_stock" | "low_stock" | "out_of_stock";

/** Stock level badge for a variant. */
export function stockLevel(available: number, effectiveThreshold: number): StockLevel {
  if (isOutOfStock(available)) return "out_of_stock";
  return isLowStock(available, effectiveThreshold) ? "low_stock" : "in_stock";
}

/** Inventory value of sellable stock in paise: physical units × effective unit cost. */
export function stockValuation(physical: number, unitCost: number): number {
  return physical * unitCost;
}

function isPositiveQuantity(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function shortageMessage(action: string, available: number, reserved: number): string {
  const held = reserved > 0 ? ` ${reserved} unit(s) are reserved for confirmed orders.` : "";
  if (available <= 0) return `No units are available to ${action}.${held}`;
  return `Only ${available} unit(s) are available to ${action}.${held}`;
}

function invalidQuantity(message: string): StockAdjustmentCheck {
  return { ok: false, problem: "invalid_quantity", message, requested: 0, available: 0 };
}

/**
 * Validates an admin adjustment against the current balances and computes the resulting balances.
 * Mirrors `applyStockAdjustment` in inventory.core.ts:
 * - replenish: physical +q (REPLENISHMENT)
 * - adjust: physical ±d, never below the reserved units (MANUAL_ADJUSTMENT)
 * - damage: physical −q, damaged +q, only from available units (DAMAGED)
 * - write_off_damaged: damaged −q (MANUAL_ADJUSTMENT)
 * - reconcile: physical := counted, which must cover the reserved units (RECONCILIATION; no movement when equal)
 */
export function planStockAdjustment(balances: StockBalances, adjustment: StockAdjustmentRequest): StockAdjustmentCheck {
  const before: StockBalances = {
    physical: balances.physical,
    reserved: balances.reserved,
    available: balances.physical - balances.reserved,
    damaged: balances.damaged,
  };

  const build = (
    movementType: AdjustmentMovementType | null,
    quantity: number,
    stockDelta: number,
    damagedDelta: number,
  ): StockAdjustmentCheck => {
    const physical = before.physical + stockDelta;
    const damaged = before.damaged + damagedDelta;
    if (physical > MAX_STOCK_UNITS || damaged > MAX_STOCK_UNITS) {
      return {
        ok: false,
        problem: "too_large",
        message: "The resulting stock quantity is too large.",
        requested: quantity,
        available: Math.max(0, before.available),
      };
    }
    const after: StockBalances = {
      physical,
      reserved: before.reserved,
      available: physical - before.reserved,
      damaged,
    };
    return {
      ok: true,
      plan: { kind: adjustment.kind, movementType, quantity, stockDelta, damagedDelta, before, after },
    };
  };

  switch (adjustment.kind) {
    case "replenish": {
      if (!isPositiveQuantity(adjustment.quantity)) return invalidQuantity("Quantity must be a positive whole number.");
      return build("REPLENISHMENT", adjustment.quantity, adjustment.quantity, 0);
    }
    case "adjust": {
      const { delta } = adjustment;
      if (!Number.isSafeInteger(delta) || delta === 0)
        return invalidQuantity("The adjustment must be a non-zero whole number.");
      if (delta < 0 && -delta > before.available) {
        return {
          ok: false,
          problem: "insufficient_available",
          message: shortageMessage("remove", before.available, before.reserved),
          requested: -delta,
          available: Math.max(0, before.available),
        };
      }
      return build("MANUAL_ADJUSTMENT", Math.abs(delta), delta, 0);
    }
    case "damage": {
      const { quantity } = adjustment;
      if (!isPositiveQuantity(quantity)) return invalidQuantity("Quantity must be a positive whole number.");
      if (quantity > before.available) {
        return {
          ok: false,
          problem: "insufficient_available",
          message: shortageMessage("mark as damaged", before.available, before.reserved),
          requested: quantity,
          available: Math.max(0, before.available),
        };
      }
      return build("DAMAGED", quantity, -quantity, quantity);
    }
    case "write_off_damaged": {
      const { quantity } = adjustment;
      if (!isPositiveQuantity(quantity)) return invalidQuantity("Quantity must be a positive whole number.");
      if (quantity > before.damaged) {
        return {
          ok: false,
          problem: "insufficient_damaged",
          message:
            before.damaged > 0
              ? `Only ${before.damaged} damaged unit(s) are recorded for this item.`
              : "No damaged units are recorded for this item.",
          requested: quantity,
          available: before.damaged,
        };
      }
      return build("MANUAL_ADJUSTMENT", quantity, 0, -quantity);
    }
    case "reconcile": {
      const { countedQuantity } = adjustment;
      if (!Number.isSafeInteger(countedQuantity) || countedQuantity < 0) {
        return invalidQuantity("The counted quantity must be zero or a positive whole number.");
      }
      if (countedQuantity < before.reserved) {
        return {
          ok: false,
          problem: "below_reserved",
          message: `The counted quantity (${countedQuantity}) is below the ${before.reserved} unit(s) reserved for confirmed orders. Cancel or ship those orders first.`,
          requested: before.reserved,
          available: countedQuantity,
        };
      }
      const delta = countedQuantity - before.physical;
      return build(delta === 0 ? null : "RECONCILIATION", Math.abs(delta), delta, 0);
    }
  }
}

export const STOCK_ADJUSTMENT_LABELS: Record<StockAdjustmentKind, string> = {
  replenish: "Replenish stock",
  adjust: "Manual adjustment",
  damage: "Mark as damaged",
  write_off_damaged: "Write off damaged",
  reconcile: "Physical count",
};

export const MOVEMENT_TYPE_LABELS: Record<InventoryMovementType, string> = {
  OPENING_STOCK: "Opening stock",
  REPLENISHMENT: "Replenishment",
  ORDER_RESERVATION: "Order reservation",
  RESERVATION_RELEASE: "Reservation release",
  ORDER_SHIPMENT: "Order shipment",
  CUSTOMER_RETURN: "Customer return",
  RETURN_TO_ORIGIN: "Return to origin",
  DAMAGED: "Damaged",
  MANUAL_ADJUSTMENT: "Manual adjustment",
  RECONCILIATION: "Stock count",
};
