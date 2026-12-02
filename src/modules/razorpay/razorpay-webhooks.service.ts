import "server-only";

import { createHash } from "node:crypto";

import { db } from "@/lib/db";
import { NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import {
  getRazorpayCheckoutConfig,
  getRazorpayConfig,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from "@/lib/payments/razorpay";
import { queueSecurityAlertSafely } from "@/modules/security-alerts/security-alerts.service";
import {
  storeWebhookEvent,
  type StoredWebhookEvent,
  type WebhookHandler,
} from "@/modules/webhooks/webhook-events.service";

import { syncRazorpayRefund } from "./gateway-refunds.service";
import {
  findPaymentLinkIdByRazorpayId,
  findPaymentLinkIdByRazorpayOrder,
  refreshPaymentLink,
} from "./payment-links.service";
import { RAZORPAY_SYSTEM_CONTEXT } from "./razorpay.errors";
import {
  CHECKOUT_VERIFIED_EVENT,
  HANDLED_WEBHOOK_EVENTS,
  parseRazorpayWebhook,
  type RazorpayWebhookIds,
} from "./razorpay.rules";

/**
 * Razorpay webhooks (security plan 3.5), on the shop app's address:
 * - The signature is checked on the exact bytes before anything is parsed or stored.
 * - The event is stored under Razorpay's event id (a repeated delivery is stored once) with only the ids
 *   it is about, and answered at once: Razorpay waits only 5 seconds. The admin app's worker handles it
 *   (modules/webhooks), right away when signalled.
 * - Handling never trusts the webhook's contents: it reads the payment link or refund from Razorpay's
 *   API, so events can arrive twice and in any order.
 */

/**
 * Cheap checks before the body is read: 404 while the webhook is not set up (no secret), 401 without a
 * signature header.
 */
export function assertRazorpayWebhookReady(headers: Headers): void {
  if (!getRazorpayCheckoutConfig()?.webhookSecret) throw new NotFoundError("Webhook");
  if (!headers.get("x-razorpay-signature")) throw new UnauthenticatedError("Missing webhook signature.");
}

/** POST /api/webhooks/razorpay. */
export async function receiveRazorpayWebhook(
  headers: Headers,
  body: Uint8Array,
): Promise<{ received: true; duplicate: boolean }> {
  const secret = getRazorpayCheckoutConfig()?.webhookSecret;
  if (!secret) throw new NotFoundError("Webhook");
  if (!verifyWebhookSignature(body, headers.get("x-razorpay-signature"), secret)) {
    logger.warn("razorpay webhook refused: wrong signature", { bytes: body.byteLength });
    throw new UnauthenticatedError("Invalid webhook signature.");
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new ValidationError("The webhook body is not valid JSON.");
  }
  const event = parseRazorpayWebhook(json);
  if (!event) throw new ValidationError("The webhook is not a Razorpay event.");
  // Razorpay retries an event for about a day: a signed body much older than that is a copy being replayed.
  if (event.occurredAt && Date.now() - event.occurredAt.getTime() > WEBHOOK_MAX_AGE_MS) {
    logger.warn("razorpay webhook ignored: too old to be a delivery", { eventType: event.eventType });
    return { received: true, duplicate: true };
  }

  // One event per signed body: Razorpay's event id header is not covered by the signature, so a captured
  // body sent again with a new header must not count as a new event.
  const header = headers.get("x-razorpay-event-id")?.trim() ?? "";
  const { duplicate } = await storeWebhookEvent({
    provider: "RAZORPAY",
    eventId: `sha256-${createHash("sha256").update(body).digest("hex")}`,
    eventType: event.eventType,
    payload: { ...event.ids, ...(/^[A-Za-z0-9_-]{1,100}$/.test(header) && { razorpayEventId: header }) },
    occurredAt: event.occurredAt,
    handled: HANDLED_WEBHOOK_EVENTS.includes(event.eventType),
  });
  return { received: true, duplicate };
}

/** Older signed events are refused (Razorpay retries a delivery for about 24 hours). */
const WEBHOOK_MAX_AGE_MS = 48 * 60 * 60_000;

// ───────────── Handling (the admin app's worker) ─────────────

function idsOf(payload: unknown): RazorpayWebhookIds {
  const record = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
  const pick = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : undefined);
  return {
    paymentLinkId: pick("paymentLinkId"),
    paymentId: pick("paymentId"),
    refundId: pick("refundId"),
    orderId: pick("orderId"),
  };
}

/**
 * A payment the customer's browser reported (Razorpay Checkout's success data, stored by the shop app):
 * only with Razorpay's signature for that payment of that order, checked here with the key secret, so
 * nobody can make the admin app ask Razorpay about made-up payments.
 */
function checkoutSignatureValid(event: StoredWebhookEvent, ids: RazorpayWebhookIds): boolean {
  const record = typeof event.payload === "object" && event.payload !== null ? event.payload : {};
  const signature = (record as Record<string, unknown>).signature;
  const keySecret = getRazorpayConfig()?.keySecret;
  if (!keySecret || !ids.orderId || !ids.paymentId || typeof signature !== "string") return false;
  return verifyCheckoutSignature(ids.orderId, ids.paymentId, signature, keySecret);
}

/** What one event changes, read again from Razorpay's API. */
async function handleEvent(event: StoredWebhookEvent): Promise<"PROCESSED" | "IGNORED"> {
  const ids = idsOf(event.payload);
  if (event.eventType === CHECKOUT_VERIFIED_EVENT && !checkoutSignatureValid(event, ids)) {
    logger.warn("checkout payment not checked: Razorpay's signature is missing or wrong", {
      eventId: event.id,
      razorpayPaymentId: ids.paymentId,
    });
    return "IGNORED";
  }
  if (event.eventType.startsWith("payment_link.")) {
    const linkId = ids.paymentLinkId ? await findPaymentLinkIdByRazorpayId(ids.paymentLinkId) : null;
    if (!linkId) return "IGNORED";
    await refreshPaymentLink(linkId, RAZORPAY_SYSTEM_CONTEXT);
    return "PROCESSED";
  }
  if (
    event.eventType === "payment.captured" ||
    event.eventType === "order.paid" ||
    event.eventType === CHECKOUT_VERIFIED_EVENT
  ) {
    if (!ids.orderId) return "IGNORED";
    const linkId = await findPaymentLinkIdByRazorpayOrder(ids.orderId);
    if (linkId) {
      await refreshPaymentLink(linkId, RAZORPAY_SYSTEM_CONTEXT);
      return "PROCESSED";
    }
    // The website's checkout (loaded here only: the checkout module uses this one's building blocks).
    const { settleCheckoutPayments } = await import("@/modules/checkout/checkout-payments.service");
    return settleCheckoutPayments(ids.orderId);
  }
  if (event.eventType.startsWith("refund.")) {
    return ids.refundId ? syncRazorpayRefund(ids.refundId) : "IGNORED";
  }
  return "IGNORED";
}

/** The order number an event is about, for the owner's alert (best effort). */
async function orderNumberFor(ids: RazorpayWebhookIds): Promise<string | undefined> {
  const viaLink = ids.paymentLinkId
    ? await db.paymentLink.findUnique({
        where: { razorpayLinkId: ids.paymentLinkId },
        select: { order: { select: { orderNumber: true } } },
      })
    : null;
  if (viaLink) return viaLink.order.orderNumber;
  const viaPayment = ids.paymentId
    ? await db.payment.findUnique({
        where: { method_transactionReference: { method: "RAZORPAY", transactionReference: ids.paymentId } },
        select: { order: { select: { orderNumber: true } } },
      })
    : null;
  return viaPayment?.order.orderNumber;
}

/** Razorpay's events for the webhook worker; a given-up event (money) alerts the owner. */
export const razorpayWebhookHandler: WebhookHandler = {
  handle: handleEvent,
  async givenUp(event, reason) {
    const ids = idsOf(event.payload);
    await queueSecurityAlertSafely({
      kind: "PAYMENT_PROBLEM",
      problem: "WEBHOOK_FAILED",
      orderNumber: await orderNumberFor(ids).catch(() => undefined),
      detail: `${event.eventType}: ${reason}`.slice(0, 300),
      eventId: `webhook-${event.id}`,
    });
  },
};
