import { beforeEach, describe, expect, it } from "vitest";

import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError, InvalidStateTransitionError, NotFoundError, ValidationError } from "@/lib/errors";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import {
  cancelReturnSchema,
  type CreateReturnInput,
  createReturnSchema,
  type ReceiveReturnInput,
  receiveReturnSchema,
} from "@/modules/orders/orders.schemas";
import { getOrder, markOrderShippedTx, openRtoReturnTx } from "@/modules/orders/orders.service";
import { cancelReturn, createReturn, receiveReturn } from "@/modules/orders/returns.service";

import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeProduct } from "../helpers/factories";
import { advanceOrder, historyOf, inventoryOf, makeShipment, movementsOf, placeOrder } from "../helpers/orders-helpers";

type Ctx = Awaited<ReturnType<typeof adminContext>>;
type IdempotencyCtx = ReturnType<typeof idempotency>;

beforeEach(async () => {
  await ensureSettings();
});

function recordReturn(ctx: Ctx, orderId: string, input: CreateReturnInput, key?: IdempotencyCtx) {
  return createReturn(orderId, createReturnSchema.parse(input), ctx, key ? { idempotency: key } : {});
}

function receive(ctx: Ctx, orderId: string, returnId: string, input: ReceiveReturnInput, key?: IdempotencyCtx) {
  return receiveReturn(orderId, returnId, receiveReturnSchema.parse(input), ctx, key ? { idempotency: key } : {});
}

/** A delivered order: 3 × saree A (stock 5) and 1 × saree B (stock 3). */
async function deliveredOrder(ctx: Ctx) {
  const { variant: a } = await makeProduct({ name: "Saree A", stock: 5 });
  const { variant: b } = await makeProduct({ name: "Saree B", stock: 3 });
  const order = await placeOrder(
    ctx,
    [
      { variantId: a.id, quantity: 3 },
      { variantId: b.id, quantity: 1 },
    ],
    { confirm: true },
  );
  await advanceOrder(ctx, order.id, "DELIVERED");
  const itemA = order.items.find((item) => item.variantId === a.id)!;
  const itemB = order.items.find((item) => item.variantId === b.id)!;
  return { order, a, b, itemA, itemB };
}

describe("customer returns", () => {
  it("restores good units and records damaged ones only when the return is received", async () => {
    const ctx = await adminContext();
    const { order, a, itemA } = await deliveredOrder(ctx);
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 0 });

    const created = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Colour differs from the photo",
      items: [{ orderItemId: itemA.id, quantity: 2 }],
      notes: "Pickup arranged by the customer",
    });
    expect(created).toMatchObject({ status: 201, replayed: false });
    expect(created.data).toMatchObject({
      type: "CUSTOMER_RETURN",
      status: "REQUESTED",
      orderStatus: "DELIVERED",
      receivedAt: null,
      items: [{ orderItemId: itemA.id, quantity: 2, restockedQuantity: 0, damagedQuantity: 0, productName: "Saree A" }],
    });
    // Requested, not yet inspected: stock unchanged.
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 0 });
    expect((await getOrder(order.id)).items.find((item) => item.id === itemA.id)).toMatchObject({
      pendingReturnQuantity: 2,
      returnedQuantity: 0,
      returnableQuantity: 1,
    });

    const received = await receive(ctx, order.id, created.data.id, {
      items: [{ orderItemId: itemA.id, restockedQuantity: 1, damagedQuantity: 1 }],
      notes: "One saree has a torn pallu",
    });
    expect(received).toMatchObject({ status: 200, replayed: false });
    expect(received.data).toMatchObject({
      status: "RECEIVED",
      orderStatus: "DELIVERED",
      items: [{ orderItemId: itemA.id, quantity: 2, restockedQuantity: 1, damagedQuantity: 1 }],
      notes: "Pickup arranged by the customer\n\nInspection: One saree has a torn pallu",
    });
    expect(received.data.receivedAt).not.toBeNull();

    expect(await inventoryOf(a.id)).toMatchObject({
      physicalQuantity: 3,
      reservedQuantity: 0,
      availableQuantity: 3,
      damagedQuantity: 1,
    });
    const movement = (await movementsOf(order.id)).find((entry) => entry.type === "CUSTOMER_RETURN");
    const returnItem = await db.orderReturnItem.findFirstOrThrow({ where: { returnId: created.data.id } });
    expect(movement).toMatchObject({
      variantId: a.id,
      orderItemId: itemA.id,
      quantity: 2,
      stockDelta: 1,
      reservedDelta: 0,
      damagedDelta: 1,
      stockBefore: 2,
      stockAfter: 3,
      damagedBefore: 0,
      damagedAfter: 1,
      referenceKey: `return-item:${returnItem.id}:receive`,
      adminId: ctx.adminId,
    });

    // Partial return: the order stays DELIVERED and can still take a return for the rest.
    const detail = await getOrder(order.id);
    expect(detail).toMatchObject({ status: "DELIVERED", returnOptions: { customerReturn: true, rto: false } });
    expect(detail.items.find((item) => item.id === itemA.id)).toMatchObject({
      returnedQuantity: 2,
      pendingReturnQuantity: 0,
      returnableQuantity: 1,
    });
    expect(detail.returns).toHaveLength(1);
    expect(
      await db.auditLog.count({ where: { action: { in: ["order.return_created", "order.return_received"] } } }),
    ).toBe(2);
  });

  it("moves the order to RETURNED once every unit is back (immediate inspection)", async () => {
    const ctx = await adminContext();
    const { order, a, b, itemA, itemB } = await deliveredOrder(ctx);
    const first = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Wrong size blouse piece",
      items: [{ orderItemId: itemA.id, quantity: 1 }],
      receive: { items: [{ orderItemId: itemA.id, restockedQuantity: 1, damagedQuantity: 0 }] },
    });
    expect(first.data).toMatchObject({ status: "RECEIVED", orderStatus: "DELIVERED" });

    const rest = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Customer returned the rest",
      items: [
        { orderItemId: itemA.id, quantity: 2 },
        { orderItemId: itemB.id, quantity: 1 },
      ],
      receive: {
        items: [
          { orderItemId: itemB.id, restockedQuantity: 0, damagedQuantity: 1 },
          { orderItemId: itemA.id, restockedQuantity: 2, damagedQuantity: 0 },
        ],
      },
    });
    expect(rest.data).toMatchObject({ status: "RECEIVED", orderStatus: "RETURNED" });

    const detail = await getOrder(order.id);
    expect(detail).toMatchObject({
      status: "RETURNED",
      allowedTransitions: [],
      returnOptions: { customerReturn: false, rto: false },
      paymentSummary: { balanceDue: 0 },
      editability: { items: false, addresses: false, internalNotes: true },
    });
    expect(detail.returnedAt).not.toBeNull();
    expect((await historyOf(order.id)).at(-1)).toMatchObject({
      fromStatus: "DELIVERED",
      toStatus: "RETURNED",
      note: "All items returned and inspected",
      adminId: ctx.adminId,
    });
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 5, damagedQuantity: 0 });
    expect(await inventoryOf(b.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 1 });
    expect((await movementsOf(order.id)).filter((movement) => movement.type === "CUSTOMER_RETURN")).toHaveLength(3);
  });

  it("rejects returning more units than were ordered, counting open returns", async () => {
    const ctx = await adminContext();
    const { order, itemA } = await deliveredOrder(ctx);
    const open = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Does not like the fabric",
      items: [{ orderItemId: itemA.id, quantity: 2 }],
    });

    const tooMany = recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Second request",
      items: [{ orderItemId: itemA.id, quantity: 2 }],
    });
    await expect(tooMany).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(tooMany).rejects.toThrow("Only 1 unit(s) of this item can still be returned (requested 2).");
    await expect(tooMany.catch((error: BusinessRuleError) => error.details)).resolves.toEqual({
      issues: [
        { path: "items.0.quantity", message: "Only 1 unit(s) of this item can still be returned (requested 2)." },
      ],
    });

    // Cancelling the open return frees its units again.
    await cancelReturn(order.id, open.data.id, cancelReturnSchema.parse({ reason: "Customer kept the saree" }), ctx);
    await expect(
      recordReturn(ctx, order.id, {
        type: "CUSTOMER_RETURN",
        reason: "Changed mind",
        items: [{ orderItemId: itemA.id, quantity: 3 }],
      }),
    ).resolves.toMatchObject({ data: { status: "REQUESTED" } });
    await expect(
      recordReturn(ctx, order.id, {
        type: "CUSTOMER_RETURN",
        reason: "One more",
        items: [{ orderItemId: itemA.id, quantity: 1 }],
      }),
    ).rejects.toThrow("All units of this item are already returned or part of an open return.");
  });

  it("receives a return only once (and replays an idempotent receive)", async () => {
    const ctx = await adminContext();
    const { order, a, itemA } = await deliveredOrder(ctx);
    const created = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Damaged in transit",
      items: [{ orderItemId: itemA.id, quantity: 1 }],
    });
    const payload = { items: [{ orderItemId: itemA.id, restockedQuantity: 0, damagedQuantity: 1 }] };
    const key = idempotency("orders.return.receive");

    const first = await receive(ctx, order.id, created.data.id, payload, key);
    const replay = await receive(ctx, order.id, created.data.id, payload, key);
    expect(replay).toMatchObject({ replayed: true, status: 200 });
    expect(replay.data).toEqual(first.data);

    const again = receive(ctx, order.id, created.data.id, payload);
    await expect(again).rejects.toBeInstanceOf(InvalidStateTransitionError);
    await expect(again).rejects.toThrow("This return has already been received.");
    await expect(
      receive(ctx, order.id, created.data.id, payload, { ...key, requestHash: "other" }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);

    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 1 });
    expect((await movementsOf(order.id)).filter((movement) => movement.type === "CUSTOMER_RETURN")).toHaveLength(1);
  });

  it("validates the inspection against the return and changes nothing when it is wrong", async () => {
    const ctx = await adminContext();
    const { order, a, itemA, itemB } = await deliveredOrder(ctx);
    const created = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Not as described",
      items: [{ orderItemId: itemA.id, quantity: 2 }],
    });

    const short = receive(ctx, order.id, created.data.id, {
      items: [{ orderItemId: itemA.id, restockedQuantity: 1, damagedQuantity: 0 }],
    });
    await expect(short).rejects.toBeInstanceOf(ValidationError);
    await expect(short).rejects.toThrow("2 unit(s) were returned: record each one as restocked or damaged (got 1).");
    await expect(
      receive(ctx, order.id, created.data.id, {
        items: [{ orderItemId: itemB.id, restockedQuantity: 1, damagedQuantity: 0 }],
      }),
    ).rejects.toThrow("This item is not part of the return.");

    expect(await db.orderReturn.findUniqueOrThrow({ where: { id: created.data.id } })).toMatchObject({
      status: "REQUESTED",
    });
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 0 });
  });

  it("can be cancelled only while requested", async () => {
    const ctx = await adminContext();
    const { order, itemA, itemB } = await deliveredOrder(ctx);
    const requested = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Wants an exchange",
      items: [{ orderItemId: itemA.id, quantity: 1 }],
    });
    const cancel = cancelReturnSchema.parse({ reason: "Exchange arranged instead" });

    const cancelled = await cancelReturn(order.id, requested.data.id, cancel, ctx);
    expect(cancelled).toMatchObject({
      status: "CANCELLED",
      orderStatus: "DELIVERED",
      notes: "Cancelled: Exchange arranged instead",
    });
    expect(cancelled.cancelledAt).not.toBeNull();
    await expect(cancelReturn(order.id, requested.data.id, cancel, ctx)).rejects.toThrow(
      "This return is already cancelled.",
    );
    await expect(
      receive(ctx, order.id, requested.data.id, {
        items: [{ orderItemId: itemA.id, restockedQuantity: 1, damagedQuantity: 0 }],
      }),
    ).rejects.toThrow("This return was cancelled and cannot be received.");

    const received = await recordReturn(ctx, order.id, {
      type: "CUSTOMER_RETURN",
      reason: "Returned",
      items: [{ orderItemId: itemB.id, quantity: 1 }],
      receive: { items: [{ orderItemId: itemB.id, restockedQuantity: 1, damagedQuantity: 0 }] },
    });
    const cancelReceived = cancelReturn(order.id, received.data.id, cancel, ctx);
    await expect(cancelReceived).rejects.toBeInstanceOf(InvalidStateTransitionError);
    await expect(cancelReceived).rejects.toThrow("This return has already been received and cannot be cancelled.");
    expect(await db.auditLog.count({ where: { action: "order.return_cancelled" } })).toBe(1);
  });

  it("requires a delivered order and items of that order", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 9 });
    const pending = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    const itemId = pending.items[0]!.id;
    const input = {
      type: "CUSTOMER_RETURN" as const,
      reason: "Changed mind",
      items: [{ orderItemId: itemId, quantity: 1 }],
    };

    await expect(recordReturn(ctx, pending.id, input)).rejects.toThrow(
      "A customer return can be recorded only for a delivered order (this order is pending).",
    );
    await advanceOrder(ctx, pending.id, "CONFIRMED", "SHIPPED");
    await expect(recordReturn(ctx, pending.id, input)).rejects.toBeInstanceOf(BusinessRuleError);

    const { order: delivered, itemA } = await deliveredOrder(ctx);
    const foreignItem = recordReturn(ctx, delivered.id, input);
    await expect(foreignItem).rejects.toBeInstanceOf(ValidationError);
    await expect(foreignItem.catch((error: ValidationError) => error.details)).resolves.toEqual({
      issues: [{ path: "items.0.orderItemId", message: "This item is not part of the order." }],
    });
    const foreignShipment = await makeShipment(pending.id, { status: "IN_TRANSIT" });
    await expect(
      recordReturn(ctx, delivered.id, {
        ...input,
        items: [{ orderItemId: itemA.id, quantity: 1 }],
        shipmentId: foreignShipment.id,
      }),
    ).rejects.toThrow("The shipment does not belong to this order.");

    // A return of another order cannot be received or cancelled through this order.
    const created = await recordReturn(ctx, delivered.id, {
      ...input,
      items: [{ orderItemId: itemA.id, quantity: 1 }],
    });
    await expect(
      receive(ctx, pending.id, created.data.id, {
        items: [{ orderItemId: itemA.id, restockedQuantity: 1, damagedQuantity: 0 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      cancelReturn(pending.id, created.data.id, cancelReturnSchema.parse({ reason: "Wrong order" }), ctx),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("serializes concurrent returns and receipts on the same order", async () => {
    const ctx = await adminContext();
    const { order, a, itemA } = await deliveredOrder(ctx);

    // Two requests for 2 of the 3 units each: only one fits.
    const attempts = await Promise.allSettled(
      ["First request", "Second request"].map((reason) =>
        recordReturn(ctx, order.id, {
          type: "CUSTOMER_RETURN",
          reason,
          items: [{ orderItemId: itemA.id, quantity: 2 }],
        }),
      ),
    );
    const created = attempts.filter((result) => result.status === "fulfilled");
    const rejected = attempts.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(BusinessRuleError);
    const returnId = (await db.orderReturn.findFirstOrThrow({ where: { orderId: order.id } })).id;

    // The same inspection submitted twice at once restores stock once.
    const receipts = await Promise.allSettled(
      [1, 2].map(() =>
        receive(ctx, order.id, returnId, {
          items: [{ orderItemId: itemA.id, restockedQuantity: 2, damagedQuantity: 0 }],
        }),
      ),
    );
    expect(receipts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const failedReceipt = receipts.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(failedReceipt?.reason).toBeInstanceOf(InvalidStateTransitionError);
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 4, damagedQuantity: 0 });
    expect((await movementsOf(order.id)).filter((movement) => movement.type === "CUSTOMER_RETURN")).toHaveLength(1);
  });

  it("replays an idempotent return creation", async () => {
    const ctx = await adminContext();
    const { order, itemA } = await deliveredOrder(ctx);
    const key = idempotency("orders.return.create");
    const input = {
      type: "CUSTOMER_RETURN" as const,
      reason: "Duplicate click",
      items: [{ orderItemId: itemA.id, quantity: 1 }],
    };
    const first = await recordReturn(ctx, order.id, input, key);
    const second = await recordReturn(ctx, order.id, input, key);
    expect(second).toMatchObject({ replayed: true, status: 201 });
    expect(second.data).toEqual(first.data);
    expect(await db.orderReturn.count({ where: { orderId: order.id } })).toBe(1);
  });
});

describe("returns to origin (RTO)", () => {
  it("requires a shipped order and restores stock with RETURN_TO_ORIGIN movements", async () => {
    const ctx = await adminContext();
    const { order, a, itemA } = await deliveredOrder(ctx);
    await expect(
      recordReturn(ctx, order.id, { type: "RTO", reason: "Refused", items: [{ orderItemId: itemA.id, quantity: 1 }] }),
    ).rejects.toThrow("A return to origin can be recorded only while the order is shipped (this order is delivered).");

    const { variant } = await makeProduct({ stock: 4 });
    const shipped = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { confirm: true });
    await advanceOrder(ctx, shipped.id, "SHIPPED");
    const item = shipped.items[0]!;
    const rto = await recordReturn(ctx, shipped.id, {
      type: "RTO",
      reason: "Customer not reachable",
      items: [{ orderItemId: item.id, quantity: 2 }],
      receive: { items: [{ orderItemId: item.id, restockedQuantity: 2, damagedQuantity: 0 }] },
    });
    expect(rto.data).toMatchObject({ type: "RTO", status: "RECEIVED", orderStatus: "RETURNED", shipmentId: null });
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 4,
      reservedQuantity: 0,
      availableQuantity: 4,
    });
    expect((await movementsOf(shipped.id)).map((movement) => movement.type)).toEqual([
      "ORDER_RESERVATION",
      "ORDER_SHIPMENT",
      "RETURN_TO_ORIGIN",
    ]);
    expect((await historyOf(shipped.id)).at(-1)).toMatchObject({ fromStatus: "SHIPPED", toStatus: "RETURNED" });

    // The rejected RTO on the delivered order changed nothing.
    expect(await inventoryOf(a.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 0 });
  });

  it("links RTOs to the active shipment and lets units missing from a partial RTO be recorded later", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 4 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { confirm: true });
    const shipment = await makeShipment(order.id, { status: "RTO_DELIVERED" });
    await withTransaction((tx) => markOrderShippedTx(tx, order.id, { adminId: null }));
    const item = order.items[0]!;

    // The parcel came back with one saree missing: only one unit is inspected now.
    const first = await recordReturn(ctx, order.id, {
      type: "RTO",
      reason: "Returned to origin, one saree missing",
      items: [{ orderItemId: item.id, quantity: 1 }],
      receive: { items: [{ orderItemId: item.id, restockedQuantity: 1, damagedQuantity: 0 }] },
    });
    expect(first.data).toMatchObject({ shipmentId: shipment.id, status: "RECEIVED", orderStatus: "SHIPPED" });
    expect(await getOrder(order.id)).toMatchObject({
      status: "SHIPPED",
      allowedTransitions: [],
      returnOptions: { rto: true },
    });

    // The courier event for the same shipment does not open a second return.
    await expect(
      withTransaction((tx) =>
        openRtoReturnTx(tx, { orderId: order.id, shipmentId: shipment.id, reason: "RTO", adminId: null }),
      ),
    ).resolves.toEqual({ returnId: first.data.id, created: false });

    // The courier finds the missing saree: it can still be recorded, which completes the return.
    const rest = await recordReturn(ctx, order.id, {
      type: "RTO",
      reason: "Missing saree delivered back",
      items: [{ orderItemId: item.id, quantity: 1 }],
      receive: { items: [{ orderItemId: item.id, restockedQuantity: 0, damagedQuantity: 1 }] },
    });
    expect(rest.data).toMatchObject({ shipmentId: shipment.id, orderStatus: "RETURNED" });
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 3,
      damagedQuantity: 1,
      reservedQuantity: 0,
    });

    // Duplicates are still impossible: nothing is left to return.
    await expect(
      recordReturn(ctx, order.id, { type: "RTO", reason: "Duplicate", items: [{ orderItemId: item.id, quantity: 1 }] }),
    ).rejects.toThrow(/A return to origin can be recorded only while the order is shipped/);
  });

  it("rejects a manual RTO for units the courier's RTO already covers", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 4 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { confirm: true });
    const shipment = await makeShipment(order.id, { status: "RTO_DELIVERED" });
    await withTransaction((tx) =>
      openRtoReturnTx(tx, { orderId: order.id, shipmentId: shipment.id, reason: "Refused by customer", adminId: null }),
    );
    const duplicate = recordReturn(ctx, order.id, {
      type: "RTO",
      reason: "Recorded twice",
      items: [{ orderItemId: order.items[0]!.id, quantity: 1 }],
    });
    await expect(duplicate).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(duplicate).rejects.toThrow("All units of this item are already returned or part of an open return.");
    expect((await getOrder(order.id)).returnOptions).toEqual({ customerReturn: false, rto: false });
  });
});
