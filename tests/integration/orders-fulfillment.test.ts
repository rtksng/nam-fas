import { beforeEach, describe, expect, it } from "vitest";

import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError } from "@/lib/errors";
import { createReturnSchema } from "@/modules/orders/orders.schemas";
import {
  getOrder,
  markOrderDeliveredTx,
  markOrderShippedTx,
  openRtoReturnTx,
  setOrderShipmentStatusTx,
} from "@/modules/orders/orders.service";
import { createReturn } from "@/modules/orders/returns.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeProduct } from "../helpers/factories";
import { advanceOrder, historyOf, inventoryOf, makeShipment, movementsOf, placeOrder } from "../helpers/orders-helpers";

type Ctx = Awaited<ReturnType<typeof adminContext>>;

beforeEach(async () => {
  await ensureSettings();
});

async function confirmedOrder(ctx: Ctx, options: { stock?: number; quantity?: number } = {}) {
  const { variant } = await makeProduct({ stock: options.stock ?? 5 });
  const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: options.quantity ?? 2 }], { confirm: true });
  return { order, variant };
}

describe("markOrderShippedTx", () => {
  it("deducts stock once and is a no-op when repeated", async () => {
    const ctx = await adminContext();
    const { order, variant } = await confirmedOrder(ctx, { stock: 5, quantity: 2 });
    const pickedUpAt = new Date("2026-11-20T09:15:00.000Z");

    const first = await withTransaction((tx) =>
      markOrderShippedTx(tx, order.id, { adminId: null, note: "Shipment picked up", at: pickedUpAt }),
    );
    const second = await withTransaction((tx) =>
      markOrderShippedTx(tx, order.id, { adminId: null, note: "Shipment in transit" }),
    );
    expect(first).toEqual({ changed: true });
    expect(second).toEqual({ changed: false });

    const detail = await getOrder(order.id);
    expect(detail).toMatchObject({ status: "SHIPPED", shippedAt: pickedUpAt.toISOString() });
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 3,
      reservedQuantity: 0,
      availableQuantity: 3,
    });
    const shipments = (await movementsOf(order.id)).filter((movement) => movement.type === "ORDER_SHIPMENT");
    expect(shipments).toHaveLength(1);
    expect(shipments[0]).toMatchObject({ adminId: null, quantity: 2 });
    const history = (await historyOf(order.id)).filter((row) => row.toStatus === "SHIPPED");
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ fromStatus: "CONFIRMED", adminId: null, note: "Shipment picked up" });

    // Later statuses are no-ops too.
    await withTransaction((tx) => markOrderDeliveredTx(tx, order.id, { adminId: null }));
    await expect(withTransaction((tx) => markOrderShippedTx(tx, order.id, { adminId: null }))).resolves.toEqual({
      changed: false,
    });
  });

  it("ships a packed order", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder(ctx);
    await advanceOrder(ctx, order.id, "PACKED");
    await expect(withTransaction((tx) => markOrderShippedTx(tx, order.id, { adminId: ctx.adminId }))).resolves.toEqual({
      changed: true,
    });
    expect((await historyOf(order.id)).at(-1)).toMatchObject({
      fromStatus: "PACKED",
      toStatus: "SHIPPED",
      adminId: ctx.adminId,
    });
  });

  it("refuses pending and cancelled orders", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const pending = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await expect(withTransaction((tx) => markOrderShippedTx(tx, pending.id, { adminId: null }))).rejects.toThrow(
      `Order ${pending.orderNumber} is pending and cannot be shipped.`,
    );
    await advanceOrder(ctx, pending.id, { status: "CANCELLED", reason: "Customer cancelled" });
    await expect(withTransaction((tx) => markOrderShippedTx(tx, pending.id, { adminId: null }))).rejects.toBeInstanceOf(
      BusinessRuleError,
    );
    await expect(withTransaction((tx) => markOrderDeliveredTx(tx, pending.id, { adminId: null }))).rejects.toThrow(
      `Order ${pending.orderNumber} is cancelled and cannot be delivered.`,
    );
    expect(await movementsOf(pending.id)).toHaveLength(0);
  });
});

describe("markOrderDeliveredTx", () => {
  it("ships first when needed, then delivers, exactly once", async () => {
    const ctx = await adminContext();
    const { order, variant } = await confirmedOrder(ctx, { stock: 4, quantity: 3 });
    const deliveredAt = new Date("2026-11-21T12:00:00.000Z");

    const first = await withTransaction((tx) =>
      markOrderDeliveredTx(tx, order.id, { adminId: null, note: "Shipment delivered", at: deliveredAt }),
    );
    const second = await withTransaction((tx) =>
      markOrderDeliveredTx(tx, order.id, { adminId: null, note: "Duplicate event" }),
    );
    expect(first).toEqual({ changed: true });
    expect(second).toEqual({ changed: false });

    expect((await historyOf(order.id)).map((row) => [row.fromStatus, row.toStatus, row.note])).toEqual([
      [null, "PENDING", "Order created"],
      ["PENDING", "CONFIRMED", "Confirmed when the order was created"],
      ["CONFIRMED", "SHIPPED", "Shipment delivered"],
      ["SHIPPED", "DELIVERED", "Shipment delivered"],
    ]);
    expect(await getOrder(order.id)).toMatchObject({
      status: "DELIVERED",
      shippedAt: deliveredAt.toISOString(),
      deliveredAt: deliveredAt.toISOString(),
    });
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 1, reservedQuantity: 0 });
    expect((await movementsOf(order.id)).filter((movement) => movement.type === "ORDER_SHIPMENT")).toHaveLength(1);
  });

  it("delivers an already shipped order with a single history row", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder(ctx);
    await withTransaction((tx) => markOrderShippedTx(tx, order.id, { adminId: null }));
    await withTransaction((tx) => markOrderDeliveredTx(tx, order.id, { adminId: null }));
    await withTransaction((tx) => markOrderDeliveredTx(tx, order.id, { adminId: null }));
    const rows = await historyOf(order.id);
    expect(rows.filter((row) => row.toStatus === "SHIPPED")).toHaveLength(1);
    expect(rows.filter((row) => row.toStatus === "DELIVERED")).toHaveLength(1);
  });
});

describe("openRtoReturnTx", () => {
  it("opens one REQUESTED return for every unit per shipment and restores no stock", async () => {
    const ctx = await adminContext();
    const { variant: a } = await makeProduct({ stock: 5 });
    const { variant: b } = await makeProduct({ stock: 5 });
    const order = await placeOrder(
      ctx,
      [
        { variantId: a.id, quantity: 2 },
        { variantId: b.id, quantity: 1 },
      ],
      { confirm: true },
    );
    const shipment = await makeShipment(order.id, { status: "RTO_DELIVERED" });
    await withTransaction((tx) => markOrderShippedTx(tx, order.id, { adminId: null }));

    const input = { orderId: order.id, shipmentId: shipment.id, reason: "Customer refused delivery", adminId: null };
    const first = await withTransaction((tx) => openRtoReturnTx(tx, input));
    const second = await withTransaction((tx) => openRtoReturnTx(tx, input));
    expect(first.created).toBe(true);
    expect(second).toEqual({ returnId: first.returnId, created: false });

    const returns = await db.orderReturn.findMany({ where: { orderId: order.id }, include: { items: true } });
    expect(returns).toHaveLength(1);
    expect(returns[0]).toMatchObject({
      type: "RTO",
      status: "REQUESTED",
      shipmentId: shipment.id,
      reason: "Customer refused delivery",
    });
    expect(returns[0]!.items.map((item) => item.quantity).sort()).toEqual([1, 2]);
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 3, damagedQuantity: 0 });
    expect((await getOrder(order.id)).status).toBe("SHIPPED");
    expect(await db.auditLog.count({ where: { action: "order.return_created", entityId: first.returnId } })).toBe(1);
  });

  it("marks a confirmed order as shipped first (the parcel left the shop)", async () => {
    const ctx = await adminContext();
    const { order, variant } = await confirmedOrder(ctx, { stock: 4, quantity: 2 });
    const shipment = await makeShipment(order.id, { status: "RTO_DELIVERED" });

    const result = await withTransaction((tx) =>
      openRtoReturnTx(tx, { orderId: order.id, shipmentId: shipment.id, reason: "Returned to origin", adminId: null }),
    );
    expect(result.created).toBe(true);
    expect((await getOrder(order.id)).status).toBe("SHIPPED");
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 2, reservedQuantity: 0 });
  });

  it("links an RTO return the admin recorded before the courier event instead of opening another", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder(ctx, { quantity: 2 });
    await advanceOrder(ctx, order.id, "SHIPPED");
    const recorded = await createReturn(
      order.id,
      createReturnSchema.parse({
        type: "RTO",
        reason: "Courier says address not found",
        items: [{ orderItemId: order.items[0]!.id, quantity: 2 }],
      }),
      ctx,
    );
    expect(recorded.data.shipmentId).toBeNull();

    const shipment = await makeShipment(order.id, { status: "RTO_DELIVERED" });
    const input = { orderId: order.id, shipmentId: shipment.id, reason: "RTO delivered", adminId: null };
    const linked = await withTransaction((tx) => openRtoReturnTx(tx, input));
    expect(linked).toEqual({ returnId: recorded.data.id, created: false });
    expect(await db.orderReturn.findUniqueOrThrow({ where: { id: recorded.data.id } })).toMatchObject({
      shipmentId: shipment.id,
    });
    await expect(withTransaction((tx) => openRtoReturnTx(tx, input))).resolves.toEqual(linked);
    expect(await db.orderReturn.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("rejects a shipment of another order", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder(ctx);
    const { order: other } = await confirmedOrder(ctx);
    const foreign = await makeShipment(other.id, { status: "RTO_DELIVERED" });
    await expect(
      withTransaction((tx) =>
        openRtoReturnTx(tx, { orderId: order.id, shipmentId: foreign.id, reason: "RTO", adminId: null }),
      ),
    ).rejects.toThrow("The shipment does not belong to this order.");
  });
});

describe("setOrderShipmentStatusTx", () => {
  it("updates the denormalized shipment status", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder(ctx);
    await withTransaction((tx) => setOrderShipmentStatusTx(tx, order.id, "IN_TRANSIT"));
    expect((await getOrder(order.id)).shipmentStatus).toBe("IN_TRANSIT");
    await withTransaction((tx) => setOrderShipmentStatusTx(tx, order.id, null));
    expect((await getOrder(order.id)).shipmentStatus).toBeNull();
  });
});
