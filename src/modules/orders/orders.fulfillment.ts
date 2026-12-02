import "server-only";

import type { ShipmentStatus } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { BusinessRuleError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";

import { statusPhrase } from "./order-workflow.rules";
import { actorContext, clip, deliverOrderStep, lockOrder, shipOrderStep } from "./orders.core";
import { insertReturn, loadReturnState } from "./returns.core";

/**
 * Order transitions driven by the shipping module (courier tracking, manual shipment events).
 * Every helper runs inside the caller's transaction, locks the order row first and is idempotent,
 * so duplicate or out-of-order tracking events never deduct stock twice or regress the order.
 */

export interface FulfillmentOptions {
  /** null for system actors (webhooks, scheduled sync). */
  adminId: string | null;
  /** Note stored on the order status history. */
  note?: string;
  /** When it happened (e.g. the courier event time); defaults to now. */
  at?: Date;
}

/**
 * Parcel handed over to the courier. SHIPPED/DELIVERED/RETURNED: no-op. CONFIRMED/PACKED: deducts
 * stock (once per item) and moves the order to SHIPPED. PENDING/CANCELLED: BusinessRuleError.
 */
export async function markOrderShippedTx(
  tx: Tx,
  orderId: string,
  opts: FulfillmentOptions,
): Promise<{ changed: boolean }> {
  const order = await lockOrder(tx, orderId);
  if (order.status === "SHIPPED" || order.status === "DELIVERED" || order.status === "RETURNED")
    return { changed: false };
  if (order.status !== "CONFIRMED" && order.status !== "PACKED") {
    throw new BusinessRuleError(`Order ${order.orderNumber} is ${statusPhrase(order.status)} and cannot be shipped.`);
  }
  await shipOrderStep(tx, order, { ctx: actorContext(opts.adminId), note: opts.note ?? null, at: opts.at });
  return { changed: true };
}

/**
 * Parcel delivered. DELIVERED/RETURNED: no-op. CONFIRMED/PACKED: shipped first (stock deducted once),
 * then DELIVERED. SHIPPED → DELIVERED. PENDING/CANCELLED: BusinessRuleError.
 */
export async function markOrderDeliveredTx(
  tx: Tx,
  orderId: string,
  opts: FulfillmentOptions,
): Promise<{ changed: boolean }> {
  const order = await lockOrder(tx, orderId);
  if (order.status === "DELIVERED" || order.status === "RETURNED") return { changed: false };
  if (order.status !== "CONFIRMED" && order.status !== "PACKED" && order.status !== "SHIPPED") {
    throw new BusinessRuleError(`Order ${order.orderNumber} is ${statusPhrase(order.status)} and cannot be delivered.`);
  }
  const ctx = actorContext(opts.adminId);
  if (order.status !== "SHIPPED") {
    await shipOrderStep(tx, order, { ctx, note: opts.note ?? null, at: opts.at });
  }
  await deliverOrderStep(tx, order, { ctx, note: opts.note ?? null, at: opts.at });
  return { changed: true };
}

/**
 * Opens a REQUESTED RTO return for every unit that is still returnable, for inspection when the parcel
 * is back. Idempotent per shipment: an existing non-cancelled RTO return of the shipment (or an RTO
 * return the admin already recorded for the order without a shipment, which is then linked) is
 * returned instead. A CONFIRMED/PACKED order is first marked SHIPPED (the parcel left the shop).
 */
export async function openRtoReturnTx(
  tx: Tx,
  input: { orderId: string; shipmentId: string; reason: string; adminId: string | null },
): Promise<{ returnId: string; created: boolean }> {
  const order = await lockOrder(tx, input.orderId);
  const shipment = await tx.shipment.findUnique({ where: { id: input.shipmentId }, select: { orderId: true } });
  if (!shipment || shipment.orderId !== order.id) {
    throw new BusinessRuleError("The shipment does not belong to this order.");
  }

  const forShipment = await tx.orderReturn.findFirst({
    where: { orderId: order.id, shipmentId: input.shipmentId, type: "RTO", status: { not: "CANCELLED" } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (forShipment) return { returnId: forShipment.id, created: false };

  const unlinked = await tx.orderReturn.findFirst({
    where: { orderId: order.id, shipmentId: null, type: "RTO", status: { not: "CANCELLED" } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (unlinked) {
    await tx.orderReturn.update({
      where: { id: unlinked.id },
      data: { shipmentId: input.shipmentId },
      select: { id: true },
    });
    return { returnId: unlinked.id, created: false };
  }

  const ctx = actorContext(input.adminId);
  if (order.status === "CONFIRMED" || order.status === "PACKED") {
    await shipOrderStep(tx, order, { ctx, note: "Parcel handed over to the courier" });
  }
  if (order.status !== "SHIPPED") {
    throw new BusinessRuleError(
      `Order ${order.orderNumber} is ${statusPhrase(order.status)}; a return to origin can be opened only for a shipped order.`,
    );
  }

  const state = await loadReturnState(tx, order.id);
  const lines = [...state.entries()]
    .filter(([, item]) => item.returnable > 0)
    .map(([orderItemId, item]) => ({ orderItemId, quantity: item.returnable }));
  if (lines.length === 0) throw new BusinessRuleError("Every item of this order is already part of a return.");

  const reason = clip(input.reason, 500) ?? "Returned to origin by the courier";
  const created = await insertReturn(tx, {
    orderId: order.id,
    type: "RTO",
    reason,
    shipmentId: input.shipmentId,
    lines,
  });
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  await recordAudit(tx, ctx, {
    action: "order.return_created",
    entityType: "order_return",
    entityId: created.id,
    summary: `Return to origin opened for order ${order.orderNumber}: ${units} unit(s) awaiting inspection`,
    changes: { orderId: order.id, type: "RTO", shipmentId: input.shipmentId, units, reason },
  });
  return { returnId: created.id, created: true };
}

/** Updates the order's denormalized `shipment_status` (null when the order has no active shipment). */
export async function setOrderShipmentStatusTx(tx: Tx, orderId: string, status: ShipmentStatus | null): Promise<void> {
  const order = await lockOrder(tx, orderId);
  await tx.order.update({ where: { id: order.id }, data: { shipmentStatus: status }, select: { id: true } });
}
