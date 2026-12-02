import "server-only";

import type { Db } from "@/lib/db";
import { formatINR } from "@/lib/money";

import { isPaymentLinkOpen, type PaymentLinkStatusValue } from "./razorpay.rules";

/**
 * Payment links seen from the order and payment services. While a link is open the customer can pay
 * its amount at any moment, so the changes that would make that amount wrong are refused until the link
 * is cancelled: a new total or payment mode, cancelling the order, and recording a payment by hand.
 */

export interface OpenPaymentLink {
  id: string;
  amount: number;
  status: PaymentLinkStatusValue;
  expiresAt: Date;
}

/** The order's open payment link (being created, or waiting and not past its expiry), or null. */
export async function findOpenPaymentLink(client: Db, orderId: string): Promise<OpenPaymentLink | null> {
  const link = await client.paymentLink.findUnique({
    where: { openOrderId: orderId },
    select: { id: true, amount: true, status: true, expiresAt: true },
  });
  return link && isPaymentLinkOpen(link) ? link : null;
}

export const OPEN_LINK_MESSAGES = {
  cancelOrder:
    "This order has a payment link waiting to be paid. Cancel the payment link first (Payments → Cancel link), so the customer cannot pay for a cancelled order.",
  changeTotal: (amount: number) =>
    `This order has a payment link for ${formatINR(amount)} waiting to be paid. Cancel the link before changing the items, charges or payment mode, then send the customer a new link.`,
  recordPayment:
    "This order has a payment link waiting to be paid. If the customer paid another way, cancel the link first (Payments → Cancel link), so they cannot pay twice.",
} as const;
