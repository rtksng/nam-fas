import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction } from "@/lib/db";
import { logger } from "@/lib/logger";
import {
  fetchRazorpayOrder,
  getRazorpayConfig,
  listRazorpayOrderPayments,
  type RazorpayConfig,
  RazorpayError,
  type RazorpayPayment,
} from "@/lib/payments/razorpay";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { cancelOrderStep, confirmOrderStep, lockOrder } from "@/modules/orders/orders.core";
import { refreshGatewayRefund, requestAutomaticRefundTx } from "@/modules/razorpay/gateway-refunds.service";
import { isCapturedPayment, recordRazorpayPaymentTx } from "@/modules/razorpay/razorpay-payments.core";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";

import { AUTHORIZED_GRACE_MS, UNREACHABLE_GRACE_MS } from "./checkout.rules";
import { razorpayOrderNoteId } from "./checkout.service";

/**
 * The website's online payments (storefront plan §6), in the admin app. Whichever comes first, the
 * customer's verify call or Razorpay's webhook (both stored as webhook events), and the expiry check
 * all run `settleCheckoutPayments`, which never trusts what it was told: it reads the Razorpay order's
 * payments from Razorpay's API and records each captured one once.
 * - Paid in time: the payment is recorded, the order is confirmed (its stock was already held), and the
 *   customer gets "order confirmed" and "payment received".
 * - Paid after the order was cancelled: the payment is recorded and refunded automatically; the owner
 *   gets an alert and the customer the refund email.
 * - Not paid in time (the unpaid-hold shop rule): cancelled without an email, the stock released.
 */

/** The actor of payment work (no admin, no customer). */
export const CHECKOUT_SYSTEM_CONTEXT: ServiceContext = { adminId: null, requestId: "checkout" };

/** Razorpay has authorized the payment but not captured it yet: try again shortly (webhook worker). */
export class PaymentNotCapturedYetError extends Error {
  constructor(razorpayOrderId: string) {
    super(`The payment for ${razorpayOrderId} is authorized but not captured yet.`);
    this.name = "PaymentNotCapturedYetError";
  }
}

interface CheckoutOrderRef {
  id: string;
  orderNumber: string;
}

/**
 * The website order a Razorpay order belongs to: by the id stored on it, else (an answer lost when it
 * was made) by the receipt and the order-id note Razorpay keeps. Null when it is not a website order's.
 */
async function findCheckoutOrder(
  config: RazorpayConfig,
  razorpayOrderId: string,
  askRazorpay: boolean,
): Promise<CheckoutOrderRef | null> {
  const stored = await db.order.findUnique({
    where: { gatewayOrderId: razorpayOrderId },
    select: { id: true, orderNumber: true },
  });
  if (stored || !askRazorpay) return stored;
  let remote;
  try {
    remote = await fetchRazorpayOrder(config, razorpayOrderId);
  } catch (error) {
    if (error instanceof RazorpayError && error.kind === "rejected") return null;
    throw error;
  }
  if (!remote.receipt) return null;
  const order = await db.order.findUnique({
    where: { orderNumber: remote.receipt },
    select: { id: true, orderNumber: true, source: true, paymentMode: true, gatewayOrderId: true },
  });
  if (!order || order.source !== "WEBSITE" || order.paymentMode !== "PREPAID") return null;
  if (razorpayOrderNoteId(remote) !== order.id) return null;
  if (!order.gatewayOrderId) {
    await db.order.updateMany({
      where: { id: order.id, gatewayOrderId: null },
      data: { gatewayOrderId: razorpayOrderId },
    });
  }
  return { id: order.id, orderNumber: order.orderNumber };
}

/** Records one captured payment and moves the order on (confirm, or refund a late payment). */
async function settlePayment(order: CheckoutOrderRef, razorpayOrderId: string, payment: RazorpayPayment) {
  const ctx = CHECKOUT_SYSTEM_CONTEXT;
  let refundId: string | null = null;
  await withTransaction(async (tx) => {
    const result = await recordRazorpayPaymentTx(
      tx,
      {
        orderId: order.id,
        payment,
        gatewayOrderId: razorpayOrderId,
        paymentLinkId: null,
        via: "website checkout",
        subject: { entityType: "order", entityId: order.id },
      },
      ctx,
    );
    if (result.outcome !== "recorded") return;
    const locked = await lockOrder(tx, order.id);
    if (locked.status === "CANCELLED") {
      refundId = await requestAutomaticRefundTx(
        tx,
        {
          paymentId: result.paymentRowId,
          orderId: order.id,
          orderNumber: order.orderNumber,
          amount: payment.amount,
          reason: "Paid after the order was cancelled: refunded automatically",
        },
        ctx,
      );
      await queueSecurityAlert(tx, {
        kind: "PAYMENT_PROBLEM",
        problem: "LATE_PAYMENT_REFUNDED",
        orderNumber: order.orderNumber,
        amount: payment.amount,
        detail: `Payment ${payment.id}`,
        eventId: payment.id,
      });
      return;
    }
    if (locked.status === "AWAITING_PAYMENT" && result.paymentStatus === "PAID") {
      await confirmOrderStep(tx, locked, { ctx, note: `Paid online through Razorpay (${payment.method ?? "online"})` });
    }
    await queueOrderEmail(tx, {
      type: "PAYMENT_RECEIVED",
      orderId: order.id,
      keyParts: [result.paymentRowId],
      payload: { paymentId: result.paymentRowId },
    });
  });
  if (refundId) {
    await refreshGatewayRefund(refundId).catch((error: unknown) =>
      logger.warn("automatic refund not sent yet; the worker sends it again", { refundId, error }),
    );
  }
}

/**
 * Reads a Razorpay order's payments from Razorpay and settles each captured one. "IGNORED" when it is
 * not a website order's; PaymentNotCapturedYetError while Razorpay has only authorized the payment.
 */
export async function settleCheckoutPayments(
  razorpayOrderId: string,
  options: { askRazorpay?: boolean } = {},
): Promise<"PROCESSED" | "IGNORED"> {
  const config = getRazorpayConfig();
  if (!config) return "IGNORED";
  const order = await findCheckoutOrder(config, razorpayOrderId, options.askRazorpay ?? true);
  if (!order) return "IGNORED";
  const payments = await listRazorpayOrderPayments(config, razorpayOrderId);
  const captured = payments.filter((payment) => isCapturedPayment(payment) && payment.order_id === razorpayOrderId);
  for (const payment of captured) await settlePayment(order, razorpayOrderId, payment);
  if (captured.length === 0 && payments.some((payment) => payment.status === "authorized")) {
    throw new PaymentNotCapturedYetError(razorpayOrderId);
  }
  return "PROCESSED";
}

/** Whether a website order is (being) paid, as Razorpay sees it. */
async function razorpaySays(
  config: RazorpayConfig,
  razorpayOrderId: string,
): Promise<"captured" | "authorized" | "unpaid"> {
  const payments = await listRazorpayOrderPayments(config, razorpayOrderId);
  if (payments.some(isCapturedPayment)) return "captured";
  if (payments.some((payment) => payment.status === "authorized")) return "authorized";
  return "unpaid";
}

/** Cancels an unpaid website order whose time ran out (no email); false when it moved on meanwhile. */
async function cancelUnpaidOrder(orderId: string, now: Date): Promise<boolean> {
  return withTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (order.status !== "AWAITING_PAYMENT") return false;
    const row = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { placedAt: true, paymentDueAt: true },
    });
    const minutes = Math.max(1, Math.round(((row.paymentDueAt ?? now).getTime() - row.placedAt.getTime()) / 60_000));
    await cancelOrderStep(tx, order, {
      ctx: CHECKOUT_SYSTEM_CONTEXT,
      reason: `Not paid within ${minutes} minutes`,
      at: now,
      notifyCustomer: false,
    });
    await tx.order.update({ where: { id: orderId }, data: { paymentExpiredAt: now }, select: { id: true } });
    return true;
  });
}

export interface ExpirySummary {
  expired: number;
  paid: number;
  waiting: number;
}

/**
 * Every minute (the admin app): website orders past their payment time are checked with Razorpay first.
 * Paid: confirmed. Authorized but not captured yet: given 15 more minutes. Razorpay cannot be asked:
 * kept up to 2 hours. Otherwise cancelled, without an email, and the stock released.
 */
export async function expireUnpaidOrders(now: Date = new Date(), limit = 20): Promise<ExpirySummary> {
  const summary: ExpirySummary = { expired: 0, paid: 0, waiting: 0 };
  const due = await db.order.findMany({
    where: { status: "AWAITING_PAYMENT", paymentDueAt: { lte: now } },
    select: { id: true, gatewayOrderId: true, paymentDueAt: true },
    orderBy: { paymentDueAt: "asc" },
    take: limit,
  });
  const config = getRazorpayConfig();
  for (const order of due) {
    const overdueMs = now.getTime() - (order.paymentDueAt ?? now).getTime();
    try {
      if (order.gatewayOrderId && config) {
        let state: "captured" | "authorized" | "unpaid";
        try {
          state = await razorpaySays(config, order.gatewayOrderId);
        } catch (error) {
          if (overdueMs < UNREACHABLE_GRACE_MS) {
            summary.waiting += 1;
            logger.warn("unpaid order kept: Razorpay could not be asked", { orderId: order.id, error });
            continue;
          }
          state = "unpaid";
        }
        if (state === "captured") {
          await settleCheckoutPayments(order.gatewayOrderId, { askRazorpay: false });
          summary.paid += 1;
          continue;
        }
        if (state === "authorized" && overdueMs < AUTHORIZED_GRACE_MS) {
          summary.waiting += 1;
          continue;
        }
      }
      if (await cancelUnpaidOrder(order.id, now)) summary.expired += 1;
    } catch (error) {
      logger.error("unpaid order could not be checked", { orderId: order.id, error });
    }
  }
  if (summary.expired + summary.paid > 0) logger.info("unpaid website orders checked", { ...summary });
  return summary;
}
