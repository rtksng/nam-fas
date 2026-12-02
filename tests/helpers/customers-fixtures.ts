import { randomUUID } from "node:crypto";

import { db, withTransaction } from "@/lib/db";
import { derivePaymentStatus } from "@/modules/payments/payments.rules";

/**
 * Test fixtures for the customers module. Payments are written directly (bypassing the payments
 * service) but always consistently: orders.amount_paid / amount_refunded equal the payment and refund
 * records, which the deferred `*_payment_consistency` triggers verify at COMMIT.
 */

/** Records a SUCCEEDED UPI payment of `amount` paise (optionally partly/fully refunded) on an order. */
export async function recordTestPayment(orderId: string, amount: number, options: { refund?: number } = {}) {
  return withTransaction(async (tx) => {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { grandTotal: true, amountPaid: true, amountRefunded: true },
    });
    const payment = await tx.payment.create({
      data: { orderId, method: "UPI", amount, transactionReference: `UTR-${randomUUID()}`, paidAt: new Date() },
    });
    const refund = options.refund ?? 0;
    if (refund > 0) {
      await tx.refund.create({
        data: { paymentId: payment.id, orderId, amount: refund, reason: "Test refund", refundedAt: new Date() },
      });
    }
    const paid = order.amountPaid + amount;
    const refunded = order.amountRefunded + refund;
    await tx.order.update({
      where: { id: orderId },
      data: {
        amountPaid: paid,
        amountRefunded: refunded,
        paymentStatus: derivePaymentStatus({ grandTotal: order.grandTotal, paid, refunded, hasFailedAttempt: false }),
      },
    });
    return payment;
  });
}

/** Moves a PENDING order to CANCELLED (as the orders service would, without stock side effects). */
export async function cancelPendingOrder(orderId: string) {
  return db.order.update({
    where: { id: orderId },
    data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "Customer changed their mind" },
  });
}

/** Moves a DELIVERED order to RETURNED (all items back). */
export async function markOrderReturned(orderId: string) {
  return db.order.update({ where: { id: orderId }, data: { status: "RETURNED", returnedAt: new Date() } });
}

/** Creates a customer row with an explicit creation time (for deterministic ordering tests). */
export async function makeCustomerAt(
  createdAt: Date,
  overrides: { name?: string; phone?: string; email?: string | null } = {},
) {
  const digits = String(6_000_000_000 + Math.floor(Math.random() * 3_999_999_999)).slice(0, 10);
  return db.customer.create({
    data: {
      name: overrides.name ?? "Test Customer",
      phone: overrides.phone ?? `+91${digits}`,
      email: overrides.email ?? null,
      createdAt,
    },
  });
}

/** Valid Indian address input (pre-validation shape, as an API client would send it). */
export function addressInput(overrides: Record<string, unknown> = {}) {
  return {
    label: "Home",
    name: "Priya Sharma",
    phone: "98765 43210",
    line1: "12 MG Road",
    line2: "Flat 4B",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    ...overrides,
  };
}
