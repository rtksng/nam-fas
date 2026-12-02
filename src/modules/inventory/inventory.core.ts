import "server-only";

import { Prisma, type InventoryMovementType } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { BusinessRuleError, InsufficientStockError, NotFoundError, type StockShortage } from "@/lib/errors";

/**
 * Inventory core: every stock change in the system goes through `applyMovement`, which
 *   1. locks the inventory row (SELECT … FOR UPDATE; multiple rows are locked in variant-id order),
 *   2. skips the change if its `referenceKey` was already applied (idempotent business events),
 *   3. validates the resulting balances (no negative buckets, reserved ≤ physical),
 *   4. updates the row and appends exactly one immutable movement with before/after balances.
 * All functions here take a transaction client and must run inside the caller's transaction.
 * See docs/lifecycles.md §2.
 */

export interface InventoryBalances {
  physical: number;
  reserved: number;
  available: number;
  damaged: number;
}

export interface LockedInventoryRow extends InventoryBalances {
  id: string;
  productId: string;
  variantId: string;
}

interface RawInventoryRow {
  id: string;
  product_id: string;
  variant_id: string;
  physical_quantity: number;
  reserved_quantity: number;
  available_quantity: number;
  damaged_quantity: number;
}

/** Locks the inventory rows of the given variants, in a deterministic order (deadlock-safe). */
export async function lockInventoryRows(tx: Tx, variantIds: string[]): Promise<Map<string, LockedInventoryRow>> {
  const unique = [...new Set(variantIds)].sort();
  const result = new Map<string, LockedInventoryRow>();
  if (unique.length === 0) return result;
  const rows = await tx.$queryRaw<RawInventoryRow[]>`
    SELECT id, product_id, variant_id, physical_quantity, reserved_quantity, available_quantity, damaged_quantity
    FROM inventory
    WHERE variant_id IN (${Prisma.join(unique.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY variant_id
    FOR UPDATE`;
  for (const row of rows) {
    result.set(row.variant_id, {
      id: row.id,
      productId: row.product_id,
      variantId: row.variant_id,
      physical: Number(row.physical_quantity),
      reserved: Number(row.reserved_quantity),
      available: Number(row.available_quantity),
      damaged: Number(row.damaged_quantity),
    });
  }
  return result;
}

export interface MovementInput {
  variantId: string;
  type: InventoryMovementType;
  /** Units involved (> 0). */
  quantity: number;
  stockDelta: number;
  reservedDelta: number;
  damagedDelta: number;
  reason?: string | null;
  orderId?: string | null;
  orderItemId?: string | null;
  /** Deterministic key for business events; a key that was already applied is skipped. */
  referenceKey?: string | null;
  adminId?: string | null;
}

export interface MovementResult {
  /** False when the referenceKey had already been applied (no change made). */
  applied: boolean;
  movementId: string;
  before: InventoryBalances;
  after: InventoryBalances;
}

function balancesOf(row: LockedInventoryRow): InventoryBalances {
  return { physical: row.physical, reserved: row.reserved, available: row.available, damaged: row.damaged };
}

/**
 * Applies one movement. Pass `locked` (from lockInventoryRows) when processing several movements in
 * one transaction; it is updated in place so later movements see the new balances.
 */
export async function applyMovement(
  tx: Tx,
  input: MovementInput,
  locked?: LockedInventoryRow,
): Promise<MovementResult> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
    throw new BusinessRuleError("Quantity must be a positive whole number.");
  }
  const row = locked ?? (await lockInventoryRows(tx, [input.variantId])).get(input.variantId);
  if (!row) throw new NotFoundError("Inventory record");

  if (input.referenceKey) {
    const existing = await tx.inventoryMovement.findUnique({
      where: { referenceKey: input.referenceKey },
      select: { id: true },
    });
    if (existing) {
      const balances = balancesOf(row);
      return { applied: false, movementId: existing.id, before: balances, after: balances };
    }
  }

  const before = balancesOf(row);
  const physical = row.physical + input.stockDelta;
  const reserved = row.reserved + input.reservedDelta;
  const damaged = row.damaged + input.damagedDelta;

  if (physical < 0 || reserved < 0 || damaged < 0 || reserved > physical) {
    const shortage: StockShortage = {
      variantId: input.variantId,
      requested: input.quantity,
      available: input.damagedDelta < 0 && input.stockDelta === 0 ? row.damaged : row.available,
    };
    if (damaged < 0) {
      throw new InsufficientStockError([shortage], `Only ${row.damaged} damaged unit(s) are recorded for this item.`);
    }
    if (reserved > physical && input.stockDelta < 0 && input.reservedDelta === 0) {
      throw new InsufficientStockError(
        [shortage],
        `Only ${row.available} unit(s) are available; ${row.reserved} unit(s) are reserved for confirmed orders.`,
      );
    }
    throw new InsufficientStockError([shortage]);
  }

  const after: InventoryBalances = { physical, reserved, available: physical - reserved, damaged };

  await tx.inventory.update({
    where: { id: row.id },
    data: {
      physicalQuantity: after.physical,
      reservedQuantity: after.reserved,
      availableQuantity: after.available,
      damagedQuantity: after.damaged,
    },
  });

  const movement = await tx.inventoryMovement.create({
    data: {
      inventoryId: row.id,
      productId: row.productId,
      variantId: row.variantId,
      type: input.type,
      quantity: input.quantity,
      stockDelta: input.stockDelta,
      stockBefore: before.physical,
      stockAfter: after.physical,
      reservedDelta: input.reservedDelta,
      reservedBefore: before.reserved,
      reservedAfter: after.reserved,
      damagedDelta: input.damagedDelta,
      damagedBefore: before.damaged,
      damagedAfter: after.damaged,
      reason: input.reason ?? null,
      orderId: input.orderId ?? null,
      orderItemId: input.orderItemId ?? null,
      referenceKey: input.referenceKey ?? null,
      adminId: input.adminId ?? null,
    },
    select: { id: true },
  });

  row.physical = after.physical;
  row.reserved = after.reserved;
  row.available = after.available;
  row.damaged = after.damaged;

  return { applied: true, movementId: movement.id, before, after };
}

// ───────────── Product / variant creation ─────────────

export async function createInventoryForVariant(
  tx: Tx,
  input: {
    productId: string;
    variantId: string;
    openingStock?: number;
    lowStockThreshold?: number | null;
    adminId?: string | null;
  },
): Promise<void> {
  const inventory = await tx.inventory.create({
    data: {
      productId: input.productId,
      variantId: input.variantId,
      lowStockThreshold: input.lowStockThreshold ?? null,
    },
    select: { id: true },
  });
  const opening = input.openingStock ?? 0;
  if (opening > 0) {
    await applyMovement(
      tx,
      {
        variantId: input.variantId,
        type: "OPENING_STOCK",
        quantity: opening,
        stockDelta: opening,
        reservedDelta: 0,
        damagedDelta: 0,
        reason: "Opening stock",
        adminId: input.adminId,
      },
      {
        id: inventory.id,
        productId: input.productId,
        variantId: input.variantId,
        physical: 0,
        reserved: 0,
        available: 0,
        damaged: 0,
      },
    );
  }
}

// ───────────── Order integration ─────────────

export interface OrderStockLine {
  orderItemId: string;
  variantId: string;
  quantity: number;
  /** For error messages. */
  sku?: string;
  name?: string;
}

export const stockKeys = {
  reserve: (orderItemId: string) => `order-item:${orderItemId}:reserve`,
  release: (orderItemId: string) => `order-item:${orderItemId}:release`,
  ship: (orderItemId: string) => `order-item:${orderItemId}:ship`,
  returnReceive: (returnItemId: string) => `return-item:${returnItemId}:receive`,
};

/** Which order-stock events already happened for each order item. */
export async function getOrderStockState(
  tx: Tx,
  orderItemIds: string[],
): Promise<Map<string, { reserved: boolean; released: boolean; shipped: boolean }>> {
  const keys = orderItemIds.flatMap((id) => [stockKeys.reserve(id), stockKeys.release(id), stockKeys.ship(id)]);
  const existing = keys.length
    ? await tx.inventoryMovement.findMany({ where: { referenceKey: { in: keys } }, select: { referenceKey: true } })
    : [];
  const present = new Set(existing.map((movement) => movement.referenceKey));
  return new Map(
    orderItemIds.map((id) => [
      id,
      {
        reserved: present.has(stockKeys.reserve(id)),
        released: present.has(stockKeys.release(id)),
        shipped: present.has(stockKeys.ship(id)),
      },
    ]),
  );
}

/**
 * Reserves stock for every line of a confirmed order. All-or-nothing: if any line lacks available
 * stock, nothing is reserved and InsufficientStockError lists every shortage.
 */
export async function reserveForOrder(
  tx: Tx,
  input: { orderId: string; lines: OrderStockLine[]; adminId?: string | null },
): Promise<void> {
  const rows = await lockInventoryRows(
    tx,
    input.lines.map((line) => line.variantId),
  );
  const state = await getOrderStockState(
    tx,
    input.lines.map((line) => line.orderItemId),
  );

  const shortages: StockShortage[] = [];
  const pendingByVariant = new Map<string, number>();
  for (const line of input.lines) {
    if (state.get(line.orderItemId)?.reserved) continue;
    const row = rows.get(line.variantId);
    const alreadyClaimed = pendingByVariant.get(line.variantId) ?? 0;
    const available = (row?.available ?? 0) - alreadyClaimed;
    if (!row || available < line.quantity) {
      shortages.push({
        variantId: line.variantId,
        sku: line.sku,
        name: line.name,
        requested: line.quantity,
        available: Math.max(0, available),
      });
    }
    pendingByVariant.set(line.variantId, alreadyClaimed + line.quantity);
  }
  if (shortages.length > 0) throw new InsufficientStockError(shortages);

  for (const line of input.lines) {
    if (state.get(line.orderItemId)?.reserved) continue;
    await applyMovement(
      tx,
      {
        variantId: line.variantId,
        type: "ORDER_RESERVATION",
        quantity: line.quantity,
        stockDelta: 0,
        reservedDelta: line.quantity,
        damagedDelta: 0,
        orderId: input.orderId,
        orderItemId: line.orderItemId,
        referenceKey: stockKeys.reserve(line.orderItemId),
        adminId: input.adminId,
      },
      rows.get(line.variantId),
    );
  }
}

/** Releases reservations of an unshipped order (cancellation). Lines that were never reserved are skipped. */
export async function releaseOrderReservation(
  tx: Tx,
  input: { orderId: string; lines: OrderStockLine[]; adminId?: string | null; reason?: string },
): Promise<void> {
  const rows = await lockInventoryRows(
    tx,
    input.lines.map((line) => line.variantId),
  );
  const state = await getOrderStockState(
    tx,
    input.lines.map((line) => line.orderItemId),
  );
  for (const line of input.lines) {
    const itemState = state.get(line.orderItemId);
    if (!itemState?.reserved || itemState.released) continue;
    if (itemState.shipped) throw new BusinessRuleError("Stock for this order was already handed over to the courier.");
    await applyMovement(
      tx,
      {
        variantId: line.variantId,
        type: "RESERVATION_RELEASE",
        quantity: line.quantity,
        stockDelta: 0,
        reservedDelta: -line.quantity,
        damagedDelta: 0,
        reason: input.reason ?? "Order cancelled",
        orderId: input.orderId,
        orderItemId: line.orderItemId,
        referenceKey: stockKeys.release(line.orderItemId),
        adminId: input.adminId,
      },
      rows.get(line.variantId),
    );
  }
}

/**
 * Parcel handed over to the courier/customer: deducts physical stock and consumes the reservation.
 * Idempotent per order item (reference key), so repeated webhooks never deduct twice.
 */
export async function shipOrderItems(
  tx: Tx,
  input: { orderId: string; lines: OrderStockLine[]; adminId?: string | null },
): Promise<void> {
  const rows = await lockInventoryRows(
    tx,
    input.lines.map((line) => line.variantId),
  );
  const state = await getOrderStockState(
    tx,
    input.lines.map((line) => line.orderItemId),
  );
  for (const line of input.lines) {
    const itemState = state.get(line.orderItemId);
    if (itemState?.shipped) continue;
    if (!itemState?.reserved || itemState.released) {
      throw new BusinessRuleError("Stock for this order is not reserved; confirm the order before shipping.");
    }
    await applyMovement(
      tx,
      {
        variantId: line.variantId,
        type: "ORDER_SHIPMENT",
        quantity: line.quantity,
        stockDelta: -line.quantity,
        reservedDelta: -line.quantity,
        damagedDelta: 0,
        orderId: input.orderId,
        orderItemId: line.orderItemId,
        referenceKey: stockKeys.ship(line.orderItemId),
        adminId: input.adminId,
      },
      rows.get(line.variantId),
    );
  }
}

/** Restores inspected returned units: good units back to sellable stock, damaged units to damaged. */
export async function restockReturnItem(
  tx: Tx,
  input: {
    orderId: string;
    orderItemId: string;
    returnItemId: string;
    variantId: string;
    type: "CUSTOMER_RETURN" | "RETURN_TO_ORIGIN";
    restocked: number;
    damaged: number;
    reason?: string;
    adminId?: string | null;
  },
): Promise<MovementResult | null> {
  const total = input.restocked + input.damaged;
  if (input.restocked < 0 || input.damaged < 0) throw new BusinessRuleError("Returned quantities cannot be negative.");
  if (total === 0) return null;
  return applyMovement(tx, {
    variantId: input.variantId,
    type: input.type,
    quantity: total,
    stockDelta: input.restocked,
    reservedDelta: 0,
    damagedDelta: input.damaged,
    reason: input.reason ?? null,
    orderId: input.orderId,
    orderItemId: input.orderItemId,
    referenceKey: stockKeys.returnReceive(input.returnItemId),
    adminId: input.adminId,
  });
}

// ───────────── Admin adjustments ─────────────

export type StockAdjustment =
  | { kind: "replenish"; quantity: number; reason?: string | null }
  | { kind: "adjust"; delta: number; reason: string }
  | { kind: "damage"; quantity: number; reason: string }
  | { kind: "write_off_damaged"; quantity: number; reason: string }
  | { kind: "reconcile"; countedQuantity: number; reason: string };

/**
 * Applies an admin stock adjustment. Returns null when a reconciliation count matches the current
 * physical stock (only `last_counted_at` is updated; no movement is written).
 */
export async function applyStockAdjustment(
  tx: Tx,
  variantId: string,
  adjustment: StockAdjustment,
  adminId: string | null,
): Promise<MovementResult | null> {
  const row = (await lockInventoryRows(tx, [variantId])).get(variantId);
  if (!row) throw new NotFoundError("Inventory record");

  const base = { variantId, adminId, reason: adjustment.reason ?? null };
  switch (adjustment.kind) {
    case "replenish":
      return applyMovement(
        tx,
        {
          ...base,
          type: "REPLENISHMENT",
          quantity: adjustment.quantity,
          stockDelta: adjustment.quantity,
          reservedDelta: 0,
          damagedDelta: 0,
        },
        row,
      );
    case "adjust":
      if (adjustment.delta === 0) throw new BusinessRuleError("The adjustment must change the stock.");
      return applyMovement(
        tx,
        {
          ...base,
          type: "MANUAL_ADJUSTMENT",
          quantity: Math.abs(adjustment.delta),
          stockDelta: adjustment.delta,
          reservedDelta: 0,
          damagedDelta: 0,
        },
        row,
      );
    case "damage":
      return applyMovement(
        tx,
        {
          ...base,
          type: "DAMAGED",
          quantity: adjustment.quantity,
          stockDelta: -adjustment.quantity,
          reservedDelta: 0,
          damagedDelta: adjustment.quantity,
        },
        row,
      );
    case "write_off_damaged":
      return applyMovement(
        tx,
        {
          ...base,
          type: "MANUAL_ADJUSTMENT",
          quantity: adjustment.quantity,
          stockDelta: 0,
          reservedDelta: 0,
          damagedDelta: -adjustment.quantity,
        },
        row,
      );
    case "reconcile": {
      if (adjustment.countedQuantity < row.reserved) {
        throw new BusinessRuleError(
          `The counted quantity cannot be below the ${row.reserved} unit(s) reserved for confirmed orders. Cancel or ship those orders first.`,
        );
      }
      const delta = adjustment.countedQuantity - row.physical;
      await tx.inventory.update({ where: { id: row.id }, data: { lastCountedAt: new Date() } });
      if (delta === 0) return null;
      return applyMovement(
        tx,
        {
          ...base,
          type: "RECONCILIATION",
          quantity: Math.abs(delta),
          stockDelta: delta,
          reservedDelta: 0,
          damagedDelta: 0,
        },
        row,
      );
    }
  }
}
