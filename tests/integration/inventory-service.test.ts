import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { BusinessRuleError, InsufficientStockError, NotFoundError } from "@/lib/errors";
import { hashRequest, IdempotencyKeyReusedError } from "@/lib/idempotency";
import type { StockAdjustmentData } from "@/modules/inventory/inventory.schemas";
import {
  adjustStock,
  INVENTORY_ADJUST_IDEMPOTENCY_SCOPE,
  setLowStockThreshold,
} from "@/modules/inventory/inventory.service";

import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeOrder, makeProduct, makeVariant } from "../helpers/factories";

const SCOPE = INVENTORY_ADJUST_IDEMPOTENCY_SCOPE;

let ctx: ServiceContext;

beforeEach(async () => {
  await ensureSettings();
  ctx = await adminContext();
});

function inventoryOf(variantId: string) {
  return db.inventory.findUniqueOrThrow({ where: { variantId } });
}

function movementsOf(variantId: string) {
  return db.inventoryMovement.findMany({ where: { variantId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

/** Reserves `quantity` units of the variant through a confirmed order (real ORDER_RESERVATION movement). */
async function reserve(variantId: string, quantity: number) {
  return makeOrder({ lines: [{ variantId, quantity }], status: "CONFIRMED" });
}

function adjust(variantId: string, adjustment: StockAdjustmentData) {
  return adjustStock(variantId, adjustment, ctx, { idempotency: idempotency(SCOPE) });
}

async function archiveProduct(productId: string) {
  await db.product.update({ where: { id: productId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
}

describe("adjustStock", () => {
  it("replenishes stock and returns the updated row, the movement and an audit entry", async () => {
    const { product, variant } = await makeProduct({ stock: 4, costPrice: 80_000 });

    const result = await adjust(variant.id, { kind: "replenish", quantity: 6, reason: "New shipment from the weaver" });

    expect(result.replayed).toBe(false);
    expect(result.status).toBe(201);
    expect(result.data.countMatched).toBe(false);
    expect(result.data.note).toBeNull();
    expect(result.data.inventory).toMatchObject({
      variantId: variant.id,
      productId: product.id,
      productName: product.name,
      productCode: product.productCode,
      variantName: null,
      sku: variant.sku,
      physical: 10,
      reserved: 0,
      available: 10,
      damaged: 0,
      unitCost: 80_000,
      valuation: 800_000,
      isArchived: false,
    });
    expect(result.data.movement).toMatchObject({
      type: "REPLENISHMENT",
      quantity: 6,
      stockDelta: 6,
      stockBefore: 4,
      stockAfter: 10,
      reservedDelta: 0,
      damagedDelta: 0,
      availableBefore: 4,
      availableAfter: 10,
      reason: "New shipment from the weaver",
      orderId: null,
      orderNumber: null,
      adminId: ctx.adminId,
      actor: "admin",
      sku: variant.sku,
      variantName: null,
    });
    expect(typeof result.data.movement?.createdAt).toBe("string");

    const inventory = await inventoryOf(variant.id);
    expect(inventory).toMatchObject({
      physicalQuantity: 10,
      reservedQuantity: 0,
      availableQuantity: 10,
      damagedQuantity: 0,
    });
    expect((await movementsOf(variant.id)).map((movement) => movement.type)).toEqual([
      "OPENING_STOCK",
      "REPLENISHMENT",
    ]);

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "inventory.adjusted" } });
    expect(audit).toMatchObject({ entityType: "inventory", entityId: inventory.id, adminId: ctx.adminId });
    expect(audit.summary).toBe(`Replenished 6 unit(s) of ${variant.sku}`);
    expect(audit.changes).toMatchObject({
      kind: "replenish",
      variantId: variant.id,
      movementType: "REPLENISHMENT",
      movementId: result.data.movement?.id,
      quantity: 6,
      stockDelta: 6,
      before: { physical: 4, reserved: 0, available: 4, damaged: 0 },
      after: { physical: 10, reserved: 0, available: 10, damaged: 0 },
    });
  });

  it("applies positive and negative manual adjustments", async () => {
    const { variant } = await makeProduct({ stock: 5 });

    await adjust(variant.id, { kind: "adjust", delta: 3, reason: "Found in the back room" });
    const removal = await adjust(variant.id, { kind: "adjust", delta: -6, reason: "Miscounted at intake" });

    expect(removal.data.inventory).toMatchObject({ physical: 2, available: 2 });
    expect(removal.data.movement).toMatchObject({
      type: "MANUAL_ADJUSTMENT",
      quantity: 6,
      stockDelta: -6,
      stockBefore: 8,
      stockAfter: 2,
      damagedDelta: 0,
      reason: "Miscounted at intake",
    });
    const audit = await db.auditLog.findMany({
      where: { action: "inventory.adjusted" },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((entry) => entry.summary)).toEqual([
      `Adjusted stock of ${variant.sku} by +3 unit(s)`,
      `Adjusted stock of ${variant.sku} by -6 unit(s)`,
    ]);
    expect(audit[1]?.changes).toMatchObject({ kind: "adjust", delta: -6, quantity: 6, stockDelta: -6 });
  });

  it("never removes reserved units or drives stock negative", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    await reserve(variant.id, 3);
    const movementsBefore = await movementsOf(variant.id);

    const error = await adjust(variant.id, { kind: "adjust", delta: -3, reason: "Lost in transit" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(InsufficientStockError);
    expect(error).toMatchObject({
      status: 409,
      code: "INSUFFICIENT_STOCK",
      message: "Only 2 unit(s) are available to remove. 3 unit(s) are reserved for confirmed orders.",
      details: { shortages: [{ variantId: variant.id, sku: variant.sku, requested: 3, available: 2 }] },
    });

    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 5,
      reservedQuantity: 3,
      availableQuantity: 2,
    });
    expect(await movementsOf(variant.id)).toHaveLength(movementsBefore.length);
    expect(await db.auditLog.count({ where: { action: "inventory.adjusted" } })).toBe(0);
    expect(await db.idempotencyRecord.count()).toBe(0);

    const result = await adjust(variant.id, { kind: "adjust", delta: -2, reason: "Lost in transit" });
    expect(result.data.inventory).toMatchObject({ physical: 3, reserved: 3, available: 0, isOutOfStock: true });

    const { variant: single } = await makeProduct({ stock: 1 });
    await expect(adjust(single.id, { kind: "adjust", delta: -2, reason: "Lost" })).rejects.toMatchObject({
      code: "INSUFFICIENT_STOCK",
      message: "Only 1 unit(s) are available to remove.",
    });
  });

  it("moves sellable units to damaged and writes damaged units off", async () => {
    const { variant } = await makeProduct({ stock: 6 });

    const damaged = await adjust(variant.id, { kind: "damage", quantity: 2, reason: "Water damage" });
    expect(damaged.data.inventory).toMatchObject({ physical: 4, available: 4, damaged: 2 });
    expect(damaged.data.movement).toMatchObject({
      type: "DAMAGED",
      quantity: 2,
      stockDelta: -2,
      damagedDelta: 2,
      damagedAfter: 2,
    });

    const writtenOff = await adjust(variant.id, { kind: "write_off_damaged", quantity: 1, reason: "Disposed" });
    expect(writtenOff.data.inventory).toMatchObject({ physical: 4, available: 4, damaged: 1 });
    expect(writtenOff.data.movement).toMatchObject({
      type: "MANUAL_ADJUSTMENT",
      quantity: 1,
      stockDelta: 0,
      damagedDelta: -1,
      damagedBefore: 2,
      damagedAfter: 1,
    });

    await expect(
      adjust(variant.id, { kind: "write_off_damaged", quantity: 2, reason: "Disposed" }),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_STOCK",
      message: "Only 1 damaged unit(s) are recorded for this item.",
      details: { shortages: [{ requested: 2, available: 1 }] },
    });
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 4, damagedQuantity: 1 });
  });

  it("never marks reserved units as damaged", async () => {
    const { variant } = await makeProduct({ stock: 3 });
    await reserve(variant.id, 2);

    await expect(adjust(variant.id, { kind: "damage", quantity: 2, reason: "Torn pallu" })).rejects.toBeInstanceOf(
      InsufficientStockError,
    );
    const result = await adjust(variant.id, { kind: "damage", quantity: 1, reason: "Torn pallu" });
    expect(result.data.inventory).toMatchObject({ physical: 2, reserved: 2, available: 0, damaged: 1 });
  });

  it("reconciles a physical count and records the difference", async () => {
    const { variant } = await makeProduct({ stock: 10 });

    const down = await adjust(variant.id, { kind: "reconcile", countedQuantity: 7, reason: "Monthly count" });
    expect(down.data.countMatched).toBe(false);
    expect(down.data.movement).toMatchObject({
      type: "RECONCILIATION",
      quantity: 3,
      stockDelta: -3,
      stockBefore: 10,
      stockAfter: 7,
    });
    expect(down.data.inventory.lastCountedAt).not.toBeNull();

    const up = await adjust(variant.id, { kind: "reconcile", countedQuantity: 9, reason: "Found a box" });
    expect(up.data.movement).toMatchObject({ type: "RECONCILIATION", quantity: 2, stockDelta: 2 });
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 9, availableQuantity: 9 });

    const audit = await db.auditLog.findMany({
      where: { action: "inventory.adjusted" },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((entry) => entry.summary)).toEqual([
      `Stock count of ${variant.sku}: 7 unit(s) (-3)`,
      `Stock count of ${variant.sku}: 9 unit(s) (+2)`,
    ]);
    expect(audit[0]?.changes).toMatchObject({ kind: "reconcile", countedQuantity: 7, stockDelta: -3 });
  });

  it("records a matching count without a movement", async () => {
    const { variant } = await makeProduct({ stock: 5 });

    const result = await adjust(variant.id, { kind: "reconcile", countedQuantity: 5, reason: "Weekly count" });

    expect(result.data.countMatched).toBe(true);
    expect(result.data.movement).toBeNull();
    expect(result.data.note).toContain("matches the recorded stock");
    expect(result.data.inventory).toMatchObject({ physical: 5, available: 5 });
    expect(result.data.inventory.lastCountedAt).not.toBeNull();
    expect(await movementsOf(variant.id)).toHaveLength(1);
    expect((await inventoryOf(variant.id)).lastCountedAt).not.toBeNull();

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "inventory.adjusted" } });
    expect(audit.summary).toBe(`Stock count of ${variant.sku} matched the records (5 unit(s))`);
    expect(audit.changes).toMatchObject({
      kind: "reconcile",
      movementId: null,
      movementType: null,
      stockDelta: 0,
      before: { physical: 5 },
      after: { physical: 5 },
    });
  });

  it("rejects a count below the reserved units with INSUFFICIENT_STOCK", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    await reserve(variant.id, 3);

    const error = await adjust(variant.id, { kind: "reconcile", countedQuantity: 2, reason: "Count" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(InsufficientStockError);
    expect(error).toMatchObject({ status: 409, details: { shortages: [{ requested: 3, available: 2 }] } });
    expect((error as Error).message).toContain("reserved for confirmed orders");
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 5, lastCountedAt: null });

    const result = await adjust(variant.id, { kind: "reconcile", countedQuantity: 3, reason: "Count" });
    expect(result.data.inventory).toMatchObject({ physical: 3, reserved: 3, available: 0 });
  });

  it("allows only counts and damaged write-offs for archived products and variants", async () => {
    const { product, variant } = await makeProduct({ stock: 5 });
    await adjust(variant.id, { kind: "damage", quantity: 2, reason: "Stained" });
    await archiveProduct(product.id);

    for (const adjustment of [
      { kind: "replenish", quantity: 1 },
      { kind: "adjust", delta: 1, reason: "Found" },
      { kind: "damage", quantity: 1, reason: "Torn" },
    ] satisfies StockAdjustmentData[]) {
      const error = await adjust(variant.id, adjustment).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BusinessRuleError);
      expect(error).toMatchObject({ status: 422, message: expect.stringContaining("archived") });
    }

    const writeOff = await adjust(variant.id, { kind: "write_off_damaged", quantity: 2, reason: "Disposed" });
    expect(writeOff.data.inventory).toMatchObject({ isArchived: true, productStatus: "ARCHIVED", damaged: 0 });
    const count = await adjust(variant.id, {
      kind: "reconcile",
      countedQuantity: 0,
      reason: "Clearing archived stock",
    });
    expect(count.data.inventory).toMatchObject({ physical: 0, available: 0 });

    const { product: active } = await makeProduct({ stock: 0 });
    const red = await makeVariant(active.id, { name: "Red", stock: 4 });
    await db.productVariant.update({ where: { id: red.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    await expect(adjust(red.id, { kind: "replenish", quantity: 1 })).rejects.toBeInstanceOf(BusinessRuleError);
    const redCount = await adjust(red.id, { kind: "reconcile", countedQuantity: 3, reason: "Final count" });
    expect(redCount.data.inventory).toMatchObject({
      variantStatus: "ARCHIVED",
      isArchived: true,
      physical: 3,
      variantName: "Red",
    });
  });

  it("still adjusts inactive and draft items", async () => {
    const { variant } = await makeProduct({ stock: 1, status: "INACTIVE" });
    const result = await adjust(variant.id, { kind: "replenish", quantity: 2 });
    expect(result.data.inventory).toMatchObject({ productStatus: "INACTIVE", physical: 3 });
    expect(result.data.movement?.reason).toBeNull();
  });

  it("reports unknown or malformed variants as not found", async () => {
    await expect(adjust(randomUUID(), { kind: "replenish", quantity: 1 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(adjust("not-a-uuid", { kind: "replenish", quantity: 1 })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("adjustStock idempotency", () => {
  const path = (variantId: string) => `/api/v1/inventory/${variantId}/adjustments`;
  const requestContext = (variantId: string, key: string, body: StockAdjustmentData) => ({
    scope: SCOPE,
    key,
    requestHash: hashRequest("POST", path(variantId), { params: { variantId }, body }),
  });

  it("replays the stored result for a repeated key without moving stock twice", async () => {
    const { variant } = await makeProduct({ stock: 2 });
    const body: StockAdjustmentData = { kind: "replenish", quantity: 3, reason: "Restock" };
    const key = `key-${randomUUID()}`;

    const first = await adjustStock(variant.id, body, ctx, { idempotency: requestContext(variant.id, key, body) });
    const second = await adjustStock(variant.id, body, ctx, { idempotency: requestContext(variant.id, key, body) });

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.status).toBe(201);
    expect(second.data).toEqual(first.data);
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 5 });
    expect(await db.inventoryMovement.count({ where: { variantId: variant.id, type: "REPLENISHMENT" } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "inventory.adjusted" } })).toBe(1);
  });

  it("rejects reuse of a key for a different request", async () => {
    const { variant } = await makeProduct({ stock: 2 });
    const key = `key-${randomUUID()}`;
    const body: StockAdjustmentData = { kind: "replenish", quantity: 3 };
    const other: StockAdjustmentData = { kind: "replenish", quantity: 4 };

    await adjustStock(variant.id, body, ctx, { idempotency: requestContext(variant.id, key, body) });
    const error = await adjustStock(variant.id, other, ctx, {
      idempotency: requestContext(variant.id, key, other),
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IdempotencyKeyReusedError);
    expect(error).toMatchObject({ status: 422, code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 5 });
  });

  it("stores nothing for a failed attempt, so the same key can be retried", async () => {
    const { variant } = await makeProduct({ stock: 1 });
    const key = `key-${randomUUID()}`;
    const body: StockAdjustmentData = { kind: "adjust", delta: -2, reason: "Sold offline" };

    await expect(
      adjustStock(variant.id, body, ctx, { idempotency: requestContext(variant.id, key, body) }),
    ).rejects.toBeInstanceOf(InsufficientStockError);
    expect(await db.idempotencyRecord.count()).toBe(0);

    await adjust(variant.id, { kind: "replenish", quantity: 4 });
    const retried = await adjustStock(variant.id, body, ctx, { idempotency: requestContext(variant.id, key, body) });
    expect(retried.replayed).toBe(false);
    expect(retried.data.inventory).toMatchObject({ physical: 3 });
  });

  it("serializes concurrent requests that share a key", async () => {
    const { variant } = await makeProduct({ stock: 0 });
    const body: StockAdjustmentData = { kind: "replenish", quantity: 2 };
    const key = `key-${randomUUID()}`;

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        adjustStock(variant.id, body, ctx, { idempotency: requestContext(variant.id, key, body) }),
      ),
    );

    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(new Set(results.map((result) => result.data.movement?.id)).size).toBe(1);
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 2 });
    expect(await db.inventoryMovement.count({ where: { variantId: variant.id } })).toBe(1);
  });
});

describe("adjustStock concurrency", () => {
  it("serializes concurrent removals so stock never goes below zero", async () => {
    const { variant } = await makeProduct({ stock: 5 });

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => adjust(variant.id, { kind: "adjust", delta: -1, reason: "Sold at the counter" })),
    );

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(fulfilled).toHaveLength(5);
    expect(rejected).toHaveLength(3);
    for (const failure of rejected) expect(failure.reason).toBeInstanceOf(InsufficientStockError);

    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 0, availableQuantity: 0 });
    const removals = await db.inventoryMovement.findMany({
      where: { variantId: variant.id, type: "MANUAL_ADJUSTMENT" },
      orderBy: { stockBefore: "desc" },
    });
    expect(removals.map((movement) => [movement.stockBefore, movement.stockAfter])).toEqual([
      [5, 4],
      [4, 3],
      [3, 2],
      [2, 1],
      [1, 0],
    ]);
  });

  it("keeps reservations intact while adjustments and order confirmations race", async () => {
    const { variant } = await makeProduct({ stock: 4 });

    const results = await Promise.allSettled([
      adjust(variant.id, { kind: "damage", quantity: 2, reason: "Torn" }),
      reserve(variant.id, 3),
      adjust(variant.id, { kind: "adjust", delta: -1, reason: "Sold offline" }),
    ]);

    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(InsufficientStockError);
    }
    const inventory = await inventoryOf(variant.id);
    expect(inventory.physicalQuantity).toBeGreaterThanOrEqual(inventory.reservedQuantity);
    expect(inventory.availableQuantity).toBe(inventory.physicalQuantity - inventory.reservedQuantity);
    const movements = await movementsOf(variant.id);
    const last = movements.at(-1);
    expect(last).toMatchObject({
      stockAfter: inventory.physicalQuantity,
      reservedAfter: inventory.reservedQuantity,
      damagedAfter: inventory.damagedQuantity,
    });
    const net = movements.reduce((sum, movement) => sum + movement.stockDelta, 0);
    expect(net).toBe(inventory.physicalQuantity);
  });
});

describe("setLowStockThreshold", () => {
  it("sets, clears and audits the variant's threshold", async () => {
    const { variant } = await makeProduct({ stock: 8 });
    const inventory = await inventoryOf(variant.id);

    const raised = await setLowStockThreshold(variant.id, 10, ctx);
    expect(raised).toMatchObject({ threshold: 10, effectiveThreshold: 10, isLowStock: true, physical: 8 });

    const cleared = await setLowStockThreshold(variant.id, null, ctx);
    expect(cleared).toMatchObject({ threshold: null, effectiveThreshold: 5, isLowStock: false });

    const unchanged = await setLowStockThreshold(variant.id, null, ctx);
    expect(unchanged).toMatchObject({ threshold: null });

    const audit = await db.auditLog.findMany({
      where: { action: "inventory.threshold_changed" },
      orderBy: { createdAt: "asc" },
    });
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({
      entityType: "inventory",
      entityId: inventory.id,
      adminId: ctx.adminId,
      summary: `Low-stock threshold of ${variant.sku} set to 10`,
      changes: { lowStockThreshold: { from: null, to: 10 } },
    });
    expect(audit[1]).toMatchObject({
      summary: `Low-stock threshold of ${variant.sku} reset to the default (5)`,
      changes: { lowStockThreshold: { from: 10, to: null } },
    });
    expect((await inventoryOf(variant.id)).lowStockThreshold).toBeNull();
  });

  it("accepts a zero threshold (never low) and rejects invalid values and unknown variants", async () => {
    const { variant } = await makeProduct({ stock: 1 });
    expect(await setLowStockThreshold(variant.id, 0, ctx)).toMatchObject({
      threshold: 0,
      effectiveThreshold: 0,
      isLowStock: false,
    });
    await expect(setLowStockThreshold(variant.id, -1, ctx)).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(setLowStockThreshold(variant.id, 1.5, ctx)).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(setLowStockThreshold(randomUUID(), 3, ctx)).rejects.toBeInstanceOf(NotFoundError);
  });
});
