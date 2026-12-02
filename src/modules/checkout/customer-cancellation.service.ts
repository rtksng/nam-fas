import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { formatINR } from "@/lib/money";
import { zodToValidationError } from "@/lib/validation/zod-errors";
import { cancelOrderStep, findActiveShipment, lockOrder } from "@/modules/orders/orders.core";
import { refreshGatewayRefund, requestAutomaticRefundTx } from "@/modules/razorpay/gateway-refunds.service";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";

import { MY_ORDERS_MESSAGES } from "./checkout.rules";
import { cancelRequestPayloadSchema } from "./checkout.schemas";
import type { ClaimedOrderRequest, OrderRequestOutcome } from "./order-requests.service";

/**
 * A website customer cancels their order (storefront plan §6, step 7), in the admin app, for the CANCEL
 * requests the shop app files:
 * - only a website order of theirs, while it waits for its online payment or is confirmed but not packed
 *   and has no shipment (the same rule the shop app shows);
 * - the stock goes back on sale at once; the customer gets "order cancelled" (not for an unpaid order);
 * - every online (Razorpay) payment is refunded in full, automatically; money paid another way is left
 *   to the owner, who is told; the owner hears about every cancellation.
 * Asking again for a cancelled order changes nothing.
 */

export async function carryOutCancelRequest(request: ClaimedOrderRequest): Promise<OrderRequestOutcome> {
  const parsed = cancelRequestPayloadSchema.safeParse(request.payload);
  if (!parsed.success) throw zodToValidationError(parsed.error);
  const { orderId, reason } = parsed.data;
  const ctx: ServiceContext = {
    adminId: null,
    customerId: request.customerId,
    requestId: `order-request-${request.id}`,
  };
  const refundIds: string[] = [];

  await withTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    const row = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { customerId: true, source: true },
    });
    if (row.customerId !== request.customerId) throw new NotFoundError("Order");
    if (order.status === "CANCELLED") return;
    if (row.source !== "WEBSITE") throw new BusinessRuleError(MY_ORDERS_MESSAGES.notWebsite);
    const unpaid = order.status === "AWAITING_PAYMENT";
    if (!unpaid && (order.status !== "CONFIRMED" || (await findActiveShipment(tx, orderId)))) {
      throw new BusinessRuleError(MY_ORDERS_MESSAGES.tooLateToCancel);
    }

    const { cancelledInvoiceNumber } = await cancelOrderStep(tx, order, {
      ctx,
      reason: reason
        ? `Cancelled by the customer on the website: ${reason}`
        : "Cancelled by the customer on the website",
      notifyCustomer: !unpaid,
    });

    // Online payments go back in full (counting refunds already made or on their way).
    const payments = await tx.payment.findMany({
      where: { orderId, status: "SUCCEEDED" },
      select: {
        id: true,
        method: true,
        amount: true,
        refunds: { select: { amount: true } },
        gatewayRefunds: { where: { status: { in: ["REQUESTED", "PENDING"] } }, select: { amount: true } },
      },
    });
    let refunding = 0;
    let byHand = 0;
    for (const payment of payments) {
      const done = payment.refunds.reduce((sum, refund) => sum + refund.amount, 0);
      const onTheirWay = payment.gatewayRefunds.reduce((sum, refund) => sum + refund.amount, 0);
      const left = payment.amount - done - onTheirWay;
      if (left <= 0) continue;
      if (payment.method === "RAZORPAY") {
        refundIds.push(
          await requestAutomaticRefundTx(
            tx,
            {
              paymentId: payment.id,
              orderId,
              orderNumber: order.orderNumber,
              amount: left,
              reason: "Order cancelled by the customer: refunded automatically",
            },
            ctx,
          ),
        );
        refunding += left;
      } else {
        byHand += left;
      }
    }
    // An order paid online usually has its automatic invoice already: it was cancelled with the order.
    const todo = [
      byHand > 0
        ? `${formatINR(byHand)} was paid another way: refund it yourself and record the refund on the order.`
        : null,
      cancelledInvoiceNumber
        ? `Its invoice ${cancelledInvoiceNumber} was cancelled with the order (if it was already in a GST return you filed, your CA may need a credit note).`
        : null,
    ].filter((line): line is string => line !== null);
    await queueSecurityAlert(tx, {
      kind: "ORDER_CANCELLED_BY_CUSTOMER",
      orderNumber: order.orderNumber,
      amount: refunding,
      detail: todo.length > 0 ? todo.join(" ") : undefined,
      eventId: `customer-cancel-${orderId}`,
    });
  });

  // Sent at once; the Razorpay worker sends again whatever did not go out.
  for (const refundId of refundIds) {
    await refreshGatewayRefund(refundId).catch((error: unknown) =>
      logger.warn("refund for a cancelled order not sent yet; the worker sends it again", { refundId, error }),
    );
  }
  const saved = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
  return { orderId, result: { orderId, status: saved.status } };
}
