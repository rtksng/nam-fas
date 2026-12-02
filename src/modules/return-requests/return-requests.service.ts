import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import { InvalidStateTransitionError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { isUuid, itemDisplayName } from "@/modules/orders/orders.core";
import { createReturnSchema } from "@/modules/orders/orders.schemas";
import { createReturnTx } from "@/modules/orders/returns.service";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";

import { parseRequestItems, RETURN_REQUEST_REASON_LABELS } from "./return-requests.rules";
import type { DeclineReturnRequest } from "./return-requests.schemas";
import type { ReturnRequestDto } from "./return-requests.types";

/**
 * Website return requests in the admin app (storefront plan §6, step 7):
 * - the owner is emailed about each new request (the checkout worker, within a minute);
 * - accepting one records the customer return in the same transaction (returns module: REQUESTED, the
 *   "return requested" email, then pickup, receiving and the refund as for any return);
 * - declining one needs a reason, which the customer gets by email ("return declined");
 * - a decided request never changes (also a database rule).
 */

const requestSelect = {
  id: true,
  orderId: true,
  status: true,
  reason: true,
  details: true,
  items: true,
  decisionNote: true,
  orderReturnId: true,
  createdAt: true,
  decidedAt: true,
  photos: { select: { id: true, width: true, height: true, sizeBytes: true }, orderBy: { createdAt: "asc" } },
} satisfies Prisma.ReturnRequestSelect;

type RequestRow = Prisma.ReturnRequestGetPayload<{ select: typeof requestSelect }>;

async function toDtos(client: Db, rows: RequestRow[]): Promise<ReturnRequestDto[]> {
  const ids = [...new Set(rows.flatMap((row) => parseRequestItems(row.items).map((item) => item.orderItemId)))];
  const names = ids.length
    ? await client.orderItem.findMany({
        where: { id: { in: ids } },
        select: { id: true, productName: true, variantName: true },
      })
    : [];
  const byId = new Map(names.map((item) => [item.id, itemDisplayName(item.productName, item.variantName)]));
  return rows.map((row) => ({
    id: row.id,
    orderId: row.orderId,
    status: row.status,
    reason: row.reason,
    details: row.details,
    items: parseRequestItems(row.items).map((item) => ({
      orderItemId: item.orderItemId,
      name: byId.get(item.orderItemId) ?? "Item",
      quantity: item.quantity,
    })),
    decisionNote: row.decisionNote,
    orderReturnId: row.orderReturnId,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    photos: row.photos,
  }));
}

async function readDto(client: Db, id: string): Promise<ReturnRequestDto> {
  const row = await client.returnRequest.findUnique({ where: { id }, select: requestSelect });
  if (!row) throw new NotFoundError("Return request");
  return (await toDtos(client, [row]))[0]!;
}

/** GET /orders/{id}/return-requests: an order's website return requests, newest first. */
export async function listOrderReturnRequests(orderId: string): Promise<ReturnRequestDto[]> {
  if (!isUuid(orderId)) throw new NotFoundError("Order");
  const rows = await db.returnRequest.findMany({
    where: { orderId },
    select: requestSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return toDtos(db, rows);
}

/** GET /return-requests/{id}/photos/{photoId}: one photo (WebP). */
export async function getReturnRequestPhoto(
  requestId: string,
  photoId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  if (!isUuid(requestId) || !isUuid(photoId)) throw new NotFoundError("Photo");
  const photo = await db.returnRequestPhoto.findFirst({
    where: { id: photoId, returnRequestId: requestId },
    select: { bytes: true, mimeType: true },
  });
  if (!photo) throw new NotFoundError("Photo");
  return { bytes: photo.bytes, contentType: photo.mimeType };
}

/** Locks a request row; its order, status and what was asked. */
async function lockRequest(tx: Tx, id: string) {
  if (!isUuid(id)) throw new NotFoundError("Return request");
  const rows = await tx.$queryRaw<
    { id: string; order_id: string; status: string; reason: string; details: string | null; items: unknown }[]
  >`SELECT id, order_id, status::text AS status, reason::text AS reason, details, items
      FROM return_requests WHERE id = ${id}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError("Return request");
  return row;
}

/**
 * POST /return-requests/{id}/approve: records the customer return (the returns module checks the order is
 * delivered and the units are still returnable). Accepting it again changes nothing.
 */
export async function approveReturnRequest(id: string, ctx: ServiceContext): Promise<ReturnRequestDto> {
  return withTransaction(async (tx) => {
    const request = await lockRequest(tx, id);
    if (request.status === "APPROVED") return readDto(tx, id);
    if (request.status !== "PENDING") throw new InvalidStateTransitionError("This return request was declined.");
    const label = RETURN_REQUEST_REASON_LABELS[request.reason as keyof typeof RETURN_REQUEST_REASON_LABELS];
    const reason = (request.details ? `${label}: ${request.details}` : label).slice(0, 500);
    const created = await createReturnTx(
      tx,
      request.order_id,
      createReturnSchema.parse({
        type: "CUSTOMER_RETURN",
        reason,
        items: parseRequestItems(request.items),
        notes: "Accepted from the customer's return request on the website.",
      }),
      ctx,
    );
    await tx.returnRequest.update({
      where: { id },
      data: {
        status: "APPROVED",
        openForOrderId: null,
        orderReturnId: created.id,
        decidedAt: new Date(),
        decidedBy: ctx.adminId,
      },
      select: { id: true },
    });
    await recordAudit(tx, ctx, {
      action: "return_request.approved",
      entityType: "return_request",
      entityId: id,
      summary: "Accepted a website return request (the customer return is recorded)",
      changes: { orderId: request.order_id, orderReturnId: created.id },
    });
    return readDto(tx, id);
  });
}

/** POST /return-requests/{id}/decline: the customer gets the reason by email. Declining again changes nothing. */
export async function declineReturnRequest(
  id: string,
  input: DeclineReturnRequest,
  ctx: ServiceContext,
): Promise<ReturnRequestDto> {
  return withTransaction(async (tx) => {
    const request = await lockRequest(tx, id);
    if (request.status === "DECLINED") return readDto(tx, id);
    if (request.status !== "PENDING") throw new InvalidStateTransitionError("This return request was accepted.");
    await tx.returnRequest.update({
      where: { id },
      data: {
        status: "DECLINED",
        openForOrderId: null,
        decisionNote: input.reason,
        decidedAt: new Date(),
        decidedBy: ctx.adminId,
      },
      select: { id: true },
    });
    await queueOrderEmail(tx, {
      type: "RETURN_DECLINED",
      orderId: request.order_id,
      keyParts: [id],
      payload: { returnRequestId: id },
    });
    await recordAudit(tx, ctx, {
      action: "return_request.declined",
      entityType: "return_request",
      entityId: id,
      summary: "Declined a website return request",
      changes: { orderId: request.order_id, reason: input.reason },
    });
    return readDto(tx, id);
  });
}

/** The checkout worker (every minute): emails the owner about each new request, once. */
export async function notifyNewReturnRequests(now: Date = new Date(), limit = 20): Promise<number> {
  const due = await db.returnRequest.findMany({
    where: { ownerNotifiedAt: null },
    select: { id: true, reason: true, details: true, items: true, order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  let sent = 0;
  for (const request of due) {
    try {
      const items = parseRequestItems(request.items);
      const names = await db.orderItem.findMany({
        where: { id: { in: items.map((item) => item.orderItemId) } },
        select: { id: true, productName: true, variantName: true },
      });
      const byId = new Map(names.map((item) => [item.id, itemDisplayName(item.productName, item.variantName)]));
      const lines = [
        `Reason: ${RETURN_REQUEST_REASON_LABELS[request.reason]}`,
        ...items.map((item) => `${byId.get(item.orderItemId) ?? "Item"} × ${item.quantity}`),
        ...(request.details ? [`In their words: ${request.details}`] : []),
      ];
      await withTransaction(async (tx) => {
        await queueSecurityAlert(tx, {
          kind: "RETURN_REQUESTED_BY_CUSTOMER",
          orderNumber: request.order.orderNumber,
          lines,
          eventId: `return-request-${request.id}`,
        });
        await tx.returnRequest.update({
          where: { id: request.id },
          data: { ownerNotifiedAt: now },
          select: { id: true },
        });
      });
      sent += 1;
    } catch (error) {
      logger.warn("return request notice not sent", { returnRequestId: request.id, error });
    }
  }
  return sent;
}
