import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, InvalidStateTransitionError, NotFoundError, ProviderError } from "@/lib/errors";
import { runIdempotent, type IdempotencyContext, type IdempotentResult } from "@/lib/idempotency";
import { logger } from "@/lib/logger";
import { formatINR } from "@/lib/money";
import {
  cancelPaymentLink,
  createPaymentLink,
  fetchPayment,
  fetchPaymentLink,
  findPaymentLinkByReference,
  RazorpayError,
  type RazorpayConfig,
  type RazorpayPayment,
  type RazorpayPaymentLink,
} from "@/lib/payments/razorpay";
import { recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { lockOrderForPaymentsTx } from "@/modules/payments/payments.core";
import { balanceDue } from "@/modules/payments/payments.rules";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";
import { getSettings } from "@/modules/settings/settings.service";

import { recordRazorpayPaymentTx } from "./razorpay-payments.core";
import { RAZORPAY_SYSTEM_CONTEXT, razorpayFailure, requireRazorpay } from "./razorpay.errors";
import {
  isPaymentLinkOpen,
  linkStatusFromRazorpay,
  PAYMENT_LINK_STATUS_LABELS,
  paymentLinkBlockedReason,
  paymentLinkExpiry,
  paymentLinkReference,
  type PaymentLinkStatusValue,
} from "./razorpay.rules";
import type { PaymentLinkDto } from "./razorpay.types";

/**
 * Razorpay payment links for an order's balance due (docs/lifecycles.md §3):
 * - Making one saves it first (CREATING, which also keeps a second one from being made), then asks
 *   Razorpay. A lost answer is recovered by the link's reference, which Razorpay never accepts twice.
 * - Cancelling asks Razorpay first and changes nothing here unless Razorpay agrees.
 * - Checking (the "Check payment" button, every webhook and the background worker) reads the link from
 *   Razorpay and records each captured payment once, after confirming it with Razorpay's payment API.
 */

const linkSelect = {
  id: true,
  orderId: true,
  referenceId: true,
  razorpayLinkId: true,
  shortUrl: true,
  amount: true,
  status: true,
  expiresAt: true,
  paidAt: true,
  cancelledAt: true,
  failureReason: true,
  checkedAt: true,
  createdAt: true,
} satisfies Prisma.PaymentLinkSelect;

type LinkRow = Prisma.PaymentLinkGetPayload<{ select: typeof linkSelect }>;

export function toPaymentLinkDto(row: LinkRow, now: Date = new Date()): PaymentLinkDto {
  return {
    id: row.id,
    orderId: row.orderId,
    referenceId: row.referenceId,
    razorpayLinkId: row.razorpayLinkId,
    shortUrl: row.shortUrl,
    amount: row.amount,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    failureReason: row.failureReason,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    isOpen: isPaymentLinkOpen(row, now),
  };
}

/** The order's payment links, newest first. */
export async function listPaymentLinks(orderId: string, client: Db = db): Promise<PaymentLinkDto[]> {
  const rows = await client.paymentLink.findMany({
    where: { orderId },
    select: linkSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const now = new Date();
  return rows.map((row) => toPaymentLinkDto(row, now));
}

async function readLink(linkId: string, client: Db = db): Promise<LinkRow> {
  const row = await client.paymentLink.findUnique({ where: { id: linkId }, select: linkSelect });
  if (!row) throw new NotFoundError("Payment link");
  return row;
}

async function orderNumberOf(client: Db, orderId: string): Promise<string> {
  const order = await client.order.findUnique({ where: { id: orderId }, select: { orderNumber: true } });
  return order?.orderNumber ?? "(unknown)";
}

// ───────────── Make a link ─────────────

/**
 * POST /orders/{id}/payment-links: a link for the order's balance due, valid for 7 days. Only prepaid
 * orders that owe something and have no open link. Repeating the request with the same Idempotency-Key
 * returns the same link (and finishes making it if the first attempt was cut off).
 */
export async function createOrderPaymentLink(
  orderId: string,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<PaymentLinkDto>> {
  const config = requireRazorpay();
  const reserved = await withTransaction((tx) =>
    runIdempotent(tx, opts.idempotency, async () => ({ linkId: await reservePaymentLinkTx(tx, orderId, ctx) })),
  );
  if ((await readLink(reserved.data.linkId)).status === "CREATING") {
    await settleCreatingLink(config, reserved.data.linkId, ctx, { throwOnFailure: true });
  }
  const link = await readLink(reserved.data.linkId);
  // A repeat of a request Razorpay refused gets the same answer (the admin then starts a new request).
  if (link.status === "FAILED") {
    throw new ProviderError(`Razorpay refused to create the payment link: ${link.failureReason ?? "no reason given"}`);
  }
  return { data: toPaymentLinkDto(link), replayed: reserved.replayed, status: 201 };
}

/** Saves a new link as CREATING under the order lock, after the order's checks. Returns its id. */
async function reservePaymentLinkTx(tx: Tx, orderId: string, ctx: ServiceContext): Promise<string> {
  const order = await lockOrderForPaymentsTx(tx, orderId);
  const { paymentMode } = await tx.order.findUniqueOrThrow({ where: { id: order.id }, select: { paymentMode: true } });
  const now = new Date();
  const open = await tx.paymentLink.findUnique({
    where: { openOrderId: order.id },
    select: { id: true, status: true, expiresAt: true, amount: true },
  });
  if (open && !isPaymentLinkOpen(open, now)) {
    // Past its expiry: Razorpay no longer takes payments on it (a later check still records any made before).
    await tx.paymentLink.update({ where: { id: open.id }, data: { status: "EXPIRED", openOrderId: null } });
    await recordAudit(tx, ctx, {
      action: "payment_link.expired",
      entityType: "payment_link",
      entityId: open.id,
      summary: `The payment link for ${formatINR(open.amount)} for order ${order.orderNumber} expired`,
      changes: { orderId: order.id },
    });
  }
  const due = balanceDue(order.grandTotal, order.amountPaid, order.status);
  const blocked = paymentLinkBlockedReason({
    configured: true,
    orderStatus: order.status,
    paymentMode,
    balanceDue: due,
    hasOpenLink: open !== null && isPaymentLinkOpen(open, now),
  });
  if (blocked) throw new BusinessRuleError(blocked);

  const made = await tx.paymentLink.count({ where: { orderId: order.id } });
  const link = await tx.paymentLink.create({
    data: {
      orderId: order.id,
      openOrderId: order.id,
      referenceId: paymentLinkReference(order.orderNumber, made + 1),
      amount: due,
      status: "CREATING",
      expiresAt: paymentLinkExpiry(now),
      adminId: ctx.adminId,
    },
    select: { id: true },
  });
  return link.id;
}

/**
 * Asks Razorpay for a CREATING link, or finds it there by its reference when an earlier request (or this
 * one) went through without an answer. Razorpay's refusal marks it FAILED; no answer at all leaves it for
 * the background check. With `throwOnFailure`, the admin gets the reason.
 */
async function settleCreatingLink(
  config: RazorpayConfig,
  linkId: string,
  ctx: ServiceContext,
  options: { throwOnFailure: boolean },
): Promise<void> {
  const link = await db.paymentLink.findUnique({
    where: { id: linkId },
    select: {
      ...linkSelect,
      order: { select: { orderNumber: true, customerName: true, customerPhone: true, customerEmail: true } },
    },
  });
  if (!link || link.status !== "CREATING") return;

  let remote: RazorpayPaymentLink | null = null;
  let failure: RazorpayError | null = null;
  try {
    const settings = await getSettings();
    remote = await createPaymentLink(config, {
      amount: link.amount,
      referenceId: link.referenceId,
      description: `Order ${link.order.orderNumber} from ${settings.shopName}`,
      expireBy: link.expiresAt,
      customer: {
        name: link.order.customerName,
        contact: link.order.customerPhone,
        email: link.order.customerEmail,
      },
      notes: { order_number: link.order.orderNumber, payment_link_id: link.id },
    });
  } catch (error) {
    if (!(error instanceof RazorpayError)) throw error;
    failure = error;
    try {
      remote = await findPaymentLinkByReference(config, link.referenceId);
    } catch (lookupError) {
      logger.warn("payment link could not be looked up after a failed create", { linkId, error: lookupError });
      if (options.throwOnFailure) {
        throw new ProviderError("Razorpay did not answer. Please try again in a moment.", { unavailable: true });
      }
      return;
    }
  }

  if (remote) {
    await activateLink(config, link, link.order.orderNumber, remote, ctx);
    return;
  }
  if (failure?.kind === "rejected") {
    await failLink(link, link.order.orderNumber, failure.message, ctx);
    if (options.throwOnFailure) throw razorpayFailure(failure, "create the payment link");
    return;
  }
  if (options.throwOnFailure) {
    throw new ProviderError(
      "Razorpay did not answer. The shop checks again in a few minutes, so refresh the page then.",
      { unavailable: true },
    );
  }
}

/** Marks a CREATING link ACTIVE with Razorpay's id and address (once), then records anything already paid. */
async function activateLink(
  config: RazorpayConfig,
  link: LinkRow,
  orderNumber: string,
  remote: RazorpayPaymentLink,
  ctx: ServiceContext,
): Promise<void> {
  if (
    remote.amount !== link.amount ||
    remote.currency !== "INR" ||
    (remote.reference_id && remote.reference_id !== link.referenceId)
  ) {
    logger.error("razorpay payment link does not match the request", { linkId: link.id, razorpayLinkId: remote.id });
    await cancelPaymentLink(config, remote.id).catch(() => undefined);
    await failLink(link, orderNumber, "Razorpay made a link that does not match this order, so it was cancelled.", ctx);
    throw new ProviderError(
      "Razorpay made a payment link that does not match this order, so it was cancelled. Please try again.",
    );
  }
  const now = new Date();
  const expiresAt = remote.expire_by ? new Date(remote.expire_by * 1000) : link.expiresAt;
  await withTransaction(async (tx) => {
    const updated = await tx.paymentLink.updateMany({
      where: { id: link.id, status: "CREATING" },
      data: {
        status: "ACTIVE",
        razorpayLinkId: remote.id,
        shortUrl: remote.short_url,
        razorpayOrderId: remote.order_id || null,
        expiresAt,
        checkedAt: now,
      },
    });
    if (updated.count === 0) return;
    await recordAudit(tx, ctx, {
      action: "payment_link.created",
      entityType: "payment_link",
      entityId: link.id,
      summary: `Created a Razorpay payment link for ${formatINR(link.amount)} for order ${orderNumber}`,
      changes: {
        orderId: link.orderId,
        amount: link.amount,
        referenceId: link.referenceId,
        razorpayLinkId: remote.id,
        expiresAt: expiresAt.toISOString(),
      },
    });
  });
  if (linkStatusFromRazorpay(remote.status) !== "ACTIVE" || (remote.payments?.length ?? 0) > 0) {
    await applyRemoteLink(config, link.id, remote, ctx);
  }
}

async function failLink(link: LinkRow, orderNumber: string, reason: string, ctx: ServiceContext): Promise<void> {
  await withTransaction(async (tx) => {
    const updated = await tx.paymentLink.updateMany({
      where: { id: link.id, status: "CREATING" },
      data: { status: "FAILED", openOrderId: null, failureReason: reason.slice(0, 500), checkedAt: new Date() },
    });
    if (updated.count === 0) return;
    await recordAudit(tx, ctx, {
      action: "payment_link.failed",
      entityType: "payment_link",
      entityId: link.id,
      summary: `Razorpay did not create the payment link for ${formatINR(link.amount)} for order ${orderNumber}`,
      changes: { orderId: link.orderId, amount: link.amount, reason: reason.slice(0, 300) },
    });
  });
}

// ───────────── Cancel ─────────────

/**
 * POST /payment-links/{id}/cancel. Razorpay decides: when it refuses because the link was just paid or has
 * expired, its real state is recorded instead (a fresh payment is then on the order).
 */
export async function cancelOrderPaymentLink(linkId: string, ctx: ServiceContext): Promise<PaymentLinkDto> {
  const config = requireRazorpay();
  let link = await readLink(linkId);
  if (link.status === "CREATING") {
    await settleCreatingLink(config, link.id, ctx, { throwOnFailure: true });
    link = await readLink(linkId);
  }
  if (link.status !== "ACTIVE" || !link.razorpayLinkId) {
    throw new InvalidStateTransitionError(
      `This payment link cannot be cancelled: it is ${PAYMENT_LINK_STATUS_LABELS[link.status].toLowerCase()}.`,
    );
  }
  try {
    const remote = await cancelPaymentLink(config, link.razorpayLinkId);
    return await applyRemoteLink(config, link.id, remote, ctx);
  } catch (error) {
    if (!(error instanceof RazorpayError)) throw error;
    if (error.kind === "rejected") {
      const remote = await fetchPaymentLink(config, link.razorpayLinkId).catch(() => null);
      if (remote) {
        const after = await applyRemoteLink(config, link.id, remote, ctx);
        if (after.status === "PAID") {
          throw new BusinessRuleError(
            "The customer has just paid this link, so it was not cancelled. The payment is now on the order.",
          );
        }
        if (!after.isOpen) return after;
      }
    }
    throw razorpayFailure(error, "cancel the payment link");
  }
}

// ───────────── Check ─────────────

/**
 * Reads the link from Razorpay and records what it says (POST /payment-links/{id}/check, every webhook
 * about it, the background check). Safe to run any number of times, in any order.
 */
export async function refreshPaymentLink(
  linkId: string,
  ctx: ServiceContext = RAZORPAY_SYSTEM_CONTEXT,
): Promise<PaymentLinkDto> {
  const config = requireRazorpay();
  const link = await readLink(linkId);
  if (link.status === "CREATING") {
    await settleCreatingLink(config, link.id, ctx, { throwOnFailure: ctx.adminId !== null });
    return toPaymentLinkDto(await readLink(linkId));
  }
  if (!link.razorpayLinkId) return toPaymentLinkDto(link);
  let remote: RazorpayPaymentLink;
  try {
    remote = await fetchPaymentLink(config, link.razorpayLinkId);
  } catch (error) {
    throw razorpayFailure(error, "show the payment link");
  }
  return applyRemoteLink(config, link.id, remote, ctx);
}

/** Settles a CREATING link left by an unanswered request (background check). */
export async function settleStaleCreatingLink(linkId: string): Promise<void> {
  const config = requireRazorpay();
  await settleCreatingLink(config, linkId, RAZORPAY_SYSTEM_CONTEXT, { throwOnFailure: false });
}

function linkStatusAudit(
  status: PaymentLinkStatusValue,
): "payment_link.paid" | "payment_link.cancelled" | "payment_link.expired" {
  if (status === "PAID") return "payment_link.paid";
  if (status === "CANCELLED") return "payment_link.cancelled";
  return "payment_link.expired";
}

/**
 * Records Razorpay's view of a link: every captured payment not recorded yet (each confirmed with
 * Razorpay's payment API first, outside the transaction), then the link's status. A closed link is
 * never opened again here, because a newer link may be open for the order by then.
 */
async function applyRemoteLink(
  config: RazorpayConfig,
  linkId: string,
  remote: RazorpayPaymentLink,
  ctx: ServiceContext,
): Promise<PaymentLinkDto> {
  const current = await readLink(linkId);
  if (current.razorpayLinkId !== remote.id) {
    throw new Error(`Razorpay returned link ${remote.id} for payment link ${linkId}.`);
  }
  const captured = (remote.payments ?? []).filter(
    (entry) => entry.status === "captured" || entry.status === "refunded",
  );
  const recorded = new Set(
    (
      await db.payment.findMany({
        where: { method: "RAZORPAY", transactionReference: { in: captured.map((entry) => entry.payment_id) } },
        select: { transactionReference: true },
      })
    ).map((payment) => payment.transactionReference),
  );
  const confirmed: RazorpayPayment[] = [];
  for (const entry of captured) {
    if (!recorded.has(entry.payment_id)) confirmed.push(await fetchPayment(config, entry.payment_id));
  }

  const now = new Date();
  return withTransaction(async (tx) => {
    await lockOrderForPaymentsTx(tx, current.orderId);
    const rows = await tx.$queryRaw<
      { status: PaymentLinkStatusValue; paid_at: Date | null; cancelled_at: Date | null }[]
    >`
      SELECT status::text AS status, paid_at, cancelled_at FROM payment_links WHERE id = ${linkId}::uuid FOR UPDATE`;
    const locked = rows[0];
    if (!locked) throw new NotFoundError("Payment link");

    for (const payment of confirmed) await recordLinkPaymentTx(tx, current, remote, payment, ctx);

    const reported = linkStatusFromRazorpay(remote.status);
    const next: PaymentLinkStatusValue = reported === "ACTIVE" && locked.status !== "ACTIVE" ? locked.status : reported;
    await tx.paymentLink.update({
      where: { id: linkId },
      data: {
        status: next,
        openOrderId: next === "ACTIVE" ? current.orderId : null,
        paidAt: next === "PAID" ? (locked.paid_at ?? now) : null,
        cancelledAt: next === "CANCELLED" ? (locked.cancelled_at ?? now) : null,
        razorpayOrderId: remote.order_id || undefined,
        checkedAt: now,
      },
    });
    if (next !== locked.status) {
      const orderNumber = await orderNumberOf(tx, current.orderId);
      const words =
        next === "PAID"
          ? "was paid"
          : next === "CANCELLED"
            ? ctx.adminId
              ? "was cancelled"
              : "was cancelled at Razorpay"
            : "expired";
      await recordAudit(tx, ctx, {
        action: linkStatusAudit(next),
        entityType: "payment_link",
        entityId: linkId,
        summary: `The payment link for ${formatINR(current.amount)} for order ${orderNumber} ${words}`,
        changes: { orderId: current.orderId, status: { from: locked.status, to: next } },
      });
    }
    return toPaymentLinkDto(await readLink(linkId, tx), now);
  });
}

/**
 * Records one captured Razorpay payment of a link (once: the pair method + Razorpay payment id is
 * unique). A payment that would take the order past its total is not recorded: the owner is alerted
 * to refund it. A payment for a cancelled or returned order is recorded, and the owner alerted.
 */
async function recordLinkPaymentTx(
  tx: Tx,
  link: LinkRow,
  remote: RazorpayPaymentLink,
  payment: RazorpayPayment,
  ctx: ServiceContext,
): Promise<void> {
  if (remote.order_id && payment.order_id && payment.order_id !== remote.order_id) {
    logger.error("razorpay payment belongs to another order", { linkId: link.id, paymentId: payment.id });
    return;
  }
  const result = await recordRazorpayPaymentTx(
    tx,
    {
      orderId: link.orderId,
      payment,
      gatewayOrderId: payment.order_id || remote.order_id || null,
      paymentLinkId: link.id,
      via: "payment link",
      subject: { entityType: "payment_link", entityId: link.id },
    },
    ctx,
  );
  if (result.outcome !== "recorded") return;
  await queueOrderEmail(tx, {
    type: "PAYMENT_RECEIVED",
    orderId: link.orderId,
    keyParts: [result.paymentRowId],
    payload: { paymentId: result.paymentRowId },
  });
  const { before: order } = result;
  if (order.status === "CANCELLED" || order.status === "RETURNED") {
    await queueSecurityAlert(tx, {
      kind: "PAYMENT_PROBLEM",
      problem: "PAID_AFTER_CANCELLATION",
      orderNumber: order.orderNumber,
      amount: payment.amount,
      detail: `Payment ${payment.id}`,
      eventId: payment.id,
    });
  }
}

/** The shop's link with this Razorpay id (webhooks), or null. */
export async function findPaymentLinkIdByRazorpayId(razorpayLinkId: string): Promise<string | null> {
  const link = await db.paymentLink.findUnique({ where: { razorpayLinkId }, select: { id: true } });
  return link?.id ?? null;
}

/** The shop's link behind a Razorpay order id (payment.captured webhooks), or null. */
export async function findPaymentLinkIdByRazorpayOrder(razorpayOrderId: string): Promise<string | null> {
  const link = await db.paymentLink.findFirst({
    where: { razorpayOrderId },
    select: { id: true },
    orderBy: { createdAt: "desc" },
  });
  return link?.id ?? null;
}
