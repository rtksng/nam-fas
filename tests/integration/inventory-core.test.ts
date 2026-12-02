import { describe, expect, it } from "vitest";

import { db, withTransaction } from "@/lib/db";
import { InsufficientStockError } from "@/lib/errors";
import {
  applyStockAdjustment,
  releaseOrderReservation,
  reserveForOrder,
  shipOrderItems,
} from "@/modules/inventory/inventory.core";

import { makeProduct } from "../helpers/factories";

async function inventoryOf(variantId: string) {
  return db.inventory.findUniqueOrThrow({ where: { variantId } });
}

/** Creates a bare PENDING order row with one item so movements can reference it. */
async function makeOrderItem(productId: string, variantId: string, quantity: number) {
  const customer = await db.customer.create({ data: { name: "Test", phone: "+919876543210" } });
  const seq = Math.floor(Math.random() * 1e9);
  const order = await db.order.create({
    data: {
      orderNumber: `ORD-T-${seq}`,
      customerId: customer.id,
      customerName: "Test",
      customerPhone: "+919876543210",
      shippingAddress: { name: "Test" },
      source: "OTHER",
      itemsSubtotal: 1000 * quantity,
      grandTotal: 1000 * quantity,
      totalCost: 500 * quantity,
      items: {
        create: [
          {
            productId,
            variantId,
            productName: "Saree",
            sku: "SKU",
            quantity,
            unitMrp: 1000,
            unitPrice: 1000,
            unitDiscount: 0,
            unitFinalPrice: 1000,
            unitCost: 500,
            lineSubtotal: 1000 * quantity,
            lineTotal: 1000 * quantity,
            taxRateBps: 0,
            taxableValue: 1000 * quantity,
            taxAmount: 0,
          },
        ],
      },
    },
    include: { items: true },
  });
  return { order, item: order.items[0]! };
}

describe("inventory core", () => {
  it("records opening stock with a ledger entry", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    const inventory = await inventoryOf(variant.id);
    expect(inventory).toMatchObject({
      physicalQuantity: 5,
      reservedQuantity: 0,
      availableQuantity: 5,
      damagedQuantity: 0,
    });
    const movements = await db.inventoryMovement.findMany({ where: { variantId: variant.id } });
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ type: "OPENING_STOCK", stockBefore: 0, stockAfter: 5, quantity: 5 });
  });

  it("reserves, ships and never double-deducts", async () => {
    const { product, variant } = await makeProduct({ stock: 3 });
    const { order, item } = await makeOrderItem(product.id, variant.id, 2);
    const lines = [{ orderItemId: item.id, variantId: variant.id, quantity: 2 }];

    await withTransaction((tx) => reserveForOrder(tx, { orderId: order.id, lines }));
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 3,
      reservedQuantity: 2,
      availableQuantity: 1,
    });

    // Re-processing the same reservation is a no-op.
    await withTransaction((tx) => reserveForOrder(tx, { orderId: order.id, lines }));
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 2 });

    await withTransaction((tx) => shipOrderItems(tx, { orderId: order.id, lines }));
    await withTransaction((tx) => shipOrderItems(tx, { orderId: order.id, lines }));
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 1,
      reservedQuantity: 0,
      availableQuantity: 1,
    });
    expect(await db.inventoryMovement.count({ where: { orderId: order.id, type: "ORDER_SHIPMENT" } })).toBe(1);
  });

  it("releases reservations on cancellation", async () => {
    const { product, variant } = await makeProduct({ stock: 2 });
    const { order, item } = await makeOrderItem(product.id, variant.id, 2);
    const lines = [{ orderItemId: item.id, variantId: variant.id, quantity: 2 }];
    await withTransaction((tx) => reserveForOrder(tx, { orderId: order.id, lines }));
    await withTransaction((tx) => releaseOrderReservation(tx, { orderId: order.id, lines }));
    await withTransaction((tx) => releaseOrderReservation(tx, { orderId: order.id, lines }));
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 2,
      reservedQuantity: 0,
      availableQuantity: 2,
    });
  });

  it("prevents overselling under concurrent reservations", async () => {
    const { product, variant } = await makeProduct({ stock: 3 });
    const orders = await Promise.all(Array.from({ length: 6 }, () => makeOrderItem(product.id, variant.id, 1)));
    const results = await Promise.allSettled(
      orders.map(({ order, item }) =>
        withTransaction((tx) =>
          reserveForOrder(tx, {
            orderId: order.id,
            lines: [{ orderItemId: item.id, variantId: variant.id, quantity: 1 }],
          }),
        ),
      ),
    );
    const succeeded = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.filter((result) => result.status === "rejected");
    expect(succeeded).toBe(3);
    expect(failed).toHaveLength(3);
    for (const failure of failed) {
      expect((failure as PromiseRejectedResult).reason).toBeInstanceOf(InsufficientStockError);
    }
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 3,
      reservedQuantity: 3,
      availableQuantity: 0,
    });
  });

  it("validates admin adjustments against reserved stock", async () => {
    const { product, variant } = await makeProduct({ stock: 4 });
    const { order, item } = await makeOrderItem(product.id, variant.id, 3);
    await withTransaction((tx) =>
      reserveForOrder(tx, { orderId: order.id, lines: [{ orderItemId: item.id, variantId: variant.id, quantity: 3 }] }),
    );
    await expect(
      withTransaction((tx) =>
        applyStockAdjustment(tx, variant.id, { kind: "damage", quantity: 2, reason: "Torn" }, null),
      ),
    ).rejects.toBeInstanceOf(InsufficientStockError);
    await withTransaction((tx) =>
      applyStockAdjustment(tx, variant.id, { kind: "damage", quantity: 1, reason: "Torn" }, null),
    );
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 3,
      reservedQuantity: 3,
      damagedQuantity: 1,
    });
    await expect(
      withTransaction((tx) =>
        applyStockAdjustment(tx, variant.id, { kind: "reconcile", countedQuantity: 2, reason: "Count" }, null),
      ),
    ).rejects.toThrow(/reserved/);
  });

  it("keeps the ledger immutable", async () => {
    const { variant } = await makeProduct({ stock: 1 });
    const movement = await db.inventoryMovement.findFirstOrThrow({ where: { variantId: variant.id } });
    await expect(
      db.inventoryMovement.update({ where: { id: movement.id }, data: { reason: "tampered" } }),
    ).rejects.toThrow();
    await expect(db.inventoryMovement.delete({ where: { id: movement.id } })).rejects.toThrow();
  });

  it("rejects direct writes that break stock invariants", async () => {
    const { variant } = await makeProduct({ stock: 1 });
    await expect(
      db.inventory.update({ where: { variantId: variant.id }, data: { physicalQuantity: -1, availableQuantity: -1 } }),
    ).rejects.toThrow();
    await expect(
      db.inventory.update({ where: { variantId: variant.id }, data: { availableQuantity: 5 } }),
    ).rejects.toThrow();
  });
});
