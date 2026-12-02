import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import type { Db, Tx } from "@/lib/db";
import { BusinessRuleError, InvalidStateTransitionError, NotFoundError } from "@/lib/errors";
import { type AuditAction, recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import type { CustomerEmailType } from "@/modules/notifications/notifications.types";
import {
  lockInventoryRows,
  type OrderStockLine,
  releaseOrderReservation,
  reserveForOrder,
  shipOrderItems,
} from "@/modules/inventory/inventory.core";
import { findOpenPaymentLink, OPEN_LINK_MESSAGES } from "@/modules/razorpay/payment-links.core";

import { isSellable, ORDER_STATUS_LABELS, phoneCheckMessage, statusPhrase } from "./order-workflow.rules";
import { canTransition, holdsReservation, type OrderStatusValue } from "./orders.rules";

/**
 * Order transaction primitives shared by the orders services, returns and the shipping integration.
 * Every status change goes through a `*Step` function, which validates the transition, applies the
 * stock side effects, updates the order, appends an `order_status_history` row and an audit entry.
 * Callers must hold the order row lock (`lockOrder`) and pass the locked order; steps update
 * `order.status` in place so several steps can be chained in one transaction.
 */

export interface LockedOrder {
  id: string;
  orderNumber: string;
  status: OrderStatusValue;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a syntactically valid UUID (avoids database cast errors for malformed ids). */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** Locks the order row (SELECT … FOR UPDATE) and returns its current status. */
export async function lockOrder(tx: Tx, orderId: string): Promise<LockedOrder> {
  if (!isUuid(orderId)) throw new NotFoundError("Order");
  const rows = await tx.$queryRaw<{ id: string; order_number: string; status: OrderStatusValue }[]>`
    SELECT id, order_number, status::text AS status FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError("Order");
  return { id: row.id, orderNumber: row.order_number, status: row.status };
}

/** Context for actions triggered by other modules (adminId null = system, e.g. courier tracking). */
export function actorContext(adminId: string | null): ServiceContext {
  return { adminId, requestId: adminId ? "order-fulfillment" : "system" };
}

/** Truncates optional free text to a column limit (empty → null). */
export function clip(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** "Kanjivaram Silk (Red)" — product name plus variant name when it is not the default variant. */
export function itemDisplayName(productName: string, variantName: string | null): string {
  return variantName ? `${productName} (${variantName})` : productName;
}

/** The order's non-cancelled shipment (shipments.active_for_order_id = order id), if any. */
export async function findActiveShipment(client: Db, orderId: string) {
  return client.shipment.findUnique({
    where: { activeForOrderId: orderId },
    select: {
      id: true,
      status: true,
      provider: true,
      courierName: true,
      awbNumber: true,
      trackingUrl: true,
      codAmount: true,
    },
  });
}

/** Stock lines (one per order item) for the inventory core. */
export async function loadStockLines(client: Db, orderId: string): Promise<OrderStockLine[]> {
  const items = await client.orderItem.findMany({
    where: { orderId },
    select: { id: true, variantId: true, quantity: true, productName: true, variantName: true, sku: true },
    orderBy: { id: "asc" },
  });
  return items.map((item) => ({
    orderItemId: item.id,
    variantId: item.variantId,
    quantity: item.quantity,
    sku: item.sku,
    name: itemDisplayName(item.productName, item.variantName),
  }));
}

/** Throws a BusinessRuleError listing order lines whose product or variant can no longer be sold. */
export async function assertStockLinesSellable(client: Db, lines: OrderStockLine[]): Promise<void> {
  if (lines.length === 0) return;
  const variants = await client.productVariant.findMany({
    where: { id: { in: lines.map((line) => line.variantId) } },
    select: { id: true, status: true, product: { select: { status: true } } },
  });
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const unsellable = lines.filter((line) => {
    const variant = byId.get(line.variantId);
    return !variant || !isSellable(variant.product.status, variant.status);
  });
  if (unsellable.length === 0) return;
  const names = unsellable.map((line) => `"${line.name ?? line.sku ?? line.variantId}"`).join(", ");
  throw new BusinessRuleError(
    `${names} ${unsellable.length === 1 ? "is" : "are"} no longer available for sale. Edit the order to remove ${unsellable.length === 1 ? "it" : "them"}.`,
    {
      details: {
        items: unsellable.map((line) => ({ orderItemId: line.orderItemId, variantId: line.variantId, sku: line.sku })),
      },
    },
  );
}

export interface StepOptions {
  ctx: ServiceContext;
  /** Note stored on the status history row. */
  note?: string | null;
  /** When the step happened (defaults to now), e.g. the courier event time. */
  at?: Date;
  /** False: no customer email for this step (an unpaid website order that ran out of time). */
  notifyCustomer?: boolean;
}

function assertTransition(order: LockedOrder, to: OrderStatusValue): void {
  if (order.status === to) {
    throw new InvalidStateTransitionError(`Order ${order.orderNumber} is already ${statusPhrase(to)}.`);
  }
  if (!canTransition(order.status, to)) {
    throw new InvalidStateTransitionError(
      `Order ${order.orderNumber} is ${statusPhrase(order.status)} and cannot be changed to ${statusPhrase(to)}.`,
    );
  }
}

async function moveStatus(
  tx: Tx,
  order: LockedOrder,
  to: OrderStatusValue,
  data: Prisma.OrderUpdateInput,
  options: StepOptions,
  audit: { action?: AuditAction; changes?: Record<string, unknown> } = {},
): Promise<void> {
  const from = order.status;
  await tx.order.update({ where: { id: order.id }, data: { ...data, status: to }, select: { id: true } });
  await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      fromStatus: from,
      toStatus: to,
      note: clip(options.note, 500),
      adminId: options.ctx.adminId,
    },
    select: { id: true },
  });
  await recordAudit(tx, options.ctx, {
    action: audit.action ?? "order.status_changed",
    entityType: "order",
    entityId: order.id,
    summary: `Order ${order.orderNumber}: ${ORDER_STATUS_LABELS[from]} → ${ORDER_STATUS_LABELS[to]}`,
    changes: { status: { from, to }, ...audit.changes },
  });
  const email = STATUS_EMAILS[to];
  if (email && options.notifyCustomer !== false) await queueOrderEmail(tx, { type: email, orderId: order.id });
  order.status = to;
}

/** The customer email for reaching each status (returns are announced by the returns emails). */
const STATUS_EMAILS: Partial<Record<OrderStatusValue, CustomerEmailType>> = {
  CONFIRMED: "ORDER_CONFIRMED",
  PACKED: "ORDER_PACKED",
  SHIPPED: "ORDER_SHIPPED",
  DELIVERED: "ORDER_DELIVERED",
  CANCELLED: "ORDER_CANCELLED",
};

/**
 * PENDING → CONFIRMED. Locks the inventory rows (variant-id order), re-checks that every line is
 * still sellable, then reserves stock for every line (InsufficientStockError when short).
 * AWAITING_PAYMENT → CONFIRMED (the customer paid): the stock is already held, and a paid order is never
 * refused because a product went off sale meanwhile.
 */
export async function confirmOrderStep(tx: Tx, order: LockedOrder, options: StepOptions): Promise<void> {
  assertTransition(order, "CONFIRMED");
  if (order.status === "AWAITING_PAYMENT") {
    await moveStatus(tx, order, "CONFIRMED", { confirmedAt: options.at ?? new Date() }, options);
    return;
  }
  const lines = await loadStockLines(tx, order.id);
  await lockInventoryRows(
    tx,
    lines.map((line) => line.variantId),
  );
  await assertStockLinesSellable(tx, lines);
  await reserveForOrder(tx, { orderId: order.id, lines, adminId: options.ctx.adminId });
  await moveStatus(tx, order, "CONFIRMED", { confirmedAt: options.at ?? new Date() }, options);
}

/**
 * PENDING → AWAITING_PAYMENT (a website order paid online): reserves the stock like a confirmation does,
 * so nobody else can buy the last piece while the customer pays, until `dueAt`.
 */
export async function awaitPaymentStep(
  tx: Tx,
  order: LockedOrder,
  options: StepOptions & { dueAt: Date },
): Promise<void> {
  assertTransition(order, "AWAITING_PAYMENT");
  const lines = await loadStockLines(tx, order.id);
  await lockInventoryRows(
    tx,
    lines.map((line) => line.variantId),
  );
  await assertStockLinesSellable(tx, lines);
  await reserveForOrder(tx, { orderId: order.id, lines, adminId: options.ctx.adminId });
  await moveStatus(tx, order, "AWAITING_PAYMENT", { paymentDueAt: options.dueAt }, options);
}

/**
 * A website cash on delivery order whose phone was not verified is packed or handed to a courier only
 * after the owner called the customer (also a database check).
 */
export async function assertPhoneChecked(client: Db, order: { id: string; orderNumber: string }): Promise<void> {
  const row = await client.order.findUnique({
    where: { id: order.id },
    select: { phoneCheckRequired: true, phoneCheckedAt: true, customerName: true, customerPhone: true },
  });
  if (row?.phoneCheckRequired && !row.phoneCheckedAt) {
    throw new BusinessRuleError(phoneCheckMessage(order.orderNumber, row.customerName, row.customerPhone));
  }
}

/** CONFIRMED → PACKED. */
export async function packOrderStep(tx: Tx, order: LockedOrder, options: StepOptions): Promise<void> {
  assertTransition(order, "PACKED");
  await assertPhoneChecked(tx, order);
  await moveStatus(tx, order, "PACKED", { packedAt: options.at ?? new Date() }, options);
}

/** CONFIRMED/PACKED → SHIPPED: deducts physical stock and consumes the reservation (once per item). */
export async function shipOrderStep(tx: Tx, order: LockedOrder, options: StepOptions): Promise<void> {
  assertTransition(order, "SHIPPED");
  await assertPhoneChecked(tx, order);
  const lines = await loadStockLines(tx, order.id);
  await shipOrderItems(tx, { orderId: order.id, lines, adminId: options.ctx.adminId });
  await moveStatus(tx, order, "SHIPPED", { shippedAt: options.at ?? new Date() }, options);
}

/** SHIPPED → DELIVERED (stock was already deducted at handover). */
export async function deliverOrderStep(tx: Tx, order: LockedOrder, options: StepOptions): Promise<void> {
  if (order.status !== "SHIPPED") {
    throw new InvalidStateTransitionError(
      `Order ${order.orderNumber} is ${statusPhrase(order.status)}; only shipped orders can be marked as delivered.`,
    );
  }
  await moveStatus(tx, order, "DELIVERED", { deliveredAt: options.at ?? new Date() }, options);
}

/**
 * PENDING/CONFIRMED/PACKED → CANCELLED. Releases reservations when stock is held. The caller must
 * have verified that no active shipment exists, and an open payment link is refused. Payments are
 * untouched (refunds are explicit). An issued invoice is cancelled with the order (the owner's choice,
 * 30 Nov 2026; a GST return already filed may still need a credit note): its number is returned.
 */
export async function cancelOrderStep(
  tx: Tx,
  order: LockedOrder,
  options: StepOptions & { reason: string },
): Promise<{ cancelledInvoiceNumber: string | null }> {
  assertTransition(order, "CANCELLED");
  const reason = clip(options.reason, 500);
  if (!reason) throw new BusinessRuleError("A cancellation reason is required.");
  // The customer could still pay an open payment link for an order that no longer exists.
  if (await findOpenPaymentLink(tx, order.id)) throw new InvalidStateTransitionError(OPEN_LINK_MESSAGES.cancelOrder);
  if (holdsReservation(order.status)) {
    const lines = await loadStockLines(tx, order.id);
    await releaseOrderReservation(tx, {
      orderId: order.id,
      lines,
      adminId: options.ctx.adminId,
      reason: clip(`Order cancelled: ${reason}`, 500) ?? "Order cancelled",
    });
  }
  const note = options.note ? `${reason} — ${options.note}` : reason;
  const cancelledAt = options.at ?? new Date();
  await moveStatus(
    tx,
    order,
    "CANCELLED",
    { cancelledAt, cancellationReason: reason },
    { ...options, note },
    { action: "order.cancelled", changes: { reason } },
  );
  // Invoices change only under the order's lock, which the caller holds.
  const invoice = await tx.invoice.findUnique({
    where: { activeForOrderId: order.id },
    select: { id: true, invoiceNumber: true },
  });
  if (!invoice) return { cancelledInvoiceNumber: null };
  const invoiceReason = clip(`Order cancelled: ${reason}`, 500) ?? "Order cancelled";
  await tx.invoice.update({
    where: { id: invoice.id },
    data: { status: "CANCELLED", activeForOrderId: null, cancelledAt, cancellationReason: invoiceReason },
  });
  await recordAudit(tx, options.ctx, {
    action: "invoice.cancelled",
    entityType: "invoice",
    entityId: invoice.id,
    summary: `Cancelled invoice ${invoice.invoiceNumber} with order ${order.orderNumber}`,
    changes: {
      orderId: order.id,
      invoiceNumber: invoice.invoiceNumber,
      status: { from: "ISSUED", to: "CANCELLED" },
      reason: invoiceReason,
    },
  });
  return { cancelledInvoiceNumber: invoice.invoiceNumber };
}

/** SHIPPED/DELIVERED → RETURNED (only from the returns workflow, once every unit is back). */
export async function markReturnedStep(tx: Tx, order: LockedOrder, options: StepOptions): Promise<void> {
  assertTransition(order, "RETURNED");
  await moveStatus(tx, order, "RETURNED", { returnedAt: options.at ?? new Date() }, options);
}
