import "server-only";

import type { OrderStatus } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import type { Tx } from "@/lib/db";
import { BusinessRuleError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { formatINR } from "@/lib/money";
import { recordAudit } from "@/modules/audit/audit.service";

import {
  balanceDue,
  derivePaymentStatus,
  summarizePayments,
  type PaymentStatusValue,
  type PaymentSummary,
} from "./payments.rules";
import type { CodCollectionResult } from "./payments.types";

/**
 * Payments core: `(tx)` primitives that other modules compose inside their own transactions.
 * Every payment, refund, void and COD collection runs under a row lock on its order, and the order's
 * payment totals are recomputed from the records in the same transaction (a deferred trigger
 * re-verifies them at COMMIT). See docs/lifecycles.md §3.
 */

/** Payment-relevant fields of an order row locked with SELECT … FOR UPDATE. */
export interface LockedOrderPaymentState {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  grandTotal: number;
  amountPaid: number;
  amountRefunded: number;
  paymentStatus: PaymentStatusValue;
}

interface RawLockedOrderRow {
  id: string;
  order_number: string;
  status: OrderStatus;
  grand_total: number;
  amount_paid: number;
  amount_refunded: number;
  payment_status: PaymentStatusValue;
}

interface RawPaymentTotalsRow {
  paid: bigint | number | null;
  refunded: bigint | number | null;
  has_failed: boolean | null;
}

/**
 * Locks the order row (FOR UPDATE) and returns its payment state. Locking the order serializes all
 * payment operations of that order; re-locking within the same transaction is a no-op.
 */
export async function lockOrderForPaymentsTx(tx: Tx, orderId: string): Promise<LockedOrderPaymentState> {
  const rows = await tx.$queryRaw<RawLockedOrderRow[]>`
    SELECT id, order_number, status::text AS status, grand_total, amount_paid, amount_refunded,
           payment_status::text AS payment_status
    FROM orders
    WHERE id = ${orderId}::uuid
    FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError("Order");
  return {
    id: row.id,
    orderNumber: row.order_number,
    status: row.status,
    grandTotal: Number(row.grand_total),
    amountPaid: Number(row.amount_paid),
    amountRefunded: Number(row.amount_refunded),
    paymentStatus: row.payment_status,
  };
}

/**
 * Recomputes `orders.amount_paid`, `amount_refunded` and `payment_status` from the payment and
 * refund records (Σ SUCCEEDED payments, Σ refunds, any FAILED attempt) and returns the summary.
 * Call it in the same transaction after every payment / refund / void write (and after changing an
 * order's grand total). Locks the order row if the caller has not already done so.
 */
export async function recomputeOrderPaymentsTx(tx: Tx, orderId: string): Promise<PaymentSummary> {
  const order = await lockOrderForPaymentsTx(tx, orderId);
  // Separate statement after the lock so the sums see every committed record.
  const rows = await tx.$queryRaw<RawPaymentTotalsRow[]>`
    SELECT
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.order_id = ${orderId}::uuid AND p.status = 'SUCCEEDED'), 0)::bigint AS paid,
      COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.order_id = ${orderId}::uuid), 0)::bigint AS refunded,
      EXISTS (SELECT 1 FROM payments p WHERE p.order_id = ${orderId}::uuid AND p.status = 'FAILED') AS has_failed`;
  const totals = rows[0];
  const paid = Number(totals?.paid ?? 0);
  const refunded = Number(totals?.refunded ?? 0);
  const hasFailedAttempt = totals?.has_failed === true;

  if (paid > order.grandTotal) {
    throw new BusinessRuleError(
      `Payments recorded for order ${order.orderNumber} (${formatINR(paid)}) would exceed its total of ${formatINR(order.grandTotal)}.`,
    );
  }

  const paymentStatus = derivePaymentStatus({ grandTotal: order.grandTotal, paid, refunded, hasFailedAttempt });
  if (paid !== order.amountPaid || refunded !== order.amountRefunded || paymentStatus !== order.paymentStatus) {
    await tx.order.update({
      where: { id: order.id },
      data: { amountPaid: paid, amountRefunded: refunded, paymentStatus },
      select: { id: true },
    });
  }
  return summarizePayments({
    grandTotal: order.grandTotal,
    paid,
    refunded,
    hasFailedAttempt,
    orderStatus: order.status,
  });
}

export interface CodCollectionInput {
  orderId: string;
  shipmentId: string;
  awbNumber: string | null;
  /** COD amount the courier collected (normally the shipment's codAmount), in paise. */
  amount: number;
  collectedAt: Date;
  /** NULL for system actors (webhooks, tracking sync). */
  adminId: string | null;
}

/** COD payment reference: the AWB, or `COD-<shipmentId>` when there is none or it is already taken. */
async function codReferenceFor(tx: Tx, shipmentId: string, awbNumber: string | null): Promise<string> {
  const fallback = `COD-${shipmentId}`;
  const awb = awbNumber?.trim();
  if (!awb || awb.length > 120) return fallback;
  const clash = await tx.payment.findUnique({
    where: { method_transactionReference: { method: "COD", transactionReference: awb } },
    select: { id: true },
  });
  return clash ? fallback : awb;
}

/**
 * Records the cash a courier collected for a delivered COD shipment: a SUCCEEDED `COD` payment
 * (reference = AWB) plus a PENDING `cod_settlements` row for the courier's remittance.
 * - Idempotent per shipment: when the shipment already has a settlement row it is returned with
 *   `created: false` (repeated webhooks/events never record a second collection).
 * - The amount is capped at the order's balance due; nothing is recorded when nothing is due
 *   (or the shipment is not a COD shipment).
 * Runs inside the caller's transaction and locks the order row.
 */
export async function recordCodCollectionTx(
  tx: Tx,
  input: {
    orderId: string;
    shipmentId: string;
    awbNumber: string | null;
    amount: number;
    collectedAt: Date;
    adminId: string | null;
  },
): Promise<{ created: boolean; paymentId: string | null; settlementId: string | null }> {
  const nothingRecorded: CodCollectionResult = { created: false, paymentId: null, settlementId: null };
  const order = await lockOrderForPaymentsTx(tx, input.orderId);

  const existing = await tx.codSettlement.findUnique({
    where: { shipmentId: input.shipmentId },
    select: { id: true, paymentId: true },
  });
  if (existing) return { created: false, paymentId: existing.paymentId, settlementId: existing.id };

  const shipment = await tx.shipment.findUnique({
    where: { id: input.shipmentId },
    select: { orderId: true, paymentMode: true },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  if (shipment.orderId !== order.id) throw new BusinessRuleError("The shipment does not belong to this order.");
  if (!Number.isSafeInteger(input.amount) || input.amount < 0) {
    throw new BusinessRuleError("The COD amount must be a whole, non-negative number of paise.");
  }
  if (!(input.collectedAt instanceof Date) || Number.isNaN(input.collectedAt.getTime())) {
    throw new BusinessRuleError("The COD collection time is invalid.");
  }
  if (shipment.paymentMode !== "COD") {
    logger.warn("COD collection skipped for a prepaid shipment", { shipmentId: input.shipmentId, orderId: order.id });
    return nothingRecorded;
  }

  const due = balanceDue(order.grandTotal, order.amountPaid, order.status);
  const amount = Math.min(input.amount, due);
  if (amount <= 0) return nothingRecorded;

  const transactionReference = await codReferenceFor(tx, input.shipmentId, input.awbNumber);
  const payment = await tx.payment.create({
    data: {
      orderId: order.id,
      method: "COD",
      status: "SUCCEEDED",
      amount,
      transactionReference,
      paidAt: input.collectedAt,
      shipmentId: input.shipmentId,
      adminId: input.adminId,
    },
    select: { id: true },
  });
  const settlement = await tx.codSettlement.create({
    data: {
      shipmentId: input.shipmentId,
      orderId: order.id,
      paymentId: payment.id,
      codAmount: amount,
      collectedAmount: amount,
      collectedAt: input.collectedAt,
      status: "PENDING",
    },
    select: { id: true },
  });

  const summary = await recomputeOrderPaymentsTx(tx, order.id);
  const capped = amount < input.amount;
  const ctx: ServiceContext = { adminId: input.adminId, requestId: "system" };
  await recordAudit(tx, ctx, {
    action: "cod.collected",
    entityType: "cod_settlement",
    entityId: settlement.id,
    summary:
      `COD of ${formatINR(amount)} collected by the courier for order ${order.orderNumber}` +
      (capped ? ` (capped at the balance due; shipment COD amount ${formatINR(input.amount)})` : ""),
    changes: {
      orderId: order.id,
      shipmentId: input.shipmentId,
      paymentId: payment.id,
      amount,
      shipmentCodAmount: input.amount,
      paymentStatus: { from: order.paymentStatus, to: summary.paymentStatus },
    },
  });
  return { created: true, paymentId: payment.id, settlementId: settlement.id };
}
