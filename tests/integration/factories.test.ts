import { describe, expect, it } from "vitest";

import { db } from "@/lib/db";

import { makeOrder, makeProduct, makeVariant } from "../helpers/factories";

describe("test factories", () => {
  it("creates an order through the lifecycle with consistent stock and totals", async () => {
    const { product, variant } = await makeProduct({ stock: 5, sellingPrice: 120_000, mrp: 150_000 });
    const red = await makeVariant(product.id, { name: "Red", stock: 2, sellingPrice: 130_000 });
    const order = await makeOrder({
      lines: [
        { variantId: variant.id, quantity: 2 },
        { variantId: red.id, quantity: 1 },
      ],
      shippingCharge: 5_000,
      orderDiscount: { type: "PERCENTAGE", value: 1000 },
      status: "DELIVERED",
    });
    expect(order.status).toBe("DELIVERED");
    expect(order.itemsSubtotal).toBe(2 * 120_000 + 130_000);
    expect(order.grandTotal).toBe(order.itemsSubtotal - order.orderDiscountAmount + 5_000);
    const inventory = await db.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    expect(inventory).toMatchObject({ physicalQuantity: 3, reservedQuantity: 0 });
    const history = await db.orderStatusHistory.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: "asc" },
    });
    expect(history.map((entry) => entry.toStatus)).toEqual(["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED"]);
  });

  it("rejects invalid status transitions at the database level", async () => {
    const { variant } = await makeProduct({ stock: 1 });
    const order = await makeOrder({ lines: [{ variantId: variant.id, quantity: 1 }] });
    await expect(db.order.update({ where: { id: order.id }, data: { status: "DELIVERED" } })).rejects.toThrow();
  });
});
