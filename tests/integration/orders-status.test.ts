import { beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { BusinessRuleError, InsufficientStockError, InvalidStateTransitionError, NotFoundError } from "@/lib/errors";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import type { OrderStatusChange } from "@/modules/orders/orders.schemas";
import { getOrder, transitionOrder } from "@/modules/orders/orders.service";

import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeProduct, makeVariant } from "../helpers/factories";
import {
  advanceOrder,
  historyOf,
  inventoryOf,
  makeShipment,
  movementsOf,
  placeOrder,
  statusChange,
} from "../helpers/orders-helpers";

type Ctx = Awaited<ReturnType<typeof adminContext>>;

beforeEach(async () => {
  await ensureSettings();
});

async function transitions(orderId: string) {
  return (await historyOf(orderId)).map((row) => `${row.fromStatus ?? "∅"}→${row.toStatus}`);
}

/** A two-line order: 2 × variant A and 1 × variant B, with ample stock. */
async function twoLineOrder(ctx: Ctx, stock = { a: 5, b: 3 }) {
  const { variant: a } = await makeProduct({ stock: stock.a });
  const { variant: b } = await makeProduct({ stock: stock.b });
  const order = await placeOrder(ctx, [
    { variantId: a.id, quantity: 2 },
    { variantId: b.id, quantity: 1 },
  ]);
  return { order, a, b };
}

describe("confirming", () => {
  it("reserves stock for every line and records the step", async () => {
    const ctx = await adminContext();
    const { order, a, b } = await twoLineOrder(ctx);

    const result = await transitionOrder(order.id, statusChange("CONFIRMED", { note: "Advance received" }), ctx);
    expect(result).toMatchObject({ status: 200, replayed: false });
    expect(result.data).toMatchObject({
      status: "CONFIRMED",
      editability: { items: false, addresses: true, internalNotes: true },
    });
    expect(result.data.confirmedAt).not.toBeNull();
    expect(result.data.statusHistory[0]).toMatchObject({
      fromStatus: "PENDING",
      toStatus: "CONFIRMED",
      note: "Advance received",
      adminId: ctx.adminId,
    });

    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 5, reservedQuantity: 2, availableQuantity: 3 });
    expect(await inventoryOf(b.id)).toMatchObject({ physicalQuantity: 3, reservedQuantity: 1, availableQuantity: 2 });
    const movements = await movementsOf(order.id);
    expect(movements).toHaveLength(2);
    for (const movement of movements) {
      const item = order.items.find((line) => line.id === movement.orderItemId)!;
      expect(movement).toMatchObject({
        type: "ORDER_RESERVATION",
        quantity: item.quantity,
        stockDelta: 0,
        reservedDelta: item.quantity,
        damagedDelta: 0,
        referenceKey: `order-item:${item.id}:reserve`,
        adminId: ctx.adminId,
      });
    }
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "order.status_changed", entityId: order.id } });
    expect(audit.summary).toBe(`Order ${order.orderNumber}: Pending → Confirmed`);
  });

  it("rejects the confirmation with 409 and reserves nothing when any line is short", async () => {
    const ctx = await adminContext();
    const { order, a, b } = await twoLineOrder(ctx, { a: 5, b: 0 });

    const attempt = transitionOrder(order.id, statusChange("CONFIRMED"), ctx);
    await expect(attempt).rejects.toBeInstanceOf(InsufficientStockError);
    const error = (await attempt.catch((caught: unknown) => caught)) as InsufficientStockError;
    expect(error.status).toBe(409);
    expect(error.details).toMatchObject({ shortages: [{ variantId: b.id, requested: 1, available: 0 }] });

    expect(await inventoryOf(a.id)).toMatchObject({ reservedQuantity: 0, availableQuantity: 5 });
    expect(await movementsOf(order.id)).toHaveLength(0);
    expect((await getOrder(order.id)).status).toBe("PENDING");
    expect(await transitions(order.id)).toEqual(["∅→PENDING"]);
  });

  it("re-checks that every item is still sellable", async () => {
    const ctx = await adminContext();
    const { product, variant } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await db.product.update({ where: { id: product.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });

    await expect(transitionOrder(order.id, statusChange("CONFIRMED"), ctx)).rejects.toThrow(
      /no longer available for sale/,
    );
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 0 });
  });

  it("confirms an order only once when the same order is confirmed concurrently", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 10 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 3 }]);

    const results = await Promise.allSettled(
      [1, 2, 3].map(() => transitionOrder(order.id, statusChange("CONFIRMED"), ctx)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results.filter((entry): entry is PromiseRejectedResult => entry.status === "rejected")) {
      expect(result.reason).toBeInstanceOf(InvalidStateTransitionError);
    }
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 3, availableQuantity: 7 });
    expect(await movementsOf(order.id)).toHaveLength(1);
    expect(await transitions(order.id)).toEqual(["∅→PENDING", "PENDING→CONFIRMED"]);
  });

  it("never oversells when orders competing for the same stock are confirmed concurrently", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const orders = [];
    for (let index = 0; index < 5; index += 1)
      orders.push(await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }]));

    const results = await Promise.allSettled(
      orders.map((order) => transitionOrder(order.id, statusChange("CONFIRMED"), ctx)),
    );
    const succeeded = results.filter((result) => result.status === "fulfilled");
    const failed = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(succeeded).toHaveLength(2);
    expect(failed).toHaveLength(3);
    for (const failure of failed) expect(failure.reason).toBeInstanceOf(InsufficientStockError);

    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 5,
      reservedQuantity: 4,
      availableQuantity: 1,
    });
    const reservations = await db.inventoryMovement.findMany({
      where: { variantId: variant.id, type: "ORDER_RESERVATION" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(reservations).toHaveLength(2);
    // The ledger chains: every movement starts from the previous movement's balances.
    expect(reservations.map((movement) => [movement.reservedBefore, movement.reservedAfter])).toEqual([
      [0, 2],
      [2, 4],
    ]);
    const statuses = await db.order.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { status: "asc" } });
    expect(statuses.map((row) => [row.status, row._count._all])).toEqual([
      ["PENDING", 3],
      ["CONFIRMED", 2],
    ]);
  });

  it("locks multi-item orders in a consistent order (no deadlock, no oversell)", async () => {
    const ctx = await adminContext();
    const { product } = await makeProduct({ stock: 0 });
    const x = await makeVariant(product.id, { name: "Red", stock: 3 });
    const y = await makeVariant(product.id, { name: "Blue", stock: 3 });
    const orders = [];
    for (let index = 0; index < 4; index += 1) {
      const lines = [
        { variantId: x.id, quantity: 1 },
        { variantId: y.id, quantity: 1 },
      ];
      orders.push(await placeOrder(ctx, index % 2 === 0 ? lines : [...lines].reverse()));
    }

    const results = await Promise.allSettled(
      orders.map((order) => transitionOrder(order.id, statusChange("CONFIRMED"), ctx)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(3);
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(failure?.reason).toBeInstanceOf(InsufficientStockError);
    expect(await inventoryOf(x.id)).toMatchObject({ physicalQuantity: 3, reservedQuantity: 3, availableQuantity: 0 });
    expect(await inventoryOf(y.id)).toMatchObject({ physicalQuantity: 3, reservedQuantity: 3, availableQuantity: 0 });
  });
});

describe("cancelling", () => {
  it("releases the reservation of a confirmed or packed order", async () => {
    const ctx = await adminContext();
    for (const before of [["CONFIRMED"], ["CONFIRMED", "PACKED"]] as const) {
      const { variant } = await makeProduct({ stock: 4 });
      const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 3 }]);
      await advanceOrder(ctx, order.id, ...before);
      expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 3, availableQuantity: 1 });

      const cancelled = await advanceOrder(ctx, order.id, {
        status: "CANCELLED",
        reason: "Customer changed their mind",
        note: "Called on WhatsApp",
      });
      expect(cancelled).toMatchObject({
        status: "CANCELLED",
        cancellationReason: "Customer changed their mind",
        allowedTransitions: [],
        editability: { items: false, addresses: false, internalNotes: true },
        paymentSummary: { balanceDue: 0 },
      });
      expect(cancelled.cancelledAt).not.toBeNull();
      expect(cancelled.statusHistory[0]).toMatchObject({
        toStatus: "CANCELLED",
        note: "Customer changed their mind — Called on WhatsApp",
      });
      expect(await inventoryOf(variant.id)).toMatchObject({
        physicalQuantity: 4,
        reservedQuantity: 0,
        availableQuantity: 4,
      });
      const release = (await movementsOf(order.id)).filter((movement) => movement.type === "RESERVATION_RELEASE");
      expect(release).toHaveLength(1);
      expect(release[0]).toMatchObject({ quantity: 3, reservedDelta: -3, stockDelta: 0 });
      expect(release[0]?.reason).toContain("Customer changed their mind");
      expect(await db.auditLog.count({ where: { action: "order.cancelled", entityId: order.id } })).toBe(1);
    }
  });

  it("moves no stock when a pending order is cancelled", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 2 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }]);
    await advanceOrder(ctx, order.id, { status: "CANCELLED", reason: "Duplicate order" });
    expect(await movementsOf(order.id)).toHaveLength(0);
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 2, reservedQuantity: 0 });
    expect(await transitions(order.id)).toEqual(["∅→PENDING", "PENDING→CANCELLED"]);
  });

  it("is blocked while an active shipment exists and allowed once it is cancelled", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 2 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { confirm: true });
    const shipment = await makeShipment(order.id, { status: "BOOKED" });

    await expect(advanceOrder(ctx, order.id, { status: "CANCELLED", reason: "Customer cancelled" })).rejects.toThrow(
      "This order has an active shipment. Cancel the shipment before cancelling the order.",
    );
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 1 });

    await db.shipment.update({
      where: { id: shipment.id },
      data: { status: "CANCELLED", activeForOrderId: null, cancelledAt: new Date() },
    });
    await expect(
      advanceOrder(ctx, order.id, { status: "CANCELLED", reason: "Customer cancelled" }),
    ).resolves.toMatchObject({
      status: "CANCELLED",
    });
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 0 });
  });
});

describe("invalid transitions", () => {
  it("rejects changes the order lifecycle does not allow", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 10 });
    const pending = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);

    for (const status of ["PACKED", "SHIPPED", "DELIVERED"] as const) {
      const attempt = advanceOrder(ctx, pending.id, status);
      await expect(attempt).rejects.toBeInstanceOf(InvalidStateTransitionError);
      await expect(attempt).rejects.toMatchObject({ status: 409, code: "INVALID_STATE_TRANSITION" });
    }
    await expect(advanceOrder(ctx, pending.id, "PACKED")).rejects.toThrow(
      `Order ${pending.orderNumber} is pending and cannot be changed to packed.`,
    );

    await advanceOrder(ctx, pending.id, "CONFIRMED");
    await expect(advanceOrder(ctx, pending.id, "CONFIRMED")).rejects.toThrow(
      `Order ${pending.orderNumber} is already confirmed.`,
    );

    const delivered = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await advanceOrder(ctx, delivered.id, "CONFIRMED", "DELIVERED");
    await expect(advanceOrder(ctx, delivered.id, { status: "CANCELLED", reason: "Too late" })).rejects.toBeInstanceOf(
      InvalidStateTransitionError,
    );
    await expect(advanceOrder(ctx, delivered.id, "SHIPPED")).rejects.toBeInstanceOf(InvalidStateTransitionError);

    const cancelled = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await advanceOrder(ctx, cancelled.id, { status: "CANCELLED", reason: "Duplicate" });
    await expect(advanceOrder(ctx, cancelled.id, "CONFIRMED")).rejects.toBeInstanceOf(InvalidStateTransitionError);

    // Nothing moved for the rejected attempts.
    expect(await transitions(pending.id)).toEqual(["∅→PENDING", "PENDING→CONFIRMED"]);
    expect(await transitions(cancelled.id)).toEqual(["∅→PENDING", "PENDING→CANCELLED"]);
  });

  it("never sets RETURNED through a status change (returns workflow only)", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await advanceOrder(ctx, order.id, "CONFIRMED", "SHIPPED");

    // Bypasses the schema (which rejects RETURNED with 400) to check the service itself.
    const returned = { status: "RETURNED" } as unknown as OrderStatusChange;
    await expect(transitionOrder(order.id, returned, ctx)).rejects.toBeInstanceOf(InvalidStateTransitionError);
    expect((await getOrder(order.id)).status).toBe("SHIPPED");
    expect(await transitions(order.id)).toEqual(["∅→PENDING", "PENDING→CONFIRMED", "CONFIRMED→SHIPPED"]);
  });

  it("reports a missing order as not found", async () => {
    const ctx = await adminContext();
    await expect(
      transitionOrder("01960000-0000-7000-8000-00000000dead", statusChange("CONFIRMED"), ctx),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(transitionOrder("not-a-uuid", statusChange("CONFIRMED"), ctx)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("handover", () => {
  it("packs without moving stock and deducts stock exactly once when shipped", async () => {
    const ctx = await adminContext();
    const { order, a, b } = await twoLineOrder(ctx);
    await advanceOrder(ctx, order.id, "CONFIRMED");

    const packed = await advanceOrder(ctx, order.id, "PACKED");
    expect(packed.packedAt).not.toBeNull();
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 5, reservedQuantity: 2 });

    const shipped = await advanceOrder(ctx, order.id, "SHIPPED");
    expect(shipped).toMatchObject({
      status: "SHIPPED",
      allowedTransitions: ["DELIVERED"],
      returnOptions: { rto: true, customerReturn: false },
    });
    expect(shipped.shippedAt).not.toBeNull();
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 3, reservedQuantity: 0, availableQuantity: 3 });
    expect(await inventoryOf(b.id)).toMatchObject({ physicalQuantity: 2, reservedQuantity: 0, availableQuantity: 2 });

    const delivered = await advanceOrder(ctx, order.id, "DELIVERED");
    expect(delivered.deliveredAt).not.toBeNull();
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 3, reservedQuantity: 0 });

    const shipments = (await movementsOf(order.id)).filter((movement) => movement.type === "ORDER_SHIPMENT");
    expect(shipments).toHaveLength(2);
    for (const movement of shipments) expect(movement.stockDelta).toBe(movement.reservedDelta);
    expect(await transitions(order.id)).toEqual([
      "∅→PENDING",
      "PENDING→CONFIRMED",
      "CONFIRMED→PACKED",
      "PACKED→SHIPPED",
      "SHIPPED→DELIVERED",
    ]);
  });

  it.each([[["CONFIRMED"]], [["CONFIRMED", "PACKED"]]] as const)(
    "hands over in person from %j: two history steps, one stock deduction",
    async (before) => {
      const ctx = await adminContext();
      const { variant } = await makeProduct({ stock: 4 });
      const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 3 }]);
      await advanceOrder(ctx, order.id, ...before);

      const delivered = await advanceOrder(ctx, order.id, { status: "DELIVERED", note: "Collected at the shop" });
      expect(delivered).toMatchObject({ status: "DELIVERED", returnOptions: { customerReturn: true, rto: false } });
      expect(delivered.shippedAt).not.toBeNull();
      expect(delivered.deliveredAt).not.toBeNull();
      const history = await historyOf(order.id);
      expect(history.slice(-2)).toMatchObject([
        {
          fromStatus: before.at(-1),
          toStatus: "SHIPPED",
          note: "Handed over to the customer in person",
          adminId: ctx.adminId,
        },
        { fromStatus: "SHIPPED", toStatus: "DELIVERED", note: "Collected at the shop", adminId: ctx.adminId },
      ]);
      expect(await inventoryOf(variant.id)).toMatchObject({
        physicalQuantity: 1,
        reservedQuantity: 0,
        availableQuantity: 1,
      });
      expect((await movementsOf(order.id)).map((movement) => movement.type)).toEqual([
        "ORDER_RESERVATION",
        "ORDER_SHIPMENT",
      ]);
    },
  );

  it("leaves SHIPPED and DELIVERED to the shipment while one is active", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 4 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { confirm: true });
    const shipment = await makeShipment(order.id, { status: "BOOKED" });

    for (const status of ["SHIPPED", "DELIVERED"] as const) {
      await expect(advanceOrder(ctx, order.id, status)).rejects.toThrow(
        "This order has an active shipment. Update the shipment status instead.",
      );
    }
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 4, reservedQuantity: 1 });

    const packed = await advanceOrder(ctx, order.id, "PACKED");
    expect(packed.allowedTransitions).toEqual([]);
    expect(packed.activeShipment).toMatchObject({
      id: shipment.id,
      status: "BOOKED",
      provider: "MANUAL",
      courierName: "DTDC",
    });
  });

  it("rejects shipping an order whose reservation was never made", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 4 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    // Simulates legacy data: status CONFIRMED without reservation movements.
    await db.order.update({ where: { id: order.id }, data: { status: "CONFIRMED", confirmedAt: new Date() } });
    await expect(advanceOrder(ctx, order.id, "SHIPPED")).rejects.toBeInstanceOf(BusinessRuleError);
    expect(await inventoryOf(variant.id)).toMatchObject({ physicalQuantity: 4, reservedQuantity: 0 });
  });
});

describe("idempotent status changes", () => {
  it("replays the same request and rejects the key for a different one", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 4 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }]);
    const key = idempotency("orders.status");

    const first = await transitionOrder(order.id, statusChange("CONFIRMED"), ctx, { idempotency: key });
    const replay = await transitionOrder(order.id, statusChange("CONFIRMED"), ctx, { idempotency: key });
    expect(replay).toMatchObject({ replayed: true, status: 200 });
    expect(replay.data).toEqual(first.data);
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 2 });
    expect(await transitions(order.id)).toEqual(["∅→PENDING", "PENDING→CONFIRMED"]);

    await expect(
      transitionOrder(order.id, statusChange("PACKED"), ctx, {
        idempotency: { ...key, requestHash: "another-request" },
      }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
  });
});
