import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import type { Tx } from "@/lib/db";
import { logger } from "@/lib/logger";
import { formatINR } from "@/lib/money";
import type { RazorpayPayment } from "@/lib/payments/razorpay";
import { recordAudit } from "@/modules/audit/audit.service";
import {
  type LockedOrderPaymentState,
  lockOrderForPaymentsTx,
  recomputeOrderPaymentsTx,
} from "@/modules/payments/payments.core";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";

/**
 * Recording a payment Razorpay has captured, the same way for payment links and the website's checkout:
 * once per Razorpay payment id (the pair method + reference is unique), under the order lock, and never
 * more than the order still owes (that money is reported to the owner instead). The callers decide what
 * else happens (emails, confirming the order, an automatic refund).
 */

export interface RazorpayPaymentToRecord {
  orderId: string;
  payment: RazorpayPayment;
  /** The Razorpay order the payment belongs to. */
  gatewayOrderId: string | null;
  /** Payment links only. */
  paymentLinkId: string | null;
  /** For the audit entry: "payment link" or "website checkout". */
  via: "payment link" | "website checkout";
  /** What a payment that could not be recorded is reported about. */
  subject: { entityType: "payment_link" | "order"; entityId: string };
}

export type RecordedRazorpayPayment =
  | { outcome: "recorded"; paymentRowId: string; before: LockedOrderPaymentState; paymentStatus: string }
  | { outcome: "already-recorded" }
  | { outcome: "not-captured" }
  | { outcome: "more-than-due" };

/** True when Razorpay has the money (captured, or captured and refunded since). */
export function isCapturedPayment(payment: RazorpayPayment): boolean {
  return payment.captured === true || payment.status === "captured" || payment.status === "refunded";
}

export async function recordRazorpayPaymentTx(
  tx: Tx,
  input: RazorpayPaymentToRecord,
  ctx: ServiceContext,
): Promise<RecordedRazorpayPayment> {
  const { payment } = input;
  if (!isCapturedPayment(payment) || payment.currency !== "INR" || payment.amount <= 0) {
    logger.warn("razorpay payment not recordable", {
      orderId: input.orderId,
      paymentId: payment.id,
      status: payment.status,
    });
    return { outcome: "not-captured" };
  }
  // The order first: a second check of the same payment (the webhook and the expiry job at once) waits
  // here, then finds it recorded, instead of reading it as more than the order still owes.
  const order = await lockOrderForPaymentsTx(tx, input.orderId);
  const existing = await tx.payment.findUnique({
    where: { method_transactionReference: { method: "RAZORPAY", transactionReference: payment.id } },
    select: { id: true },
  });
  if (existing) return { outcome: "already-recorded" };

  if (order.amountPaid + payment.amount > order.grandTotal) {
    logger.error("razorpay payment is more than the order owes", {
      orderId: order.id,
      paymentId: payment.id,
      amount: payment.amount,
    });
    // Reported once per payment, however often it is checked again.
    const reported = await tx.auditLog.findFirst({
      where: {
        action: "payment.not_recorded",
        entityId: input.subject.entityId,
        changes: { path: ["razorpayPaymentId"], equals: payment.id },
      },
      select: { id: true },
    });
    if (reported) return { outcome: "more-than-due" };
    await recordAudit(tx, ctx, {
      action: "payment.not_recorded",
      entityType: input.subject.entityType,
      entityId: input.subject.entityId,
      summary: `A Razorpay payment of ${formatINR(payment.amount)} for order ${order.orderNumber} was not recorded: it is more than the order still owes`,
      changes: {
        orderId: order.id,
        razorpayPaymentId: payment.id,
        amount: payment.amount,
        amountPaid: order.amountPaid,
        grandTotal: order.grandTotal,
      },
    });
    await queueSecurityAlert(tx, {
      kind: "PAYMENT_PROBLEM",
      problem: "PAID_MORE_THAN_DUE",
      orderNumber: order.orderNumber,
      amount: payment.amount,
      detail: `Payment ${payment.id}`,
      eventId: payment.id,
    });
    return { outcome: "more-than-due" };
  }

  const fee = payment.fee ?? null;
  const tax =
    fee !== null && payment.tax !== null && payment.tax !== undefined && payment.tax <= fee ? payment.tax : null;
  const created = await tx.payment.create({
    data: {
      orderId: order.id,
      method: "RAZORPAY",
      status: "SUCCEEDED",
      amount: payment.amount,
      transactionReference: payment.id,
      paidAt: new Date(payment.created_at * 1000),
      paymentLinkId: input.paymentLinkId,
      gatewayOrderId: input.gatewayOrderId,
      gatewayMethod: payment.method ?? null,
      gatewayFee: fee,
      gatewayTax: tax,
      adminId: null,
    },
    select: { id: true },
  });
  const summary = await recomputeOrderPaymentsTx(tx, order.id);
  await recordAudit(tx, ctx, {
    action: "payment.recorded",
    entityType: "payment",
    entityId: created.id,
    summary: `Received ${formatINR(payment.amount)} through Razorpay (${input.via}) for order ${order.orderNumber}`,
    changes: {
      orderId: order.id,
      method: "RAZORPAY",
      amount: payment.amount,
      razorpayPaymentId: payment.id,
      gatewayMethod: payment.method ?? null,
      amountPaid: { from: order.amountPaid, to: summary.amountPaid },
      paymentStatus: { from: order.paymentStatus, to: summary.paymentStatus },
    },
  });
  return { outcome: "recorded", paymentRowId: created.id, before: order, paymentStatus: summary.paymentStatus };
}
