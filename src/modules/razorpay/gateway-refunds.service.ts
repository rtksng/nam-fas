import "server-only";

import { randomUUID } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, NotFoundError, ProviderError, ValidationError } from "@/lib/errors";
import { runIdempotent, type IdempotencyContext, type IdempotentResult } from "@/lib/idempotency";
import { logger } from "@/lib/logger";
import { formatINR } from "@/lib/money";
import {
  createRefund,
  fetchRefund,
  listPaymentRefunds,
  RazorpayError,
  type RazorpayConfig,
  type RazorpayRefund,
} from "@/lib/payments/razorpay";
import { recordAudit } from "@/modules/audit/audit.service";
import { confirmDangerousAction } from "@/modules/auth/two-factor.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { lockOrderForPaymentsTx, recomputeOrderPaymentsTx } from "@/modules/payments/payments.core";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";

import { RAZORPAY_SYSTEM_CONTEXT, razorpayFailure, requireRazorpay } from "./razorpay.errors";
import {
  MIN_RAZORPAY_AMOUNT,
  refundableNow,
  refundStatusFromRazorpay,
  type GatewayRefundStatusValue,
} from "./razorpay.rules";
import type { RazorpayRefund as RazorpayRefundRequest } from "./razorpay.schemas";
import type { GatewayRefundDto, GatewayRefundResult } from "./razorpay.types";

/**
 * Refunds through Razorpay (docs/lifecycles.md §3; security plan 3.5):
 * 1. The amount is checked against what is left of the payment (refunds already made and those still on
 *    their way), then the admin's two-step code (or password) — so a mistake never uses up a code.
 * 2. The request is saved (REQUESTED) with its own idempotency key, the owner is alerted, and only then
 *    is Razorpay asked. An unanswered request is sent again with the same key, so it never refunds twice.
 * 3. Razorpay's answer moves it on: PENDING while the money is on its way, then PROCESSED, which adds the
 *    unchangeable `refunds` row (the order's refunded total and the customer's email follow); or FAILED.
 * Refunds made in the Razorpay Dashboard arrive by webhook and are recorded the same way.
 */

/** An unanswered refund request is sent again after these waits, then given up (and the owner alerted). */
const RESEND_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000];
const DASHBOARD_REASON = "Refunded in the Razorpay Dashboard";

const gatewayRefundSelect = {
  id: true,
  paymentId: true,
  orderId: true,
  amount: true,
  reason: true,
  status: true,
  razorpayRefundId: true,
  external: true,
  failureReason: true,
  createdAt: true,
  processedAt: true,
  checkedAt: true,
} satisfies Prisma.GatewayRefundSelect;

type GatewayRefundRow = Prisma.GatewayRefundGetPayload<{ select: typeof gatewayRefundSelect }>;

export function toGatewayRefundDto(row: GatewayRefundRow): GatewayRefundDto {
  return {
    id: row.id,
    paymentId: row.paymentId,
    orderId: row.orderId,
    amount: row.amount,
    reason: row.reason,
    status: row.status,
    razorpayRefundId: row.razorpayRefundId,
    external: row.external,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
    checkedAt: row.checkedAt?.toISOString() ?? null,
  };
}

/** The refunds through Razorpay of an order's payments that are not processed yet (on their way, or failed). */
export async function listOpenGatewayRefunds(orderId: string, client: Db = db): Promise<GatewayRefundDto[]> {
  const rows = await client.gatewayRefund.findMany({
    where: { orderId, status: { not: "PROCESSED" } },
    select: gatewayRefundSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map(toGatewayRefundDto);
}

async function readGatewayRefund(id: string, client: Db = db): Promise<GatewayRefundRow> {
  const row = await client.gatewayRefund.findUnique({ where: { id }, select: gatewayRefundSelect });
  if (!row) throw new NotFoundError("Refund");
  return row;
}

// ───────────── Ask for a refund ─────────────

/** POST /payments/{id}/razorpay-refunds (Idempotency-Key required). */
export async function refundThroughRazorpay(
  paymentId: string,
  input: RazorpayRefundRequest,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<GatewayRefundResult>> {
  const config = requireRazorpay();
  if (!Number.isSafeInteger(input.amount) || input.amount < MIN_RAZORPAY_AMOUNT) {
    throw new ValidationError("Razorpay's smallest refund is ₹1.", [
      { path: "amount", message: "Razorpay's smallest refund is ₹1." },
    ]);
  }
  const reserved = await withTransaction((tx) =>
    runIdempotent(tx, opts.idempotency, async () => ({
      gatewayRefundId: await reserveGatewayRefundTx(tx, paymentId, input, ctx),
    })),
  );
  const row = await sendGatewayRefund(config, reserved.data.gatewayRefundId, ctx, { interactive: true });
  if (row.status === "FAILED") {
    throw new ProviderError(`Razorpay refused the refund: ${row.failureReason ?? "it gave no reason"}`);
  }
  return { data: { gatewayRefund: row }, replayed: reserved.replayed, status: 201 };
}

/** Checks and saves a refund request under the order lock; returns its id. */
async function reserveGatewayRefundTx(
  tx: Tx,
  paymentId: string,
  input: RazorpayRefundRequest,
  ctx: ServiceContext,
): Promise<string> {
  const ref = await tx.payment.findUnique({ where: { id: paymentId }, select: { orderId: true } });
  if (!ref) throw new NotFoundError("Payment");
  const order = await lockOrderForPaymentsTx(tx, ref.orderId);
  const payment = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: {
      id: true,
      orderId: true,
      method: true,
      status: true,
      amount: true,
      transactionReference: true,
      refunds: { select: { amount: true } },
      gatewayRefunds: { where: { status: { in: ["REQUESTED", "PENDING"] } }, select: { amount: true } },
    },
  });
  if (payment.method !== "RAZORPAY" || !payment.transactionReference) {
    throw new BusinessRuleError(
      "Only payments made through Razorpay can be refunded through Razorpay. For other payments, return the money yourself and record the refund.",
    );
  }
  if (payment.status !== "SUCCEEDED") throw new BusinessRuleError("Only a successful payment can be refunded.");
  const refunded = payment.refunds.reduce((sum, refund) => sum + refund.amount, 0);
  const onTheirWay = payment.gatewayRefunds.reduce((sum, refund) => sum + refund.amount, 0);
  const refundable = refundableNow(payment.amount, refunded, onTheirWay, payment.status);
  if (refundable <= 0) {
    throw new BusinessRuleError(
      onTheirWay > 0
        ? "The rest of this payment is already being refunded."
        : "This payment has already been fully refunded.",
    );
  }
  if (input.amount > refundable) {
    throw new BusinessRuleError(
      `The refund of ${formatINR(input.amount)} is more than the ${formatINR(refundable)} that can still be refunded for this payment.`,
      { details: { refundableAmount: refundable } },
    );
  }

  const proof = await confirmDangerousAction(tx, ctx.adminId, { code: input.code, password: input.password }, ctx);
  const row = await tx.gatewayRefund.create({
    data: {
      paymentId: payment.id,
      orderId: payment.orderId,
      amount: input.amount,
      reason: input.reason,
      status: "REQUESTED",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      adminId: ctx.adminId,
      nextAttemptAt: new Date(),
    },
    select: { id: true },
  });
  await recordAudit(tx, ctx, {
    action: "refund.requested",
    entityType: "gateway_refund",
    entityId: row.id,
    summary: `Asked Razorpay to refund ${formatINR(input.amount)} of a ${formatINR(payment.amount)} payment for order ${order.orderNumber}`,
    changes: { orderId: order.id, paymentId: payment.id, amount: input.amount, confirmedWith: proof },
  });
  await queueSecurityAlert(tx, {
    kind: "RAZORPAY_REFUND_STARTED",
    orderNumber: order.orderNumber,
    amount: input.amount,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
    eventId: row.id,
  });
  return row.id;
}

/**
 * A refund nobody has to approve (storefront step 6): a website order paid after it was cancelled gets its
 * money back. Saved as REQUESTED in the caller's transaction; send it right after with
 * `refreshGatewayRefund` (the worker sends it again when that fails).
 */
export async function requestAutomaticRefundTx(
  tx: Tx,
  input: { paymentId: string; orderId: string; orderNumber: string; amount: number; reason: string },
  ctx: ServiceContext,
): Promise<string> {
  const row = await tx.gatewayRefund.create({
    data: {
      paymentId: input.paymentId,
      orderId: input.orderId,
      amount: input.amount,
      reason: input.reason.slice(0, 500),
      status: "REQUESTED",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      adminId: null,
      nextAttemptAt: new Date(),
    },
    select: { id: true },
  });
  await recordAudit(tx, ctx, {
    action: "refund.requested",
    entityType: "gateway_refund",
    entityId: row.id,
    summary: `Asked Razorpay to refund ${formatINR(input.amount)} automatically for order ${input.orderNumber}: ${input.reason}`,
    changes: { orderId: input.orderId, paymentId: input.paymentId, amount: input.amount, automatic: true },
  });
  return row.id;
}

/** The refund Razorpay made for our request, found by its receipt (our id), or null when there is none. */
async function findRefundByReceipt(
  config: RazorpayConfig,
  razorpayPaymentId: string,
  receipt: string,
): Promise<RazorpayRefund | null> {
  const refunds = await listPaymentRefunds(config, razorpayPaymentId);
  return refunds.find((refund) => refund.receipt === receipt) ?? null;
}

/**
 * Sends a REQUESTED refund to Razorpay (again, with the same idempotency key, when an earlier try got no
 * answer). `interactive`: the admin is waiting, so a refusal is reported to them rather than by email.
 */
async function sendGatewayRefund(
  config: RazorpayConfig,
  id: string,
  ctx: ServiceContext,
  options: { interactive: boolean },
): Promise<GatewayRefundDto> {
  const row = await db.gatewayRefund.findUnique({
    where: { id },
    select: {
      ...gatewayRefundSelect,
      attempts: true,
      idempotencyKey: true,
      payment: { select: { transactionReference: true } },
      order: { select: { orderNumber: true } },
    },
  });
  if (!row) throw new NotFoundError("Refund");
  if (row.status !== "REQUESTED") return toGatewayRefundDto(row);
  const razorpayPaymentId = row.payment.transactionReference;
  if (!razorpayPaymentId) throw new Error(`Refund ${id} belongs to a payment without a Razorpay id.`);

  // Counted before the request: a crash halfway still counts as a try. After the last planned wait the
  // request is given up once Razorpay confirms it has no such refund; until then it is looked for again.
  const lastTry = row.attempts >= RESEND_DELAYS_MS.length;
  const delay = RESEND_DELAYS_MS[Math.min(row.attempts, RESEND_DELAYS_MS.length - 1)] ?? 60_000;
  await db.gatewayRefund.update({
    where: { id },
    data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + delay) },
  });
  try {
    const remote = await createRefund(
      config,
      razorpayPaymentId,
      {
        amount: row.amount,
        receipt: row.id,
        notes: { order_number: row.order.orderNumber, refund_request_id: row.id },
      },
      row.idempotencyKey,
    );
    return await applyRazorpayRefund(row.id, remote, ctx);
  } catch (error) {
    if (!(error instanceof RazorpayError)) throw error;
    let found: RazorpayRefund | null | undefined;
    if (row.attempts > 0) {
      // An earlier try may have gone through: look for it before deciding anything.
      found = await findRefundByReceipt(config, razorpayPaymentId, row.id).catch(() => undefined);
      if (found) return applyRazorpayRefund(row.id, found, ctx);
    }
    const nothingThere = row.attempts === 0 || found === null;
    if (error.kind === "rejected" && nothingThere) {
      return failGatewayRefund(row.id, error.message, ctx, { alert: !options.interactive });
    }
    if (lastTry && found === null) {
      return failGatewayRefund(
        row.id,
        "Razorpay did not answer, even after several tries. Nothing was refunded.",
        ctx,
        { alert: true },
      );
    }
    logger.warn("razorpay refund request not answered; it is sent again later", { gatewayRefundId: id });
    return toGatewayRefundDto(await readGatewayRefund(id));
  }
}

async function failGatewayRefund(
  id: string,
  reason: string,
  ctx: ServiceContext,
  options: { alert: boolean },
): Promise<GatewayRefundDto> {
  return withTransaction(async (tx) => {
    const row = await readGatewayRefund(id, tx);
    const order = await lockOrderForPaymentsTx(tx, row.orderId);
    const updated = await tx.gatewayRefund.updateMany({
      where: { id, status: { in: ["REQUESTED", "PENDING"] } },
      data: { status: "FAILED", failureReason: reason.slice(0, 500), nextAttemptAt: null, checkedAt: new Date() },
    });
    if (updated.count === 1) {
      await recordAudit(tx, ctx, {
        action: "refund.failed",
        entityType: "gateway_refund",
        entityId: id,
        summary: `Razorpay did not refund ${formatINR(row.amount)} for order ${order.orderNumber}`,
        changes: { orderId: order.id, paymentId: row.paymentId, amount: row.amount, reason: reason.slice(0, 300) },
      });
      if (options.alert) {
        await queueSecurityAlert(tx, {
          kind: "PAYMENT_PROBLEM",
          problem: "REFUND_FAILED",
          orderNumber: order.orderNumber,
          amount: row.amount,
          detail: reason.slice(0, 200),
          eventId: `refund-failed-${id}`,
        });
      }
    }
    return toGatewayRefundDto(await readGatewayRefund(id, tx));
  });
}

/**
 * Records Razorpay's view of one of our refunds: PENDING, or PROCESSED (the `refunds` row, the order's
 * totals and the customer's email), or FAILED. A settled refund never changes again.
 */
async function applyRazorpayRefund(id: string, remote: RazorpayRefund, ctx: ServiceContext): Promise<GatewayRefundDto> {
  return withTransaction(async (tx) => {
    const ref = await readGatewayRefund(id, tx);
    const order = await lockOrderForPaymentsTx(tx, ref.orderId);
    const rows = await tx.$queryRaw<{ status: GatewayRefundStatusValue }[]>`
      SELECT status::text AS status FROM gateway_refunds WHERE id = ${id}::uuid FOR UPDATE`;
    const status = rows[0]?.status;
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: ref.paymentId },
      select: { transactionReference: true, amount: true, method: true },
    });
    if (remote.payment_id !== payment.transactionReference || remote.amount !== ref.amount) {
      throw new Error(`Razorpay refund ${remote.id} does not match refund request ${id}.`);
    }
    const now = new Date();
    if (status === "PROCESSED" || status === "FAILED") {
      await tx.gatewayRefund.update({ where: { id }, data: { checkedAt: now } });
      return toGatewayRefundDto(await readGatewayRefund(id, tx));
    }

    const next = refundStatusFromRazorpay(remote.status);
    if (next === "PROCESSED") {
      await settleProcessedTx(tx, id, remote, order, payment, ctx);
    } else if (next === "PENDING") {
      await tx.gatewayRefund.update({
        where: { id },
        data: { status: "PENDING", razorpayRefundId: remote.id, nextAttemptAt: null, checkedAt: now },
      });
    } else {
      await tx.gatewayRefund.update({
        where: { id },
        data: {
          status: "FAILED",
          razorpayRefundId: remote.id,
          failureReason: "Razorpay could not send the refund to the customer.",
          nextAttemptAt: null,
          checkedAt: now,
        },
      });
      await recordAudit(tx, ctx, {
        action: "refund.failed",
        entityType: "gateway_refund",
        entityId: id,
        summary: `Razorpay could not refund ${formatINR(ref.amount)} for order ${order.orderNumber}`,
        changes: { orderId: order.id, paymentId: ref.paymentId, amount: ref.amount, razorpayRefundId: remote.id },
      });
      await queueSecurityAlert(tx, {
        kind: "PAYMENT_PROBLEM",
        problem: "REFUND_FAILED",
        orderNumber: order.orderNumber,
        amount: ref.amount,
        detail: `Refund ${remote.id}`,
        eventId: `refund-failed-${id}`,
      });
    }
    return toGatewayRefundDto(await readGatewayRefund(id, tx));
  });
}

/** A processed refund: the unchangeable refunds row, the order's totals, the audit entry and the email. */
async function settleProcessedTx(
  tx: Tx,
  id: string,
  remote: RazorpayRefund,
  order: { id: string; orderNumber: string; amountRefunded: number; paymentStatus: string },
  payment: { amount: number },
  ctx: ServiceContext,
): Promise<void> {
  const row = await tx.gatewayRefund.findUniqueOrThrow({
    where: { id },
    select: { paymentId: true, orderId: true, amount: true, reason: true, adminId: true, external: true },
  });
  const now = new Date();
  const refund = await tx.refund.create({
    data: {
      paymentId: row.paymentId,
      orderId: row.orderId,
      amount: row.amount,
      reason: row.reason,
      method: "RAZORPAY",
      reference: remote.id,
      refundedAt: now,
      notes: row.external ? DASHBOARD_REASON : null,
      adminId: row.adminId,
    },
    select: { id: true },
  });
  await tx.gatewayRefund.update({
    where: { id },
    data: {
      status: "PROCESSED",
      razorpayRefundId: remote.id,
      refundId: refund.id,
      processedAt: now,
      nextAttemptAt: null,
      checkedAt: now,
    },
  });
  const summary = await recomputeOrderPaymentsTx(tx, row.orderId);
  await recordAudit(tx, ctx, {
    action: "refund.recorded",
    entityType: "refund",
    entityId: refund.id,
    summary: `Razorpay refunded ${formatINR(row.amount)} of a ${formatINR(payment.amount)} payment for order ${order.orderNumber}${row.external ? " (made in the Razorpay Dashboard)" : ""}`,
    changes: {
      orderId: row.orderId,
      paymentId: row.paymentId,
      amount: row.amount,
      method: "RAZORPAY",
      razorpayRefundId: remote.id,
      amountRefunded: { from: order.amountRefunded, to: summary.amountRefunded },
      paymentStatus: { from: order.paymentStatus, to: summary.paymentStatus },
    },
  });
  await queueOrderEmail(tx, {
    type: "REFUND_ISSUED",
    orderId: row.orderId,
    keyParts: [refund.id],
    payload: { refundId: refund.id },
  });
}

// ───────────── Check ─────────────

/**
 * POST /gateway-refunds/{id}/check, and the background check: sends an unanswered request again, or
 * reads a refund that is on its way.
 */
export async function refreshGatewayRefund(
  id: string,
  ctx: ServiceContext = RAZORPAY_SYSTEM_CONTEXT,
): Promise<GatewayRefundDto> {
  const config = requireRazorpay();
  const row = await readGatewayRefund(id);
  if (row.status === "REQUESTED") return sendGatewayRefund(config, id, ctx, { interactive: ctx.adminId !== null });
  if (row.status !== "PENDING" || !row.razorpayRefundId) return toGatewayRefundDto(row);
  let remote: RazorpayRefund;
  try {
    remote = await fetchRefund(config, row.razorpayRefundId);
  } catch (error) {
    throw razorpayFailure(error, "show the refund");
  }
  return applyRazorpayRefund(id, remote, ctx);
}

/**
 * A refund webhook: ours (found by Razorpay's id or our receipt) moves on; one made in the Razorpay
 * Dashboard for a payment of this shop is recorded; anything else is not about this shop.
 */
export async function syncRazorpayRefund(razorpayRefundId: string): Promise<"PROCESSED" | "IGNORED"> {
  const config = requireRazorpay();
  const remote = await fetchRefund(config, razorpayRefundId);
  let row = await db.gatewayRefund.findUnique({ where: { razorpayRefundId }, select: { id: true } });
  if (!row && remote.receipt && /^[0-9a-f-]{36}$/.test(remote.receipt)) {
    row = await db.gatewayRefund.findUnique({ where: { id: remote.receipt }, select: { id: true } });
  }
  if (row) {
    await applyRazorpayRefund(row.id, remote, RAZORPAY_SYSTEM_CONTEXT);
    return "PROCESSED";
  }
  const payment = await db.payment.findUnique({
    where: { method_transactionReference: { method: "RAZORPAY", transactionReference: remote.payment_id } },
    select: { id: true, orderId: true },
  });
  if (!payment) return "IGNORED";
  if (refundStatusFromRazorpay(remote.status) === "FAILED") return "IGNORED";
  await recordDashboardRefund(payment, remote);
  return "PROCESSED";
}

/** Records a refund the owner made in the Razorpay Dashboard (once: Razorpay's refund id is unique). */
async function recordDashboardRefund(payment: { id: string; orderId: string }, remote: RazorpayRefund): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await lockOrderForPaymentsTx(tx, payment.orderId);
    const exists = await tx.gatewayRefund.findUnique({ where: { razorpayRefundId: remote.id }, select: { id: true } });
    if (exists) return;
    const current = await tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
      select: {
        amount: true,
        status: true,
        refunds: { select: { amount: true } },
        gatewayRefunds: { where: { status: { in: ["REQUESTED", "PENDING"] } }, select: { amount: true } },
      },
    });
    const refundable = refundableNow(
      current.amount,
      current.refunds.reduce((sum, refund) => sum + refund.amount, 0),
      current.gatewayRefunds.reduce((sum, refund) => sum + refund.amount, 0),
      current.status,
    );
    if (remote.amount > refundable) {
      throw new BusinessRuleError(
        `A refund made in the Razorpay Dashboard (${remote.id}, ${formatINR(remote.amount)}) is more than the ${formatINR(refundable)} left to refund on order ${order.orderNumber} here. Check the refunds recorded on the order.`,
      );
    }
    const row = await tx.gatewayRefund.create({
      data: {
        paymentId: payment.id,
        orderId: payment.orderId,
        amount: remote.amount,
        reason: DASHBOARD_REASON,
        status: "PENDING",
        idempotencyKey: `dashboard-${remote.id}`,
        razorpayRefundId: remote.id,
        external: true,
        checkedAt: new Date(),
      },
      select: { id: true },
    });
    if (refundStatusFromRazorpay(remote.status) === "PROCESSED") {
      await settleProcessedTx(tx, row.id, remote, order, current, RAZORPAY_SYSTEM_CONTEXT);
    }
  });
}

/** Ids of refund requests the background check should send again or read now. */
export async function dueGatewayRefunds(now: Date, pendingEveryMs: number, limit = 20): Promise<string[]> {
  const rows = await db.gatewayRefund.findMany({
    where: {
      OR: [
        { status: "REQUESTED", nextAttemptAt: { lte: now } },
        {
          status: "PENDING",
          OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - pendingEveryMs) } }],
        },
      ],
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  return rows.map((row) => row.id);
}
