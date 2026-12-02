import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction } from "@/lib/db";
import { AppError, ConflictError, ValidationError } from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { logger } from "@/lib/logger";
import {
  fetchPayment,
  fetchRefund,
  getRazorpayConfig,
  listPayments,
  listRefunds,
  RazorpayError,
  type RazorpayConfig,
  type RazorpayPayment,
  type RazorpayRefund,
} from "@/lib/payments/razorpay";
import { recordAudit } from "@/modules/audit/audit.service";
import { queueSecurityAlertSafely } from "@/modules/security-alerts/security-alerts.service";
import { getSettings } from "@/modules/settings/settings.service";

import { syncRazorpayRefund } from "./gateway-refunds.service";
import { findPaymentLinkIdByRazorpayOrder, refreshPaymentLink } from "./payment-links.service";
import { RAZORPAY_SYSTEM_CONTEXT, razorpayFailure, requireRazorpay } from "./razorpay.errors";
import { refundStatusFromRazorpay } from "./razorpay.rules";
import type { ReconciliationRunDto } from "./razorpay.types";
import {
  differenceText,
  isReconciliationDue,
  previousDay,
  RECONCILIATION_EMAIL_LINES,
  reconciliationDayLabel,
  reconciliationDayProblem,
  reconciliationWindow,
  STUCK_REFUND_MS,
  type ReconciliationDifference,
  type ReconciliationDifferenceKind,
  type ReconciliationFix,
  type ReconciliationStatusValue,
} from "./reconciliation.rules";

/**
 * The daily reconciliation (security plan 3.5, P2): Razorpay's payments and refunds of one business day
 * are compared with the shop's records.
 * 1. Razorpay's lists of the day's payments and refunds are read (page by page).
 * 2. Whatever a lost webhook would have recorded is recorded now, through the same code as the webhook:
 *    captured payments of the shop's payment links, and processed refunds of the shop's payments.
 * 3. What still differs is listed: payments or refunds one side has and the other has not, different
 *    amounts, and refunds through Razorpay waiting for more than a day. The owner is emailed (once per
 *    day) when anything differs.
 * One row per day (`reconciliation_runs`): the worker runs yesterday's from 2 am business time and tries
 * again every 30 minutes when Razorpay cannot be reached; the admin can run any recent day again.
 */

const PROVIDER = "RAZORPAY";
/** A run left RUNNING longer than this (a crashed process) may be taken over. */
const CLAIM_LEASE_MS = 10 * 60_000;
/** A failed scheduled run is tried again after this. */
const RETRY_AFTER_MS = 30 * 60_000;
/** The owner is emailed when the day's check has failed this often (about 8 hours of retries). */
const ALERT_AFTER_FAILED_ATTEMPTS = 16;
/** Links made shortly before the day whose Razorpay order is not known yet are read first (at most). */
const LINKS_TO_READ_MAX = 50;

const runSelect = {
  id: true,
  day: true,
  status: true,
  paymentsChecked: true,
  refundsChecked: true,
  fixed: true,
  differences: true,
  attempts: true,
  lastError: true,
  finishedAt: true,
  updatedAt: true,
  adminId: true,
} satisfies Prisma.ReconciliationRunSelect;

type RunRow = Prisma.ReconciliationRunGetPayload<{ select: typeof runSelect }>;

function dayDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function asArray<T>(value: Prisma.JsonValue): T[] {
  return Array.isArray(value) ? (value as unknown as T[]) : [];
}

export function toReconciliationRunDto(row: RunRow): ReconciliationRunDto {
  return {
    id: row.id,
    day: row.day.toISOString().slice(0, 10),
    status: row.status,
    paymentsChecked: row.paymentsChecked,
    refundsChecked: row.refundsChecked,
    fixed: asArray<ReconciliationFix>(row.fixed),
    differences: asArray<ReconciliationDifference>(row.differences),
    attempts: row.attempts,
    lastError: row.lastError,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    manual: row.adminId !== null,
  };
}

/** The latest days' results, newest day first. */
export async function listReconciliationRuns(limit = 14): Promise<ReconciliationRunDto[]> {
  const rows = await db.reconciliationRun.findMany({
    where: { provider: PROVIDER },
    select: runSelect,
    orderBy: { day: "desc" },
    take: limit,
  });
  return rows.map(toReconciliationRunDto);
}

// ───────────── One day ─────────────

/** Claims the day's row (made if it does not exist) for this run; ConflictError while another run holds it. */
async function claimRun(day: string, adminId: string | null, now: Date): Promise<string> {
  const claim = () =>
    withTransaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; status: ReconciliationStatusValue; claimed_at: Date | null }[]>`
        SELECT id, status::text AS status, claimed_at FROM reconciliation_runs
        WHERE provider = ${PROVIDER} AND day = ${day}::date
        FOR UPDATE`;
      const existing = rows[0];
      if (
        existing?.status === "RUNNING" &&
        existing.claimed_at &&
        existing.claimed_at.getTime() > now.getTime() - CLAIM_LEASE_MS
      ) {
        throw new ConflictError("The check for this day is running already. Try again in a minute.");
      }
      const data = {
        status: "RUNNING" as const,
        claimedAt: now,
        finishedAt: null,
        attempts: { increment: 1 },
        adminId,
      };
      if (existing) {
        await tx.reconciliationRun.update({ where: { id: existing.id }, data, select: { id: true } });
        return existing.id;
      }
      const created = await tx.reconciliationRun.create({
        data: { provider: PROVIDER, day: dayDate(day), status: "RUNNING", claimedAt: now, attempts: 1, adminId },
        select: { id: true },
      });
      return created.id;
    });
  try {
    return await claim();
  } catch (error) {
    // Another process made the day's row at the same moment: claim that one (or hear that it runs).
    if (isUniqueViolation(error)) return claim();
    throw error;
  }
}

function isCaptured(payment: RazorpayPayment): boolean {
  return payment.captured === true || payment.status === "captured" || payment.status === "refunded";
}

/** Razorpay's answer, or null when Razorpay says it has no such item; no answer is an error (run again). */
async function orNullWhenUnknown<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof RazorpayError && error.kind === "rejected") return null;
    throw error;
  }
}

interface DayResult {
  paymentsChecked: number;
  refundsChecked: number;
  fixed: ReconciliationFix[];
  differences: ReconciliationDifference[];
}

/** Steps 1–3 above for one window. */
async function compareDay(
  config: RazorpayConfig,
  window: { from: Date; to: Date },
  timeZone: string,
  now: Date,
): Promise<DayResult> {
  const remotePayments = await listPayments(config, window);
  const remoteRefunds = await listRefunds(config, window);
  const captured = remotePayments.filter(isCaptured);
  const fixed: ReconciliationFix[] = [];
  const differences: ReconciliationDifference[] = [];
  const differ = (
    kind: ReconciliationDifferenceKind,
    details: {
      razorpayId: string | null;
      orderNumber: string | null;
      amount: number;
      shopAmount?: number | null;
      since?: Date;
    },
  ) =>
    differences.push({
      kind,
      razorpayId: details.razorpayId,
      orderNumber: details.orderNumber,
      amount: details.amount,
      shopAmount: details.shopAmount ?? null,
      text: differenceText(kind, { ...details, timeZone }),
    });

  // ── 2a. Payments a lost webhook would have recorded. Links made shortly before the day whose
  //        Razorpay order is not known yet are read first (that alone records their payments), then the
  //        link of every captured payment still missing.
  const capturedIds = captured.map((payment) => payment.id);
  const recordedBefore = await recordedPaymentRefs(capturedIds);
  const unknownOrders = await db.paymentLink.findMany({
    where: {
      razorpayOrderId: null,
      razorpayLinkId: { not: null },
      createdAt: { gte: new Date(window.from.getTime() - 8 * 24 * 3_600_000), lt: window.to },
    },
    select: { id: true },
    take: LINKS_TO_READ_MAX,
  });
  for (const link of unknownOrders) await unlessRefused(refreshPaymentLink(link.id, RAZORPAY_SYSTEM_CONTEXT));
  const recordedNow = await recordedPaymentRefs(capturedIds);
  for (const payment of captured) {
    if (recordedNow.has(payment.id) || !payment.order_id) continue;
    const linkId = await findPaymentLinkIdByRazorpayOrder(payment.order_id);
    if (linkId) await unlessRefused(refreshPaymentLink(linkId, RAZORPAY_SYSTEM_CONTEXT));
    else await unlessRefused(settleWebsitePayment(payment.order_id));
  }
  const recordedAfter = await recordedPaymentRefs(capturedIds);
  for (const payment of captured) {
    if (recordedBefore.has(payment.id) || !recordedAfter.has(payment.id)) continue;
    fixed.push({
      kind: "PAYMENT_RECORDED",
      razorpayId: payment.id,
      orderNumber: await orderNumberOfPayment(payment.id),
      amount: payment.amount,
    });
  }

  // ── 2b. Refunds a lost webhook would have recorded (ours, or made in the Razorpay Dashboard).
  for (const refund of remoteRefunds) {
    if (refundStatusFromRazorpay(refund.status) !== "PROCESSED") continue;
    const local = await db.gatewayRefund.findUnique({
      where: { razorpayRefundId: refund.id },
      select: { status: true },
    });
    if (local?.status === "PROCESSED") continue;
    // Not about a payment of this shop: left alone here (step 3b decides whether it matters).
    if (!(await recordedPaymentRefs([refund.payment_id])).has(refund.payment_id)) continue;
    await unlessRefused(syncRazorpayRefund(refund.id));
    const after = await db.gatewayRefund.findUnique({
      where: { razorpayRefundId: refund.id },
      select: { status: true, order: { select: { orderNumber: true } } },
    });
    if (after?.status === "PROCESSED") {
      fixed.push({
        kind: "REFUND_RECORDED",
        razorpayId: refund.id,
        orderNumber: after.order.orderNumber,
        amount: refund.amount,
      });
    }
  }

  // ── 3a. Payments: Razorpay's captured ones against the shop's, both ways.
  const localPayments = await db.payment.findMany({
    where: {
      method: "RAZORPAY",
      OR: [
        { transactionReference: { in: captured.map((payment) => payment.id) } },
        { paidAt: { gte: window.from, lt: window.to } },
      ],
    },
    select: {
      amount: true,
      paidAt: true,
      transactionReference: true,
      order: { select: { orderNumber: true } },
    },
  });
  const localByRef = new Map(localPayments.map((payment) => [payment.transactionReference ?? "", payment]));
  const remoteById = new Map(remotePayments.map((payment) => [payment.id, payment]));
  for (const payment of captured) {
    const local = localByRef.get(payment.id);
    if (!local) {
      const linkId = payment.order_id ? await findPaymentLinkIdByRazorpayOrder(payment.order_id) : null;
      const link = linkId
        ? await db.paymentLink.findUnique({
            where: { id: linkId },
            select: { order: { select: { orderNumber: true } } },
          })
        : null;
      const websiteOrder =
        !link && payment.order_id
          ? await db.order.findUnique({ where: { gatewayOrderId: payment.order_id }, select: { orderNumber: true } })
          : null;
      differ("PAYMENT_NOT_RECORDED", {
        razorpayId: payment.id,
        orderNumber: link?.order.orderNumber ?? websiteOrder?.orderNumber ?? null,
        amount: payment.amount,
      });
    } else if (local.amount !== payment.amount) {
      differ("PAYMENT_AMOUNT_DIFFERS", {
        razorpayId: payment.id,
        orderNumber: local.order.orderNumber,
        amount: payment.amount,
        shopAmount: local.amount,
      });
    }
  }
  for (const local of localPayments) {
    const ref = local.transactionReference;
    if (!ref || local.paidAt < window.from || local.paidAt >= window.to) continue;
    // Not in Razorpay's list for the day: asked directly (it may sit just across the day's edge).
    const remote = remoteById.get(ref) ?? (await orNullWhenUnknown(fetchPayment(config, ref)));
    if (!remote || !isCaptured(remote)) {
      differ("PAYMENT_NOT_AT_RAZORPAY", {
        razorpayId: ref,
        orderNumber: local.order.orderNumber,
        amount: local.amount,
      });
    }
  }

  // ── 3b. Refunds: Razorpay's against the shop's, both ways (only refunds of the shop's payments count:
  //        Razorpay also refunds payments it never captured, such as a second payment on a paid link).
  const ourPaymentRefs = await recordedPaymentRefs(remoteRefunds.map((refund) => refund.payment_id));
  const localRefunds = await db.gatewayRefund.findMany({
    where: {
      OR: [
        { razorpayRefundId: { in: remoteRefunds.map((refund) => refund.id) } },
        { status: "PROCESSED", processedAt: { gte: window.from, lt: window.to } },
      ],
    },
    select: {
      amount: true,
      status: true,
      processedAt: true,
      razorpayRefundId: true,
      order: { select: { orderNumber: true } },
    },
  });
  const localByRefundId = new Map(localRefunds.map((refund) => [refund.razorpayRefundId ?? "", refund]));
  const remoteRefundById = new Map(remoteRefunds.map((refund) => [refund.id, refund]));
  for (const refund of remoteRefunds) {
    if (!ourPaymentRefs.has(refund.payment_id)) continue;
    const local = localByRefundId.get(refund.id);
    const status = refundStatusFromRazorpay(refund.status);
    const orderNumber = local?.order.orderNumber ?? (await orderNumberOfPayment(refund.payment_id));
    if (status === "PROCESSED" && local?.status !== "PROCESSED") {
      differ("REFUND_NOT_RECORDED", { razorpayId: refund.id, orderNumber, amount: refund.amount });
    } else if (status === "PROCESSED" && local && local.amount !== refund.amount) {
      differ("REFUND_AMOUNT_DIFFERS", {
        razorpayId: refund.id,
        orderNumber,
        amount: refund.amount,
        shopAmount: local.amount,
      });
    } else if (status === "FAILED" && local?.status === "PROCESSED") {
      differ("REFUND_NOT_AT_RAZORPAY", { razorpayId: refund.id, orderNumber, amount: local.amount });
    }
  }
  for (const local of localRefunds) {
    const id = local.razorpayRefundId;
    if (!id || local.status !== "PROCESSED" || !local.processedAt) continue;
    if (local.processedAt < window.from || local.processedAt >= window.to || remoteRefundById.has(id)) continue;
    const remote: RazorpayRefund | null = await orNullWhenUnknown(fetchRefund(config, id));
    if (!remote || refundStatusFromRazorpay(remote.status) !== "PROCESSED") {
      differ("REFUND_NOT_AT_RAZORPAY", { razorpayId: id, orderNumber: local.order.orderNumber, amount: local.amount });
    }
  }

  // ── 3c. Refunds through Razorpay still waiting after a day (any day: they matter until settled).
  const stuck = await db.gatewayRefund.findMany({
    where: { status: { in: ["REQUESTED", "PENDING"] }, createdAt: { lt: new Date(now.getTime() - STUCK_REFUND_MS) } },
    select: { amount: true, createdAt: true, razorpayRefundId: true, order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  for (const refund of stuck) {
    differ("REFUND_STUCK", {
      razorpayId: refund.razorpayRefundId,
      orderNumber: refund.order.orderNumber,
      amount: refund.amount,
      since: refund.createdAt,
    });
  }

  return { paymentsChecked: captured.length, refundsChecked: remoteRefunds.length, fixed, differences };
}

/** A website checkout payment a lost webhook would have settled (the checkout module, loaded here only). */
async function settleWebsitePayment(razorpayOrderId: string): Promise<unknown> {
  const { settleCheckoutPayments } = await import("@/modules/checkout/checkout-payments.service");
  return settleCheckoutPayments(razorpayOrderId);
}

/**
 * Runs a fix-up step. When Razorpay refuses it for good (an unknown link, say) the run goes on and the
 * comparison reports what is still missing; when Razorpay does not answer, the run fails and is tried again.
 */
async function unlessRefused(task: Promise<unknown>): Promise<void> {
  try {
    await task;
  } catch (error) {
    const refused =
      (error instanceof RazorpayError && error.kind === "rejected") ||
      (error instanceof AppError && error.code === "PROVIDER_ERROR");
    if (!refused) throw error;
    logger.warn("reconciliation: a fix-up step was refused by Razorpay", { reason: error.message });
  }
}

/** Which of these Razorpay payment ids the shop has recorded. */
async function recordedPaymentRefs(razorpayPaymentIds: string[]): Promise<Set<string>> {
  if (razorpayPaymentIds.length === 0) return new Set();
  const rows = await db.payment.findMany({
    where: { method: "RAZORPAY", transactionReference: { in: [...new Set(razorpayPaymentIds)] } },
    select: { transactionReference: true },
  });
  return new Set(rows.map((row) => row.transactionReference ?? ""));
}

async function orderNumberOfPayment(razorpayPaymentId: string): Promise<string | null> {
  const payment = await db.payment.findUnique({
    where: { method_transactionReference: { method: "RAZORPAY", transactionReference: razorpayPaymentId } },
    select: { order: { select: { orderNumber: true } } },
  });
  return payment?.order.orderNumber ?? null;
}

function failureText(error: unknown): string {
  if (error instanceof RazorpayError) return error.message;
  if (error instanceof AppError) return error.message;
  return "Unexpected error (details are in the server log).";
}

/**
 * Compares one business-local day ("YYYY-MM-DD") now. `ctx` is the admin who asked (audited), or the
 * Razorpay system context for the daily schedule. Throws ConflictError while another run holds the day,
 * and the Razorpay failure (after recording it on the day's row) when Razorpay cannot be asked.
 */
export async function reconcileDay(
  day: string,
  ctx: ServiceContext = RAZORPAY_SYSTEM_CONTEXT,
  now: Date = new Date(),
): Promise<ReconciliationRunDto> {
  const config = requireRazorpay();
  const { timeZone } = await getSettings();
  const problem = reconciliationDayProblem(day, now, timeZone);
  if (problem) throw new ValidationError(problem, [{ path: "day", message: problem }]);
  const runId = await claimRun(day, ctx.adminId, now);

  let result: DayResult;
  try {
    result = await compareDay(config, reconciliationWindow(day, timeZone), timeZone, now);
  } catch (error) {
    const message = failureText(error).slice(0, 500);
    logger.warn("razorpay reconciliation failed", {
      day,
      reason: message,
      error: error instanceof RazorpayError ? undefined : error,
    });
    await db.reconciliationRun.update({
      where: { id: runId },
      data: { status: "FAILED", lastError: message, claimedAt: null },
    });
    throw razorpayFailure(error, "list the day's payments");
  }

  const status: ReconciliationStatusValue = result.differences.length > 0 ? "DIFFERENCES" : "MATCHED";
  const row = await db.reconciliationRun.update({
    where: { id: runId },
    data: {
      status,
      paymentsChecked: result.paymentsChecked,
      refundsChecked: result.refundsChecked,
      fixed: result.fixed as unknown as Prisma.InputJsonValue,
      differences: result.differences as unknown as Prisma.InputJsonValue,
      lastError: null,
      claimedAt: null,
      finishedAt: new Date(),
    },
    select: runSelect,
  });
  if (ctx.adminId) {
    await recordAudit(db, ctx, {
      action: "razorpay.reconciled",
      entityType: "reconciliation",
      entityId: runId,
      summary: `Compared Razorpay with the shop for ${reconciliationDayLabel(day)}: ${
        status === "MATCHED" ? "everything matched" : `${result.differences.length} difference(s)`
      }`,
      changes: { day, status, fixed: result.fixed.length, differences: result.differences.length },
    });
  }
  if (status === "DIFFERENCES") {
    await queueSecurityAlertSafely({
      kind: "RAZORPAY_RECONCILIATION",
      day,
      count: result.differences.length,
      lines: result.differences.slice(0, RECONCILIATION_EMAIL_LINES).map((difference) => difference.text),
      eventId: `reconciliation-${day}`,
    });
  }
  if (result.fixed.length > 0) {
    logger.info("razorpay reconciliation recorded what a webhook missed", { day, fixed: result.fixed.length });
  }
  return toReconciliationRunDto(row);
}

/** POST /payments/razorpay/reconciliations: a day by hand, yesterday when none is given. */
export async function reconcileDayByHand(input: { day?: string }, ctx: ServiceContext): Promise<ReconciliationRunDto> {
  const { timeZone } = await getSettings();
  const now = new Date();
  return reconcileDay(input.day ?? previousDay(now, timeZone), ctx, now);
}

export type DueReconciliationOutcome = "OFF" | "NOT_DUE" | "DONE" | "RUNNING" | "WAITING" | "RAN" | "FAILED";

/**
 * The daily schedule (called by the worker every few minutes): yesterday is compared once, from 2 am
 * business time, and tried again every 30 minutes while Razorpay cannot be reached; after 8 hours of
 * failures the owner is emailed (once).
 */
export async function runDueReconciliation(now: Date = new Date()): Promise<DueReconciliationOutcome> {
  if (!getRazorpayConfig()) return "OFF";
  const { timeZone } = await getSettings();
  if (!isReconciliationDue(now, timeZone)) return "NOT_DUE";
  const day = previousDay(now, timeZone);
  const row = await db.reconciliationRun.findUnique({
    where: { provider_day: { provider: PROVIDER, day: dayDate(day) } },
    select: { status: true, claimedAt: true, updatedAt: true },
  });
  if (row?.status === "MATCHED" || row?.status === "DIFFERENCES") return "DONE";
  if (row?.status === "RUNNING" && row.claimedAt && row.claimedAt.getTime() > now.getTime() - CLAIM_LEASE_MS)
    return "RUNNING";
  if (row?.status === "FAILED" && row.updatedAt.getTime() > now.getTime() - RETRY_AFTER_MS) return "WAITING";
  try {
    await reconcileDay(day, RAZORPAY_SYSTEM_CONTEXT, now);
    return "RAN";
  } catch (error) {
    if (error instanceof ConflictError) return "RUNNING";
    const failed = await db.reconciliationRun.findUnique({
      where: { provider_day: { provider: PROVIDER, day: dayDate(day) } },
      select: { status: true, attempts: true, lastError: true },
    });
    if (failed?.status === "FAILED" && failed.attempts >= ALERT_AFTER_FAILED_ATTEMPTS) {
      await queueSecurityAlertSafely({
        kind: "PAYMENT_PROBLEM",
        problem: "RECONCILIATION_FAILED",
        day,
        detail: failed.lastError ?? undefined,
        eventId: `reconciliation-failed-${day}`,
      });
    }
    return "FAILED";
  }
}
