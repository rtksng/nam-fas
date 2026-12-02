import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, InvalidStateTransitionError, NotFoundError, ValidationError } from "@/lib/errors";
import { type IdempotencyContext, type IdempotentResult, runIdempotent } from "@/lib/idempotency";
import { recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";

import { RETURN_REQUIRED_STATUS, statusPhrase } from "./order-workflow.rules";
import { findActiveShipment, lockOrder } from "./orders.core";
import type { CancelReturn, CreateReturn, ReceiveReturn } from "./orders.schemas";
import type { OrderReturnResultDto } from "./orders.types";
import {
  appendNote,
  insertReturn,
  loadReturnState,
  readReturnDto,
  RETURN_TYPE_LABELS,
  receiveReturnTx,
} from "./returns.core";
import { validateReturnLines } from "./returns.rules";

/**
 * Customer returns and RTOs (docs/lifecycles.md §5): REQUESTED → RECEIVED (stock restored per
 * inspected unit) or REQUESTED → CANCELLED. Every operation locks the order row first.
 */

/**
 * Records a return. CUSTOMER_RETURN requires a DELIVERED order, RTO a SHIPPED order; quantities may not
 * exceed what is still returnable per item. With `receive`, the inspection is recorded immediately.
 */
export async function createReturn(
  orderId: string,
  input: CreateReturn,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<OrderReturnResultDto>> {
  return withTransaction((tx) => runIdempotent(tx, opts.idempotency, () => createReturnTx(tx, orderId, input, ctx)));
}

/** `createReturn` inside the caller's transaction (also an accepted website return request). */
export async function createReturnTx(
  tx: Tx,
  orderId: string,
  input: CreateReturn,
  ctx: ServiceContext,
): Promise<OrderReturnResultDto> {
  const order = await lockOrder(tx, orderId);
  const requiredStatus = RETURN_REQUIRED_STATUS[input.type];
  if (order.status !== requiredStatus) {
    throw new BusinessRuleError(
      input.type === "RTO"
        ? `A return to origin can be recorded only while the order is shipped (this order is ${statusPhrase(order.status)}).`
        : `A customer return can be recorded only for a delivered order (this order is ${statusPhrase(order.status)}).`,
    );
  }

  let shipmentId = input.shipmentId ?? null;
  if (shipmentId) {
    const shipment = await tx.shipment.findUnique({ where: { id: shipmentId }, select: { orderId: true } });
    if (!shipment || shipment.orderId !== order.id) {
      throw new ValidationError("The shipment does not belong to this order.", [
        { path: "shipmentId", message: "The shipment does not belong to this order." },
      ]);
    }
  } else if (input.type === "RTO") {
    shipmentId = (await findActiveShipment(tx, order.id))?.id ?? null;
  }
  // Duplicates are prevented per unit (Σ non-cancelled return units ≤ ordered, checked below), not
  // per shipment: units missing from a first, partial RTO must remain recordable, otherwise the
  // order could never reach RETURNED (and, with its shipment still active, never be delivered).

  const state = await loadReturnState(tx, order.id);
  const issues = validateReturnLines(state, input.items);
  if (issues.length > 0) {
    const fieldIssues = issues.map((issue) => ({
      path:
        issue.index === undefined
          ? "items"
          : `items.${issue.index}.${issue.kind === "unknown_item" || issue.kind === "duplicate_item" ? "orderItemId" : "quantity"}`,
      message: issue.message,
    }));
    if (issues.some((issue) => issue.kind !== "exceeds_returnable")) {
      throw new ValidationError(issues[0]!.message, fieldIssues);
    }
    throw new BusinessRuleError(issues[0]!.message, { details: { issues: fieldIssues } });
  }

  const created = await insertReturn(tx, {
    orderId: order.id,
    type: input.type,
    reason: input.reason,
    notes: input.notes ?? null,
    shipmentId,
    lines: input.items,
  });
  const units = input.items.reduce((sum, item) => sum + item.quantity, 0);
  await recordAudit(tx, ctx, {
    action: "order.return_created",
    entityType: "order_return",
    entityId: created.id,
    summary: `${input.type === "RTO" ? "Return to origin" : "Customer return"} recorded for order ${order.orderNumber}: ${units} unit(s)`,
    changes: { orderId: order.id, type: input.type, units, reason: input.reason },
  });

  if (input.receive) {
    // Queues the "return received" email.
    await receiveReturnTx(tx, { order, returnId: created.id, lines: input.receive.items, ctx });
  } else if (input.type === "CUSTOMER_RETURN") {
    await queueOrderEmail(tx, {
      type: "RETURN_REQUESTED",
      orderId: order.id,
      keyParts: [created.id],
      payload: { returnId: created.id },
    });
  }
  return { ...(await readReturnDto(tx, created.id)), orderStatus: order.status };
}

/**
 * Marks a REQUESTED return as RECEIVED after inspection: restocked units become sellable, damaged
 * units are recorded as damaged; the order becomes RETURNED once every ordered unit is back.
 */
export async function receiveReturn(
  orderId: string,
  returnId: string,
  input: ReceiveReturn,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<OrderReturnResultDto>> {
  return withTransaction((tx) =>
    runIdempotent(
      tx,
      opts.idempotency,
      async () => {
        const order = await lockOrder(tx, orderId);
        await receiveReturnTx(tx, { order, returnId, lines: input.items, notes: input.notes ?? null, ctx });
        return { ...(await readReturnDto(tx, returnId)), orderStatus: order.status };
      },
      200,
    ),
  );
}

/** Cancels a REQUESTED return (nothing was restocked); the reason is kept in the return notes. */
export async function cancelReturn(
  orderId: string,
  returnId: string,
  input: CancelReturn,
  ctx: ServiceContext,
): Promise<OrderReturnResultDto> {
  return withTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    const record = await tx.orderReturn.findUnique({
      where: { id: returnId },
      select: { id: true, orderId: true, type: true, status: true, notes: true },
    });
    if (!record || record.orderId !== order.id) throw new NotFoundError("Return");
    if (record.status !== "REQUESTED") {
      throw new InvalidStateTransitionError(
        record.status === "RECEIVED"
          ? "This return has already been received and cannot be cancelled."
          : "This return is already cancelled.",
      );
    }
    await tx.orderReturn.update({
      where: { id: record.id },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        notes: appendNote(record.notes, `Cancelled: ${input.reason}`),
      },
      select: { id: true },
    });
    await recordAudit(tx, ctx, {
      action: "order.return_cancelled",
      entityType: "order_return",
      entityId: record.id,
      summary: `Cancelled ${RETURN_TYPE_LABELS[record.type]} for order ${order.orderNumber}`,
      changes: { orderId: order.id, reason: input.reason },
    });
    return { ...(await readReturnDto(tx, record.id)), orderStatus: order.status };
  });
}
