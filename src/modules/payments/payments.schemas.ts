/**
 * Payment, refund and COD settlement validation (client-safe: used by forms and route handlers).
 * Money is integer paise; dates are ISO-8601 strings converted to Date.
 */
import { z } from "zod";

import { MONEY_LIMITS } from "@/config/constants";
import { CodSettlementStatus, PaymentMethod } from "@/generated/prisma/enums";
import { nullableText, optionalText, paginationQuerySchema, paiseSchema } from "@/lib/validation/common";

/** Methods an admin can record by hand. COD collections are created from delivered COD shipments. */
export const MANUAL_PAYMENT_METHODS = [
  PaymentMethod.UPI,
  PaymentMethod.BANK_TRANSFER,
  PaymentMethod.CASH,
  PaymentMethod.OTHER,
] as const;
export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];

/** How refunded money can be returned to the customer. */
export const REFUND_METHODS = MANUAL_PAYMENT_METHODS;

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  COD: "Cash on delivery",
  UPI: "UPI",
  BANK_TRANSFER: "Bank transfer",
  CASH: "Cash",
  OTHER: "Other",
  RAZORPAY: "Razorpay (online)",
};

/** Statuses an admin can record: a successful payment or a failed attempt (kept for history). */
export const RECORDABLE_PAYMENT_STATUSES = ["SUCCEEDED", "FAILED"] as const;

/** COD settlement list filter: a settlement status, or UNSETTLED (= PENDING + PARTIALLY_SETTLED). */
export const COD_SETTLEMENT_STATUS_FILTERS = [
  CodSettlementStatus.PENDING,
  CodSettlementStatus.PARTIALLY_SETTLED,
  CodSettlementStatus.SETTLED,
  "UNSETTLED",
] as const;
export type CodSettlementStatusFilter = (typeof COD_SETTLEMENT_STATUS_FILTERS)[number];

/** Allowance for clock differences between the admin's device and the server. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** ISO date-time (with Z or an offset) that is not in the future. */
function pastDateTime(label: string) {
  return z.iso
    .datetime({ offset: true, error: `${label} must be a valid date and time.` })
    .transform((value) => new Date(value))
    .refine((date) => date.getTime() <= Date.now() + FUTURE_TOLERANCE_MS, {
      error: `${label} cannot be in the future.`,
    });
}

function reasonSchema(label: string) {
  return z
    .string({ error: `${label} is required.` })
    .trim()
    .min(3, { error: `${label} must be at least 3 characters.` })
    .max(500, { error: `${label} must be at most 500 characters.` });
}

function amountSchema(label: string) {
  return paiseSchema({ min: 1, max: MONEY_LIMITS.maxOrderTotal, label });
}

const manualMethodSchema = z.enum(MANUAL_PAYMENT_METHODS, {
  error: (issue) =>
    issue.input === PaymentMethod.COD
      ? "COD collections are recorded automatically when a COD shipment is delivered."
      : "Choose a payment method: UPI, bank transfer, cash or other.",
});

const refundMethodSchema = z.enum(REFUND_METHODS, {
  error: "Choose how the money was returned: UPI, bank transfer, cash or other.",
});

// ───────────── Payments ─────────────

export const recordPaymentSchema = z.object({
  orderId: z.uuid({ error: "Choose a valid order." }),
  method: manualMethodSchema,
  amount: amountSchema("Payment amount"),
  status: z.enum(RECORDABLE_PAYMENT_STATUSES, { error: "Status must be SUCCEEDED or FAILED." }).default("SUCCEEDED"),
  /** UPI UTR, bank reference, receipt number… (unique per method). */
  transactionReference: optionalText(120),
  paidAt: pastDateTime("Payment date").optional(),
  notes: optionalText(500),
});
export type RecordPaymentInput = z.input<typeof recordPaymentSchema>;
export type RecordPayment = z.output<typeof recordPaymentSchema>;

export const recordRefundSchema = z.object({
  amount: amountSchema("Refund amount"),
  reason: reasonSchema("Refund reason"),
  method: refundMethodSchema.optional(),
  reference: optionalText(120),
  refundedAt: pastDateTime("Refund date").optional(),
  notes: optionalText(500),
});
export type RecordRefundInput = z.input<typeof recordRefundSchema>;
export type RecordRefund = z.output<typeof recordRefundSchema>;

export const voidPaymentSchema = z.object({
  reason: reasonSchema("Void reason"),
});
export type VoidPaymentInput = z.input<typeof voidPaymentSchema>;
export type VoidPayment = z.output<typeof voidPaymentSchema>;

/** GET /payments?orderId=… */
export const orderPaymentsQuerySchema = z.object({
  orderId: z.uuid({ error: (issue) => (issue.input === undefined ? "orderId is required." : "Invalid order id.") }),
});
export type OrderPaymentsQuery = z.output<typeof orderPaymentsQuerySchema>;

// ───────────── COD settlements ─────────────

/**
 * Courier remittance for one COD shipment. Amounts are cumulative totals (not increments);
 * `deductionAmount` defaults to 0. Text fields: omitted = unchanged, null or "" = cleared.
 */
export const updateCodSettlementSchema = z.object({
  settledAmount: paiseSchema({ min: 0, max: MONEY_LIMITS.maxOrderTotal, label: "Settled amount" }),
  deductionAmount: paiseSchema({ min: 0, max: MONEY_LIMITS.maxOrderTotal, label: "Deduction amount" }).default(0),
  settlementReference: nullableText(120),
  settledAt: pastDateTime("Settlement date").optional(),
  notes: nullableText(500),
});
export type UpdateCodSettlementInput = z.input<typeof updateCodSettlementSchema>;
export type UpdateCodSettlement = z.output<typeof updateCodSettlementSchema>;

export const listCodSettlementsQuerySchema = paginationQuerySchema.extend({
  status: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .enum(COD_SETTLEMENT_STATUS_FILTERS, {
        error: "status must be PENDING, PARTIALLY_SETTLED, SETTLED or UNSETTLED.",
      })
      .optional(),
  ),
});
export type ListCodSettlementsQueryInput = z.input<typeof listCodSettlementsQuerySchema>;
export type ListCodSettlementsQuery = z.output<typeof listCodSettlementsQuerySchema>;
