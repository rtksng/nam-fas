import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import type { Db, Tx } from "@/lib/db";
import { InvalidStateTransitionError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import { lockInventoryRows, restockReturnItem } from "@/modules/inventory/inventory.core";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";

import { clip, type LockedOrder, markReturnedStep } from "./orders.core";
import type { OrderReturnDto } from "./orders.types";
import {
  computeReturnState,
  type ItemReturnState,
  isFullyReturned,
  type ReceiveLine,
  type ReturnedUnits,
  validateReceiveLines,
} from "./returns.rules";

/**
 * Return transaction primitives (used by the returns service and the shipping integration).
 * Callers hold the order row lock; every return operation on an order is serialized by that lock.
 */

export const RETURN_TYPE_LABELS = { CUSTOMER_RETURN: "customer return", RTO: "return to origin" } as const;

export const returnSelect = {
  id: true,
  orderId: true,
  shipmentId: true,
  type: true,
  status: true,
  reason: true,
  notes: true,
  requestedAt: true,
  receivedAt: true,
  cancelledAt: true,
  createdAt: true,
  items: {
    select: {
      id: true,
      orderItemId: true,
      quantity: true,
      restockedQuantity: true,
      damagedQuantity: true,
      orderItem: { select: { productName: true, variantName: true, sku: true } },
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderReturnSelect;

export type ReturnRow = Prisma.OrderReturnGetPayload<{ select: typeof returnSelect }>;

/** Maps a return row (selected with `returnSelect`) to its DTO. */
export function toReturnDto(row: ReturnRow): OrderReturnDto {
  return {
    id: row.id,
    orderId: row.orderId,
    shipmentId: row.shipmentId,
    type: row.type,
    status: row.status,
    reason: row.reason,
    notes: row.notes,
    requestedAt: row.requestedAt.toISOString(),
    receivedAt: row.receivedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    items: row.items.map((item) => ({
      id: item.id,
      orderItemId: item.orderItemId,
      productName: item.orderItem.productName,
      variantName: item.orderItem.variantName,
      sku: item.orderItem.sku,
      quantity: item.quantity,
      restockedQuantity: item.restockedQuantity,
      damagedQuantity: item.damagedQuantity,
    })),
  };
}

/** Reads a return (with items) as a DTO. */
export async function readReturnDto(client: Db, returnId: string): Promise<OrderReturnDto> {
  const row = await client.orderReturn.findUnique({ where: { id: returnId }, select: returnSelect });
  if (!row) throw new NotFoundError("Return");
  return toReturnDto(row);
}

/** Ordered / requested / received / returnable units per order item. */
export async function loadReturnState(client: Db, orderId: string): Promise<Map<string, ItemReturnState>> {
  const items = await client.orderItem.findMany({
    where: { orderId },
    select: { id: true, quantity: true },
    orderBy: { id: "asc" },
  });
  const returned = await client.orderReturnItem.findMany({
    where: { orderReturn: { orderId } },
    select: { orderItemId: true, quantity: true, orderReturn: { select: { status: true } } },
  });
  const units: ReturnedUnits[] = returned.map((entry) => ({
    orderItemId: entry.orderItemId,
    quantity: entry.quantity,
    status: entry.orderReturn.status,
  }));
  return computeReturnState(items, units);
}

/** Inserts a REQUESTED return with its items (quantities must already be validated). */
export async function insertReturn(
  tx: Tx,
  input: {
    orderId: string;
    type: "CUSTOMER_RETURN" | "RTO";
    reason: string;
    notes?: string | null;
    shipmentId?: string | null;
    lines: readonly { orderItemId: string; quantity: number }[];
  },
): Promise<{ id: string }> {
  return tx.orderReturn.create({
    data: {
      orderId: input.orderId,
      type: input.type,
      reason: clip(input.reason, 500) ?? "Return",
      notes: input.notes ?? null,
      shipmentId: input.shipmentId ?? null,
      items: { create: input.lines.map((line) => ({ orderItemId: line.orderItemId, quantity: line.quantity })) },
    },
    select: { id: true },
  });
}

/** Appends a paragraph to free-text notes. */
export function appendNote(existing: string | null, addition: string | null | undefined): string | null {
  const extra = addition?.trim();
  if (!extra) return existing;
  return existing ? `${existing}\n\n${extra}` : extra;
}

/**
 * REQUESTED → RECEIVED after inspection: restores good units to sellable stock and damaged units to
 * the damaged bucket (CUSTOMER_RETURN / RETURN_TO_ORIGIN movements, once per return item), records the
 * inspected quantities and, when every ordered unit is back, moves the order to RETURNED.
 */
export async function receiveReturnTx(
  tx: Tx,
  input: {
    order: LockedOrder;
    returnId: string;
    lines: readonly ReceiveLine[];
    notes?: string | null;
    ctx: ServiceContext;
  },
): Promise<void> {
  const { order, ctx } = input;
  const record = await tx.orderReturn.findUnique({
    where: { id: input.returnId },
    select: {
      id: true,
      orderId: true,
      type: true,
      status: true,
      reason: true,
      notes: true,
      items: {
        select: { id: true, orderItemId: true, quantity: true, orderItem: { select: { variantId: true } } },
        orderBy: { id: "asc" },
      },
    },
  });
  if (!record || record.orderId !== order.id) throw new NotFoundError("Return");
  if (record.status !== "REQUESTED") {
    throw new InvalidStateTransitionError(
      record.status === "RECEIVED"
        ? "This return has already been received."
        : "This return was cancelled and cannot be received.",
    );
  }

  const issues = validateReceiveLines(record.items, input.lines);
  if (issues.length > 0) {
    throw new ValidationError(
      issues[0]!.message,
      issues.map((issue) => ({
        path: issue.index === undefined ? "items" : `items.${issue.index}`,
        message: issue.message,
      })),
    );
  }

  await lockInventoryRows(
    tx,
    record.items.map((item) => item.orderItem.variantId),
  );
  const byItem = new Map(input.lines.map((line) => [line.orderItemId, line]));
  const movementType = record.type === "RTO" ? "RETURN_TO_ORIGIN" : "CUSTOMER_RETURN";
  let restocked = 0;
  let damaged = 0;
  for (const item of record.items) {
    const line = byItem.get(item.orderItemId)!;
    await restockReturnItem(tx, {
      orderId: order.id,
      orderItemId: item.orderItemId,
      returnItemId: item.id,
      variantId: item.orderItem.variantId,
      type: movementType,
      restocked: line.restockedQuantity,
      damaged: line.damagedQuantity,
      reason: clip(`Return received (${RETURN_TYPE_LABELS[record.type]}): ${record.reason}`, 500) ?? undefined,
      adminId: ctx.adminId,
    });
    await tx.orderReturnItem.update({
      where: { id: item.id },
      data: { restockedQuantity: line.restockedQuantity, damagedQuantity: line.damagedQuantity },
      select: { id: true },
    });
    restocked += line.restockedQuantity;
    damaged += line.damagedQuantity;
  }

  const receivedAt = new Date();
  await tx.orderReturn.update({
    where: { id: record.id },
    data: {
      status: "RECEIVED",
      receivedAt,
      notes: appendNote(record.notes, input.notes ? `Inspection: ${input.notes}` : null),
    },
    select: { id: true },
  });
  await recordAudit(tx, ctx, {
    action: "order.return_received",
    entityType: "order_return",
    entityId: record.id,
    summary: `Return received for order ${order.orderNumber}: ${restocked} unit(s) restocked, ${damaged} damaged`,
    changes: { orderId: order.id, type: record.type, restocked, damaged },
  });
  // Customer returns only: a parcel the courier brought back (RTO) is the shop's business.
  if (record.type === "CUSTOMER_RETURN") {
    await queueOrderEmail(tx, {
      type: "RETURN_RECEIVED",
      orderId: order.id,
      keyParts: [record.id],
      payload: { returnId: record.id },
    });
  }

  const state = await loadReturnState(tx, order.id);
  if (isFullyReturned(state)) {
    await markReturnedStep(tx, order, { ctx, note: "All items returned and inspected", at: receivedAt });
  }
}
