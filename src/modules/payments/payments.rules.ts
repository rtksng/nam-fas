/**
 * Payment status derivation and limits (pure, client-safe). See docs/lifecycles.md §3.
 */

export type PaymentStatusValue = "UNPAID" | "PARTIALLY_PAID" | "PAID" | "FAILED" | "PARTIALLY_REFUNDED" | "REFUNDED";

export interface PaymentTotalsInput {
  grandTotal: number;
  /** Σ SUCCEEDED payments */
  paid: number;
  /** Σ refunds */
  refunded: number;
  /** At least one FAILED payment record exists */
  hasFailedAttempt: boolean;
}

export function derivePaymentStatus({
  grandTotal,
  paid,
  refunded,
  hasFailedAttempt,
}: PaymentTotalsInput): PaymentStatusValue {
  if (refunded > 0) return paid - refunded <= 0 ? "REFUNDED" : "PARTIALLY_REFUNDED";
  if (paid > 0 && paid >= grandTotal) return "PAID";
  if (paid > 0) return "PARTIALLY_PAID";
  return hasFailedAttempt ? "FAILED" : "UNPAID";
}

export interface PaymentSummary {
  grandTotal: number;
  amountPaid: number;
  amountRefunded: number;
  netPaid: number;
  balanceDue: number;
  paymentStatus: PaymentStatusValue;
}

/** Balance still owed by the customer. Cancelled/returned orders owe nothing. */
export function balanceDue(grandTotal: number, paid: number, orderStatus: string): number {
  if (orderStatus === "CANCELLED" || orderStatus === "RETURNED") return 0;
  return Math.max(0, grandTotal - paid);
}

export function summarizePayments(input: PaymentTotalsInput & { orderStatus: string }): PaymentSummary {
  return {
    grandTotal: input.grandTotal,
    amountPaid: input.paid,
    amountRefunded: input.refunded,
    netPaid: input.paid - input.refunded,
    balanceDue: balanceDue(input.grandTotal, input.paid, input.orderStatus),
    paymentStatus: derivePaymentStatus(input),
  };
}

/** Maximum refundable for one payment. */
export function refundableAmount(paymentAmount: number, alreadyRefunded: number, paymentStatus: string): number {
  if (paymentStatus !== "SUCCEEDED") return 0;
  return Math.max(0, paymentAmount - alreadyRefunded);
}

export type CodSettlementStatusValue = "PENDING" | "PARTIALLY_SETTLED" | "SETTLED";

export function deriveCodSettlementStatus(
  collected: number,
  settled: number,
  deductions: number,
): CodSettlementStatusValue {
  const accounted = settled + deductions;
  if (accounted <= 0) return "PENDING";
  if (accounted >= collected) return "SETTLED";
  return "PARTIALLY_SETTLED";
}

export function pendingCodAmount(collected: number, settled: number, deductions: number): number {
  return Math.max(0, collected - settled - deductions);
}
