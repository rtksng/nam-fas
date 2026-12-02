/**
 * DTOs of the Razorpay module (plain JSON-friendly objects; dates are ISO-8601 strings). Client-safe.
 */
import type { GatewayRefundStatusValue, PaymentLinkStatusValue } from "./razorpay.rules";
import type { ReconciliationDifference, ReconciliationFix, ReconciliationStatusValue } from "./reconciliation.rules";

export type RazorpayModeValue = "test" | "live";

export interface PaymentLinkDto {
  id: string;
  orderId: string;
  /** Sent to Razorpay as reference_id, e.g. ORD-2026-00012-L1. */
  referenceId: string;
  razorpayLinkId: string | null;
  /** The short address to send the customer (https only). */
  shortUrl: string | null;
  amount: number;
  status: PaymentLinkStatusValue;
  expiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  /** Why Razorpay did not create it (FAILED). */
  failureReason: string | null;
  /** When the shop last read it from Razorpay. */
  checkedAt: string | null;
  createdAt: string;
  /** The customer can still pay it. */
  isOpen: boolean;
}

export interface GatewayRefundDto {
  id: string;
  paymentId: string;
  orderId: string;
  amount: number;
  reason: string;
  status: GatewayRefundStatusValue;
  razorpayRefundId: string | null;
  /** Made in the Razorpay Dashboard rather than from the admin. */
  external: boolean;
  failureReason: string | null;
  createdAt: string;
  processedAt: string | null;
  checkedAt: string | null;
}

/** The order page's view of Razorpay. */
export interface OrderRazorpayDto {
  configured: boolean;
  mode: RazorpayModeValue | null;
}

/** GET /payments/razorpay: whether online payments are set up (Settings). */
export interface RazorpayStatusDto {
  configured: boolean;
  mode: RazorpayModeValue | null;
  /** The webhook secret is set, so payments are recorded within seconds. */
  webhookConfigured: boolean;
  /** The address to paste into the Razorpay Dashboard webhook. */
  webhookUrl: string | null;
  /** The events to tick there. */
  webhookEvents: string[];
}

/** Result of a refund through Razorpay. */
export interface GatewayRefundResult {
  gatewayRefund: GatewayRefundDto;
}

/** One day's comparison of Razorpay with the shop (GET/POST /payments/razorpay/reconciliations). */
export interface ReconciliationRunDto {
  id: string;
  /** The business-local day compared, "YYYY-MM-DD". */
  day: string;
  status: ReconciliationStatusValue;
  /** Razorpay payments captured and refunds made that day. */
  paymentsChecked: number;
  refundsChecked: number;
  /** What the run recorded itself (a webhook about it went missing). */
  fixed: ReconciliationFix[];
  /** What still differs. */
  differences: ReconciliationDifference[];
  attempts: number;
  lastError: string | null;
  finishedAt: string | null;
  updatedAt: string;
  /** The latest run was asked for by hand (not the daily schedule). */
  manual: boolean;
}
