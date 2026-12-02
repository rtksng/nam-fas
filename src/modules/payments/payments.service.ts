import "server-only";

import type { CodSettlementStatus, PaymentMethod, Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { pageMeta, pageToSkipTake } from "@/lib/api/pagination";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import {
  BusinessRuleError,
  ConflictError,
  InvalidStateTransitionError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { getRazorpayConfig } from "@/lib/payments/razorpay";
import { runIdempotent, type IdempotencyContext, type IdempotentResult } from "@/lib/idempotency";
import { formatINR } from "@/lib/money";
import { diffFields, recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { toGatewayRefundDto } from "@/modules/razorpay/gateway-refunds.service";
import { findOpenPaymentLink, OPEN_LINK_MESSAGES } from "@/modules/razorpay/payment-links.core";
import { listPaymentLinks } from "@/modules/razorpay/payment-links.service";
import { AWAITING_ONLINE_PAYMENT } from "@/modules/orders/orders.rules";

import { lockOrderForPaymentsTx, recomputeOrderPaymentsTx, type LockedOrderPaymentState } from "./payments.core";
import {
  balanceDue,
  deriveCodSettlementStatus,
  pendingCodAmount,
  refundableAmount,
  summarizePayments,
} from "./payments.rules";
import {
  PAYMENT_METHOD_LABELS,
  type CodSettlementStatusFilter,
  type ListCodSettlementsQuery,
  type RecordPayment,
  type RecordRefund,
  type UpdateCodSettlement,
  type VoidPayment,
} from "./payments.schemas";
import type {
  CodSettlementDto,
  CodSettlementList,
  OrderPaymentsDto,
  PaymentDto,
  PaymentMutationResult,
  RefundDto,
  RefundMutationResult,
} from "./payments.types";

/**
 * Payment management (docs/lifecycles.md §3): manual payment records, failed attempts, refunds,
 * voids and COD courier settlements. Order payment totals and status are always derived from the
 * records inside the writing transaction (`recomputeOrderPaymentsTx`).
 */

// `(tx)` primitives for other modules (orders, shipping) — also importable from payments.core.
export { lockOrderForPaymentsTx, recomputeOrderPaymentsTx, recordCodCollectionTx } from "./payments.core";

interface MutationOptions {
  idempotency?: IdempotencyContext;
}

// ───────────── Selects & DTO mapping ─────────────

const refundSelect = {
  id: true,
  paymentId: true,
  orderId: true,
  amount: true,
  reason: true,
  method: true,
  reference: true,
  refundedAt: true,
  notes: true,
  adminId: true,
  createdAt: true,
} satisfies Prisma.RefundSelect;

const paymentSelect = {
  id: true,
  orderId: true,
  method: true,
  status: true,
  amount: true,
  transactionReference: true,
  paidAt: true,
  notes: true,
  shipmentId: true,
  voidedAt: true,
  voidReason: true,
  adminId: true,
  createdAt: true,
  updatedAt: true,
  paymentLinkId: true,
  gatewayOrderId: true,
  gatewayMethod: true,
  gatewayFee: true,
  gatewayTax: true,
  refunds: { select: refundSelect, orderBy: [{ refundedAt: "desc" }, { createdAt: "desc" }] },
  // Refunds through Razorpay not in the refunds table yet: on their way, or failed.
  gatewayRefunds: {
    where: { status: { not: "PROCESSED" } },
    select: {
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
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  },
} satisfies Prisma.PaymentSelect;

const codSettlementSelect = {
  id: true,
  shipmentId: true,
  orderId: true,
  paymentId: true,
  codAmount: true,
  collectedAmount: true,
  collectedAt: true,
  settledAmount: true,
  deductionAmount: true,
  status: true,
  settlementReference: true,
  settledAt: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  order: { select: { orderNumber: true } },
  shipment: { select: { provider: true, courierName: true, awbNumber: true } },
} satisfies Prisma.CodSettlementSelect;

type RefundRow = Prisma.RefundGetPayload<{ select: typeof refundSelect }>;
type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>;
type CodSettlementRow = Prisma.CodSettlementGetPayload<{ select: typeof codSettlementSelect }>;

function toRefundDto(row: RefundRow): RefundDto {
  return {
    id: row.id,
    paymentId: row.paymentId,
    orderId: row.orderId,
    amount: row.amount,
    reason: row.reason,
    method: row.method,
    reference: row.reference,
    refundedAt: row.refundedAt.toISOString(),
    notes: row.notes,
    adminId: row.adminId,
    createdAt: row.createdAt.toISOString(),
  };
}

function isCodCollection(row: { method: PaymentMethod; shipmentId: string | null }): boolean {
  return row.method === "COD" || row.shipmentId !== null;
}

/** Σ refunds through Razorpay still on their way: they count against what can be refunded. */
function refundsOnTheirWay(row: Pick<PaymentRow, "gatewayRefunds">): number {
  return row.gatewayRefunds
    .filter((refund) => refund.status === "REQUESTED" || refund.status === "PENDING")
    .reduce((sum, refund) => sum + refund.amount, 0);
}

function toPaymentDto(row: PaymentRow): PaymentDto {
  const refunds = row.refunds.map(toRefundDto);
  const refundedAmount = refunds.reduce((sum, refund) => sum + refund.amount, 0);
  const pendingRefundAmount = refundsOnTheirWay(row);
  const refundable = refundableAmount(row.amount, refundedAmount + pendingRefundAmount, row.status);
  const codCollection = isCodCollection(row);
  const razorpay = row.method === "RAZORPAY";
  return {
    id: row.id,
    orderId: row.orderId,
    method: row.method,
    status: row.status,
    amount: row.amount,
    transactionReference: row.transactionReference,
    paidAt: row.paidAt.toISOString(),
    notes: row.notes,
    shipmentId: row.shipmentId,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidReason: row.voidReason,
    adminId: row.adminId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    isCodCollection: codCollection,
    refunds,
    refundedAmount,
    refundableAmount: refundable,
    canRefund: refundable > 0,
    // A Razorpay payment was confirmed by Razorpay: it is refunded, never voided.
    canVoid: row.status === "SUCCEEDED" && refunds.length === 0 && !codCollection && !razorpay,
    paymentLinkId: row.paymentLinkId,
    gatewayOrderId: row.gatewayOrderId,
    gatewayMethod: row.gatewayMethod,
    gatewayFee: row.gatewayFee,
    gatewayTax: row.gatewayTax,
    gatewayRefunds: row.gatewayRefunds.map(toGatewayRefundDto),
    pendingRefundAmount,
    canRefundThroughRazorpay: razorpay && refundable >= 100,
  };
}

function toCodSettlementDto(row: CodSettlementRow): CodSettlementDto {
  return {
    id: row.id,
    shipmentId: row.shipmentId,
    orderId: row.orderId,
    orderNumber: row.order.orderNumber,
    paymentId: row.paymentId,
    provider: row.shipment.provider,
    courierName: row.shipment.courierName,
    awbNumber: row.shipment.awbNumber,
    codAmount: row.codAmount,
    collectedAmount: row.collectedAmount,
    collectedAt: row.collectedAt.toISOString(),
    settledAmount: row.settledAmount,
    deductionAmount: row.deductionAmount,
    pendingAmount: pendingCodAmount(row.collectedAmount, row.settledAmount, row.deductionAmount),
    status: row.status,
    settlementReference: row.settlementReference,
    settledAt: row.settledAt?.toISOString() ?? null,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ───────────── Helpers ─────────────

function assertPositivePaise(amount: number, label: string): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ValidationError(`${label} must be a whole number of paise greater than zero.`);
  }
}

function methodLabel(method: PaymentMethod): string {
  return PAYMENT_METHOD_LABELS[method];
}

function duplicateReferenceError(
  method: PaymentMethod,
  reference: string,
  existing?: { id: string; status: string; orderNumber: string },
): ConflictError {
  const what = `reference "${reference}" (${methodLabel(method)})`;
  let message = `A payment with ${what} has already been recorded.`;
  if (existing?.status === "SUCCEEDED") {
    message = `A payment with ${what} is already recorded on order ${existing.orderNumber}.`;
  } else if (existing?.status === "FAILED") {
    message = `A failed payment attempt with ${what} is already recorded on order ${existing.orderNumber}. Use a different reference.`;
  } else if (existing?.status === "VOIDED") {
    message =
      `A voided ${methodLabel(method)} payment with reference "${reference}" exists on order ${existing.orderNumber}. ` +
      "Voided records are kept for history, so enter the reference with a suffix (for example “-1”).";
  }
  return new ConflictError(message, {
    details: {
      field: "transactionReference",
      ...(existing && { existingPaymentId: existing.id, orderNumber: existing.orderNumber }),
    },
  });
}

/**
 * Rejects a reference already used with the same method, ignoring letter case (the unique index is
 * exact). Plain `lower() = lower()` comparison: Prisma's insensitive `equals` is an unescaped ILIKE,
 * which would treat `%` and `_` in references as wildcards.
 */
async function assertReferenceAvailable(tx: Tx, method: PaymentMethod, reference: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string; status: string; order_number: string }[]>`
    SELECT p.id, p.status::text AS status, o.order_number
    FROM payments p
    JOIN orders o ON o.id = p.order_id
    WHERE p.method = ${method}::"PaymentMethod" AND lower(p.transaction_reference) = lower(${reference})
    ORDER BY p.created_at
    LIMIT 1`;
  const existing = rows[0];
  if (existing) {
    throw duplicateReferenceError(method, reference, {
      id: existing.id,
      status: existing.status,
      orderNumber: existing.order_number,
    });
  }
}

/** Reads the payment's order id, locks that order, then re-reads the payment under the lock. */
async function loadPaymentForUpdate(
  tx: Tx,
  paymentId: string,
): Promise<{ order: LockedOrderPaymentState; payment: PaymentRow }> {
  const ref = await tx.payment.findUnique({ where: { id: paymentId }, select: { orderId: true } });
  if (!ref) throw new NotFoundError("Payment");
  const order = await lockOrderForPaymentsTx(tx, ref.orderId);
  const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: paymentSelect });
  return { order, payment };
}

// ───────────── Queries ─────────────

/**
 * Payment overview of one order: summary (from the actual records), every payment record with its
 * refunds and refundable amount, and the order's COD settlements — newest first.
 */
export async function getOrderPayments(orderId: string, client: Db = db): Promise<OrderPaymentsDto> {
  const order = await client.order.findUnique({
    where: { id: orderId },
    select: { id: true, orderNumber: true, status: true, paymentMode: true, grandTotal: true },
  });
  if (!order) throw new NotFoundError("Order");

  const payments = await client.payment.findMany({
    where: { orderId },
    select: paymentSelect,
    orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  const settlements = await client.codSettlement.findMany({
    where: { orderId },
    select: codSettlementSelect,
    orderBy: [{ collectedAt: "desc" }, { createdAt: "desc" }],
  });

  const paymentDtos = payments.map(toPaymentDto);
  const paymentLinks = await listPaymentLinks(orderId, client);
  const razorpay = getRazorpayConfig();
  const paid = paymentDtos.filter((p) => p.status === "SUCCEEDED").reduce((sum, p) => sum + p.amount, 0);
  const refunded = paymentDtos.reduce((sum, p) => sum + p.refundedAmount, 0);
  const hasFailedAttempt = paymentDtos.some((p) => p.status === "FAILED");

  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    orderStatus: order.status,
    paymentMode: order.paymentMode,
    summary: summarizePayments({
      grandTotal: order.grandTotal,
      paid,
      refunded,
      hasFailedAttempt,
      orderStatus: order.status,
    }),
    payments: paymentDtos,
    codSettlements: settlements.map(toCodSettlementDto),
    paymentLinks,
    razorpay: { configured: razorpay !== null, mode: razorpay?.mode ?? null },
  };
}

function settlementStatusWhere(filter: CodSettlementStatusFilter | undefined): Prisma.CodSettlementWhereInput {
  if (!filter) return {};
  if (filter === "UNSETTLED") return { status: { in: ["PENDING", "PARTIALLY_SETTLED"] } };
  return { status: filter };
}

/**
 * COD settlements (newest collection first) with order number and shipment courier/AWB, plus
 * totals (collected, settled, deductions, pending) over every settlement matching the filter.
 */
export async function listCodSettlements(query: ListCodSettlementsQuery): Promise<CodSettlementList> {
  const where = settlementStatusWhere(query.status);
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const [rows, aggregate] = await Promise.all([
    db.codSettlement.findMany({
      where,
      select: codSettlementSelect,
      orderBy: [{ collectedAt: "desc" }, { id: "desc" }],
      skip,
      take,
    }),
    db.codSettlement.aggregate({
      where,
      _count: { _all: true },
      _sum: { collectedAmount: true, settledAmount: true, deductionAmount: true },
    }),
  ]);
  const total = aggregate._count._all;
  const collected = Number(aggregate._sum.collectedAmount ?? 0);
  const settled = Number(aggregate._sum.settledAmount ?? 0);
  const deductions = Number(aggregate._sum.deductionAmount ?? 0);
  return {
    data: rows.map(toCodSettlementDto),
    meta: {
      ...pageMeta(query.page, query.pageSize, total),
      totals: { count: total, collected, settled, deductions, pending: Math.max(0, collected - settled - deductions) },
    },
  };
}

// ───────────── Payments ─────────────

/**
 * Records a manual payment (UPI, bank transfer, cash, other) or a FAILED attempt against an order, only
 * where the order page offers "Record payment" (a failed try too, the owner's choice of 30 Nov 2026):
 * not on CANCELLED, RETURNED or AWAITING_PAYMENT orders, not on fully paid ones, not while a payment link
 * is open. SUCCEEDED payments never above the balance due; FAILED attempts are kept for history but do
 * not count. `(method, transactionReference)` must be unique.
 */
export async function recordPayment(
  input: RecordPayment,
  ctx: ServiceContext,
  opts: MutationOptions = {},
): Promise<IdempotentResult<PaymentMutationResult>> {
  assertPositivePaise(input.amount, "Payment amount");
  return withTransaction((tx) =>
    runIdempotent(tx, opts.idempotency, async () => {
      const order = await lockOrderForPaymentsTx(tx, input.orderId);
      const reference = input.transactionReference ?? null;
      if (reference) await assertReferenceAvailable(tx, input.method, reference);

      if (order.status === "CANCELLED" || order.status === "RETURNED") {
        throw new BusinessRuleError(
          `Payments cannot be recorded for a ${order.status === "CANCELLED" ? "cancelled" : "returned"} order.`,
        );
      }
      if (order.status === "AWAITING_PAYMENT") throw new BusinessRuleError(AWAITING_ONLINE_PAYMENT);
      const due = balanceDue(order.grandTotal, order.amountPaid, order.status);
      if (due === 0) throw new BusinessRuleError("This order is already fully paid; there is no balance due.");
      if (await findOpenPaymentLink(tx, order.id)) throw new BusinessRuleError(OPEN_LINK_MESSAGES.recordPayment);
      if (input.status === "SUCCEEDED" && input.amount > due) {
        throw new BusinessRuleError(
          `The payment of ${formatINR(input.amount)} is more than the balance due of ${formatINR(due)}.`,
          { details: { balanceDue: due } },
        );
      }

      let payment: PaymentRow;
      try {
        payment = await tx.payment.create({
          data: {
            orderId: order.id,
            method: input.method,
            status: input.status,
            amount: input.amount,
            transactionReference: reference,
            paidAt: input.paidAt ?? new Date(),
            notes: input.notes ?? null,
            adminId: ctx.adminId,
          },
          select: paymentSelect,
        });
      } catch (error) {
        // A concurrent request recorded the same reference first (the transaction is rolled back).
        if (reference && isUniqueViolation(error, "transaction_reference"))
          throw duplicateReferenceError(input.method, reference);
        throw error;
      }

      const summary = await recomputeOrderPaymentsTx(tx, order.id);
      await recordAudit(tx, ctx, {
        action: "payment.recorded",
        entityType: "payment",
        entityId: payment.id,
        summary:
          input.status === "FAILED"
            ? `Recorded a failed payment attempt of ${formatINR(input.amount)} (${methodLabel(input.method)}) for order ${order.orderNumber}`
            : `Recorded a payment of ${formatINR(input.amount)} (${methodLabel(input.method)}) for order ${order.orderNumber}`,
        changes: {
          orderId: order.id,
          method: input.method,
          status: input.status,
          amount: input.amount,
          amountPaid: { from: order.amountPaid, to: summary.amountPaid },
          paymentStatus: { from: order.paymentStatus, to: summary.paymentStatus },
        },
      });
      // Only real payments (COD cash is recorded by the shipment, and announced by the "delivered" email).
      if (input.status === "SUCCEEDED") {
        await queueOrderEmail(tx, {
          type: "PAYMENT_RECEIVED",
          orderId: order.id,
          keyParts: [payment.id],
          payload: { paymentId: payment.id },
        });
      }
      return { payment: toPaymentDto(payment), summary };
    }),
  );
}

/**
 * Records a refund against a SUCCEEDED payment (allowed for any order status, including cancelled
 * and returned orders). The amount may not exceed the payment's amount minus its earlier refunds.
 */
export async function recordRefund(
  paymentId: string,
  input: RecordRefund,
  ctx: ServiceContext,
  opts: MutationOptions = {},
): Promise<IdempotentResult<RefundMutationResult>> {
  assertPositivePaise(input.amount, "Refund amount");
  return withTransaction((tx) =>
    runIdempotent(tx, opts.idempotency, async () => {
      const { order, payment } = await loadPaymentForUpdate(tx, paymentId);
      if (payment.status === "VOIDED")
        throw new BusinessRuleError("This payment was voided, so it cannot be refunded.");
      if (payment.status !== "SUCCEEDED") throw new BusinessRuleError("A failed payment attempt cannot be refunded.");

      const alreadyRefunded = payment.refunds.reduce((sum, refund) => sum + refund.amount, 0);
      const onTheirWay = refundsOnTheirWay(payment);
      const refundable = refundableAmount(payment.amount, alreadyRefunded + onTheirWay, payment.status);
      if (refundable === 0) {
        throw new BusinessRuleError(
          onTheirWay > 0
            ? "The rest of this payment is already being refunded through Razorpay."
            : "This payment has already been fully refunded.",
        );
      }
      if (input.amount > refundable) {
        throw new BusinessRuleError(
          `The refund of ${formatINR(input.amount)} is more than the ${formatINR(refundable)} still refundable for this payment.`,
          { details: { refundableAmount: refundable } },
        );
      }

      const refund = await tx.refund.create({
        data: {
          paymentId: payment.id,
          orderId: payment.orderId,
          amount: input.amount,
          reason: input.reason,
          method: input.method ?? null,
          reference: input.reference ?? null,
          refundedAt: input.refundedAt ?? new Date(),
          notes: input.notes ?? null,
          adminId: ctx.adminId,
        },
        select: refundSelect,
      });

      const summary = await recomputeOrderPaymentsTx(tx, order.id);
      await recordAudit(tx, ctx, {
        action: "refund.recorded",
        entityType: "refund",
        entityId: refund.id,
        summary: `Recorded a refund of ${formatINR(input.amount)} against a ${formatINR(payment.amount)} payment (${methodLabel(payment.method)}) for order ${order.orderNumber}`,
        changes: {
          orderId: order.id,
          paymentId: payment.id,
          amount: input.amount,
          method: input.method ?? null,
          amountRefunded: { from: order.amountRefunded, to: summary.amountRefunded },
          paymentStatus: { from: order.paymentStatus, to: summary.paymentStatus },
        },
      });
      await queueOrderEmail(tx, {
        type: "REFUND_ISSUED",
        orderId: order.id,
        keyParts: [refund.id],
        payload: { refundId: refund.id },
      });

      const updated = await tx.payment.findUniqueOrThrow({ where: { id: payment.id }, select: paymentSelect });
      return { refund: toRefundDto(refund), payment: toPaymentDto(updated), summary };
    }),
  );
}

/**
 * Voids a mistaken SUCCEEDED payment (kept for history, no longer counted). Not allowed for
 * payments with refunds or for COD collections recorded from a delivered shipment.
 */
export async function voidPayment(
  paymentId: string,
  input: VoidPayment,
  ctx: ServiceContext,
): Promise<PaymentMutationResult> {
  return withTransaction(async (tx) => {
    const { order, payment } = await loadPaymentForUpdate(tx, paymentId);
    if (payment.status === "VOIDED") throw new InvalidStateTransitionError("This payment has already been voided.");
    if (payment.status !== "SUCCEEDED") {
      throw new InvalidStateTransitionError(
        "Only successful payments can be voided; failed attempts already do not count.",
      );
    }
    if (isCodCollection(payment)) {
      throw new BusinessRuleError("COD collections recorded from a delivered shipment cannot be voided.");
    }
    if (payment.method === "RAZORPAY") {
      throw new BusinessRuleError(
        "Payments confirmed by Razorpay cannot be voided. To give the money back, refund it through Razorpay.",
      );
    }
    if (payment.refunds.length > 0) {
      throw new BusinessRuleError("This payment has refunds recorded against it, so it cannot be voided.");
    }

    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: { status: "VOIDED", voidedAt: new Date(), voidReason: input.reason },
      select: paymentSelect,
    });
    const summary = await recomputeOrderPaymentsTx(tx, order.id);
    await recordAudit(tx, ctx, {
      action: "payment.voided",
      entityType: "payment",
      entityId: payment.id,
      summary: `Voided a payment of ${formatINR(payment.amount)} (${methodLabel(payment.method)}) for order ${order.orderNumber}`,
      changes: {
        orderId: order.id,
        method: payment.method,
        amount: payment.amount,
        status: { from: "SUCCEEDED", to: "VOIDED" },
        amountPaid: { from: order.amountPaid, to: summary.amountPaid },
        paymentStatus: { from: order.paymentStatus, to: summary.paymentStatus },
      },
    });
    return { payment: toPaymentDto(updated), summary };
  });
}

// ───────────── COD settlements ─────────────

interface RawSettlementRow {
  id: string;
  collected_amount: number;
  settled_amount: number;
  deduction_amount: number;
  status: CodSettlementStatus;
  settlement_reference: string | null;
  settled_at: Date | null;
  notes: string | null;
}

/**
 * Records the courier's COD remittance (cumulative settled amount and deductions). Status is derived:
 * PENDING → PARTIALLY_SETTLED → SETTLED; settled + deductions may never exceed the collected amount.
 * `settledAt` defaults to now when the amounts change (kept otherwise) and is cleared when nothing
 * has been settled.
 */
export async function updateCodSettlement(
  id: string,
  input: UpdateCodSettlement,
  ctx: ServiceContext,
): Promise<CodSettlementDto> {
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<RawSettlementRow[]>`
      SELECT id, collected_amount, settled_amount, deduction_amount, status::text AS status,
             settlement_reference, settled_at, notes
      FROM cod_settlements
      WHERE id = ${id}::uuid
      FOR UPDATE`;
    const current = rows[0];
    if (!current) throw new NotFoundError("COD settlement");

    const collected = Number(current.collected_amount);
    const settled = input.settledAmount;
    const deductions = input.deductionAmount ?? 0;
    if (!Number.isSafeInteger(settled) || settled < 0 || !Number.isSafeInteger(deductions) || deductions < 0) {
      throw new ValidationError("Settled and deduction amounts must be whole, non-negative numbers of paise.");
    }
    if (settled + deductions > collected) {
      throw new BusinessRuleError(
        `The settled amount plus deductions (${formatINR(settled + deductions)}) cannot be more than the ${formatINR(collected)} collected by the courier.`,
        { details: { collectedAmount: collected } },
      );
    }

    const status = deriveCodSettlementStatus(collected, settled, deductions);
    const before = {
      settledAmount: Number(current.settled_amount),
      deductionAmount: Number(current.deduction_amount),
      status: current.status,
      settlementReference: current.settlement_reference,
      settledAt: current.settled_at,
    };
    const amountsChanged = settled !== before.settledAmount || deductions !== before.deductionAmount;
    const settledAt =
      settled + deductions === 0
        ? null
        : (input.settledAt ?? (amountsChanged || !before.settledAt ? new Date() : before.settledAt));

    // Each change of the amount paid is a remittance of its own, dated as entered (a correction down is a
    // negative one): payments received then count each instalment on its own day.
    const remitted = settled - before.settledAmount;
    if (remitted !== 0) {
      await tx.codRemittance.create({
        data: { settlementId: current.id, amount: remitted, remittedAt: input.settledAt ?? new Date() },
      });
    }

    const updated = await tx.codSettlement.update({
      where: { id: current.id },
      data: {
        settledAmount: settled,
        deductionAmount: deductions,
        status,
        settledAt,
        ...(input.settlementReference !== undefined && { settlementReference: input.settlementReference }),
        ...(input.notes !== undefined && { notes: input.notes }),
      },
      select: codSettlementSelect,
    });

    const changes = diffFields(
      before,
      {
        settledAmount: settled,
        deductionAmount: deductions,
        status,
        settledAt,
        ...(input.settlementReference !== undefined && { settlementReference: input.settlementReference }),
      },
      ["settledAmount", "deductionAmount", "status", "settledAt", "settlementReference"],
    );
    // Notes are free text: record that they changed, not their content.
    const notesChanged = input.notes !== undefined && input.notes !== current.notes;
    if (Object.keys(changes).length > 0 || notesChanged) {
      await recordAudit(tx, ctx, {
        action: "cod.settlement_updated",
        entityType: "cod_settlement",
        entityId: current.id,
        summary:
          `Updated the COD settlement for order ${updated.order.orderNumber}: ${formatINR(settled)} settled, ` +
          `${formatINR(deductions)} deducted, ${formatINR(pendingCodAmount(collected, settled, deductions))} pending`,
        changes: { ...changes, ...(notesChanged && { notesUpdated: true }) },
      });
    }
    return toCodSettlementDto(updated);
  });
}
