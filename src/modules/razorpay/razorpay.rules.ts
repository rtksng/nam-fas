/**
 * Razorpay rules (pure, client-safe): payment link references and expiry, Razorpay's statuses in the
 * shop's words, when a payment link can be made, the WhatsApp message, and reading Razorpay's webhooks.
 * See docs/lifecycles.md §3.
 */
import { formatDateTime } from "@/lib/datetime";
import { formatINR } from "@/lib/money";

/** A payment link can be paid for 7 days (docs/storefront-plan.md §7). */
export const PAYMENT_LINK_VALID_DAYS = 7;
/** Razorpay's smallest payment and refund: ₹1. */
export const MIN_RAZORPAY_AMOUNT = 100;
/** Razorpay's longest reference id and receipt. */
export const RAZORPAY_REFERENCE_MAX = 40;

export type PaymentLinkStatusValue = "CREATING" | "ACTIVE" | "PAID" | "EXPIRED" | "CANCELLED" | "FAILED";
export type GatewayRefundStatusValue = "REQUESTED" | "PENDING" | "PROCESSED" | "FAILED";

/** The reference id of an order's n-th payment link, e.g. ORD-2026-00012-L1 (Razorpay never takes one twice). */
export function paymentLinkReference(orderNumber: string, sequence: number): string {
  const reference = `${orderNumber}-L${sequence}`;
  if (!Number.isSafeInteger(sequence) || sequence < 1 || reference.length > RAZORPAY_REFERENCE_MAX) {
    throw new Error(`No valid payment link reference for ${orderNumber} #${sequence}.`);
  }
  return reference;
}

/** When a link made at `now` stops working. */
export function paymentLinkExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + PAYMENT_LINK_VALID_DAYS * 24 * 60 * 60 * 1000);
}

/** The shop's status for a link Razorpay reports as `status` (created and partially_paid can still be paid). */
export function linkStatusFromRazorpay(status: string): "ACTIVE" | "PAID" | "EXPIRED" | "CANCELLED" {
  switch (status) {
    case "paid":
      return "PAID";
    case "expired":
      return "EXPIRED";
    case "cancelled":
      return "CANCELLED";
    default:
      return "ACTIVE";
  }
}

/** The shop's status for a refund Razorpay reports as `status`. */
export function refundStatusFromRazorpay(status: string): "PENDING" | "PROCESSED" | "FAILED" {
  if (status === "processed") return "PROCESSED";
  if (status === "failed") return "FAILED";
  return "PENDING";
}

/** True while the customer can still pay the link: waiting at Razorpay and not past its expiry. */
export function isPaymentLinkOpen(
  link: { status: PaymentLinkStatusValue; expiresAt: Date | string },
  now: Date = new Date(),
): boolean {
  if (link.status === "CREATING") return true;
  return link.status === "ACTIVE" && new Date(link.expiresAt).getTime() > now.getTime();
}

export const PAYMENT_LINK_STATUS_LABELS: Record<PaymentLinkStatusValue, string> = {
  CREATING: "Being created",
  ACTIVE: "Waiting for payment",
  PAID: "Paid",
  EXPIRED: "Expired",
  CANCELLED: "Cancelled",
  FAILED: "Not created",
};

export const GATEWAY_REFUND_STATUS_LABELS: Record<GatewayRefundStatusValue, string> = {
  REQUESTED: "Sending to Razorpay",
  PENDING: "On its way",
  PROCESSED: "Refunded",
  FAILED: "Failed",
};

/** How the customer paid, as Razorpay names it, in plain words. */
const GATEWAY_METHOD_LABELS: Record<string, string> = {
  upi: "UPI",
  card: "Card",
  netbanking: "Netbanking",
  wallet: "Wallet",
  emi: "EMI",
  cardless_emi: "Cardless EMI",
  paylater: "Pay later",
  bank_transfer: "Bank transfer",
  app: "Payment app",
};

export function gatewayMethodLabel(method: string | null | undefined): string | null {
  if (!method) return null;
  return GATEWAY_METHOD_LABELS[method] ?? method.replace(/_/g, " ");
}

export interface PaymentLinkEligibility {
  configured: boolean;
  orderStatus: string;
  paymentMode: "PREPAID" | "COD";
  balanceDue: number;
  hasOpenLink: boolean;
}

/** Why no payment link can be made for the order now, or null when one can. */
export function paymentLinkBlockedReason(input: PaymentLinkEligibility): string | null {
  if (!input.configured) return "Online payments are not set up yet: see Settings → Online payments.";
  if (input.orderStatus === "CANCELLED") return "The order is cancelled.";
  if (input.orderStatus === "RETURNED") return "The order is returned.";
  if (input.orderStatus === "AWAITING_PAYMENT") return "The customer is paying for this order on the website.";
  if (input.paymentMode === "COD") {
    return "The courier collects cash on delivery orders. To take an online payment, change the order to prepaid while it is pending.";
  }
  if (input.hasOpenLink) return "This order already has a payment link waiting to be paid.";
  if (input.balanceDue <= 0) return "Nothing is due on this order.";
  if (input.balanceDue < MIN_RAZORPAY_AMOUNT) return "Razorpay's smallest payment is ₹1.";
  return null;
}

/** The refundable part of a payment, counting refunds still on their way through Razorpay. */
export function refundableNow(
  paymentAmount: number,
  refunded: number,
  refundsOnTheirWay: number,
  paymentStatus: string,
): number {
  if (paymentStatus !== "SUCCEEDED") return 0;
  return Math.max(0, paymentAmount - refunded - refundsOnTheirWay);
}

/** First name for a greeting ("Priya" from "Priya Sharma"). */
function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || "there";
}

export interface PaymentLinkMessageInput {
  shopName: string;
  customerName: string;
  orderNumber: string;
  amount: number;
  url: string;
  expiresAt: Date | string;
  timeZone: string;
}

/** The message the owner sends with the link (WhatsApp, Instagram or SMS). */
export function paymentLinkMessage(input: PaymentLinkMessageInput): string {
  return [
    `Hi ${firstName(input.customerName)}, here is the link to pay ${formatINR(input.amount)} for your order ${input.orderNumber} from ${input.shopName}:`,
    input.url,
    `You can pay by UPI, card or netbanking. The link works until ${formatDateTime(input.expiresAt, input.timeZone)}.`,
  ].join("\n");
}

/** A WhatsApp chat with the customer (wa.me takes the number without "+") and the message filled in. */
export function whatsappShareUrl(phoneE164: string | null | undefined, message: string): string {
  const digits = (phoneE164 ?? "").replace(/\D/g, "");
  return `https://wa.me/${digits.length >= 8 ? digits : ""}?text=${encodeURIComponent(message)}`;
}

// ───────────── Webhooks ─────────────

/** The events to tick in the Razorpay Dashboard webhook (others are stored and ignored). */
export const RAZORPAY_WEBHOOK_EVENTS = [
  "order.paid",
  "payment_link.paid",
  "payment_link.expired",
  "payment_link.cancelled",
  "refund.processed",
  "refund.failed",
] as const;

/**
 * The website's verify call (Razorpay Checkout's success data, with its signature), stored by the shop
 * app like a webhook so the same worker settles it once it has checked the signature with the key
 * secret (never sent by Razorpay).
 */
export const CHECKOUT_VERIFIED_EVENT = "checkout.verified";

/** Events the worker acts on (payment.captured also finds a link's payment if it comes first). */
export const HANDLED_WEBHOOK_EVENTS: readonly string[] = [
  ...RAZORPAY_WEBHOOK_EVENTS,
  "payment_link.partially_paid",
  "payment.captured",
  CHECKOUT_VERIFIED_EVENT,
  "refund.created",
];

/** The Razorpay ids a webhook is about (all that is stored of it). */
export interface RazorpayWebhookIds {
  paymentLinkId?: string;
  paymentId?: string;
  refundId?: string;
  orderId?: string;
}

export interface ParsedRazorpayWebhook {
  eventType: string;
  accountId: string | null;
  occurredAt: Date | null;
  ids: RazorpayWebhookIds;
}

const ID_PATTERN = /^[A-Za-z0-9_]{1,40}$/;

function entityOf(payload: Record<string, unknown>, name: string): Record<string, unknown> | null {
  const wrapper = payload[name];
  if (typeof wrapper !== "object" || wrapper === null) return null;
  const entity = (wrapper as Record<string, unknown>).entity;
  return typeof entity === "object" && entity !== null && !Array.isArray(entity)
    ? (entity as Record<string, unknown>)
    : null;
}

function idWithPrefix(value: unknown, prefix: string): string | undefined {
  return typeof value === "string" && ID_PATTERN.test(value) && value.startsWith(`${prefix}_`) ? value : undefined;
}

/**
 * Reads a webhook body (after its signature was checked): the event and the ids it is about. Nothing
 * else is kept: the worker reads the current state from Razorpay's API. Null when it is not an event.
 */
export function parseRazorpayWebhook(body: unknown): ParsedRazorpayWebhook | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const eventType = record.event;
  if (typeof eventType !== "string" || !/^[a-z_]+(\.[a-z_]+)+$/.test(eventType) || eventType.length > 80) return null;
  const payload =
    typeof record.payload === "object" && record.payload !== null ? (record.payload as Record<string, unknown>) : {};
  const link = entityOf(payload, "payment_link");
  const payment = entityOf(payload, "payment");
  const refund = entityOf(payload, "refund");
  const order = entityOf(payload, "order");
  const ids: RazorpayWebhookIds = {};
  const paymentLinkId = idWithPrefix(link?.id, "plink");
  const paymentId = idWithPrefix(payment?.id, "pay") ?? idWithPrefix(refund?.payment_id, "pay");
  const refundId = idWithPrefix(refund?.id, "rfnd");
  const orderId = idWithPrefix(order?.id, "order") ?? idWithPrefix(payment?.order_id, "order");
  if (paymentLinkId) ids.paymentLinkId = paymentLinkId;
  if (paymentId) ids.paymentId = paymentId;
  if (refundId) ids.refundId = refundId;
  if (orderId) ids.orderId = orderId;
  const createdAt = record.created_at;
  const accountId = record.account_id;
  return {
    eventType,
    accountId: typeof accountId === "string" && ID_PATTERN.test(accountId) ? accountId : null,
    occurredAt:
      typeof createdAt === "number" && Number.isSafeInteger(createdAt) && createdAt > 0
        ? new Date(createdAt * 1000)
        : null,
    ids,
  };
}
