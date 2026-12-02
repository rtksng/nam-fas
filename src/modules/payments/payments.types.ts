/**
 * DTOs returned by the payments service (plain JSON-friendly objects; dates are ISO-8601 strings).
 */
import type {
  CodSettlementStatus,
  OrderStatus,
  PaymentMethod,
  PaymentMode,
  PaymentRecordStatus,
  ShippingProvider,
} from "@/generated/prisma/enums";
import type { PageMeta } from "@/lib/api/pagination";
import type { GatewayRefundDto, OrderRazorpayDto, PaymentLinkDto } from "@/modules/razorpay/razorpay.types";

import type { PaymentSummary } from "./payments.rules";

export interface RefundDto {
  id: string;
  paymentId: string;
  orderId: string;
  amount: number;
  reason: string;
  method: PaymentMethod | null;
  reference: string | null;
  refundedAt: string;
  notes: string | null;
  adminId: string | null;
  createdAt: string;
}

export interface PaymentDto {
  id: string;
  orderId: string;
  method: PaymentMethod;
  status: PaymentRecordStatus;
  amount: number;
  transactionReference: string | null;
  paidAt: string;
  notes: string | null;
  /** Set for COD collections recorded from a delivered shipment. */
  shipmentId: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  adminId: string | null;
  createdAt: string;
  updatedAt: string;
  /** COD collection created by the shipping module (never voidable). */
  isCodCollection: boolean;
  /** Refunds of this payment, newest first. */
  refunds: RefundDto[];
  refundedAmount: number;
  /** amount − refunded − refunds still on their way through Razorpay, for SUCCEEDED payments; else 0. */
  refundableAmount: number;
  canRefund: boolean;
  canVoid: boolean;
  /** RAZORPAY payments: the link it came through and Razorpay's order id. */
  paymentLinkId: string | null;
  gatewayOrderId: string | null;
  /** RAZORPAY payments: how the customer paid (upi, card, netbanking…). */
  gatewayMethod: string | null;
  /** RAZORPAY payments: Razorpay's fee including GST, and the GST part (paise). */
  gatewayFee: number | null;
  gatewayTax: number | null;
  /** Refunds through Razorpay not recorded yet: on their way, or failed. Newest first. */
  gatewayRefunds: GatewayRefundDto[];
  /** Σ refunds through Razorpay still on their way. */
  pendingRefundAmount: number;
  canRefundThroughRazorpay: boolean;
}

export interface CodSettlementDto {
  id: string;
  shipmentId: string;
  orderId: string;
  orderNumber: string;
  paymentId: string | null;
  provider: ShippingProvider;
  courierName: string;
  awbNumber: string | null;
  codAmount: number;
  collectedAmount: number;
  collectedAt: string;
  settledAmount: number;
  deductionAmount: number;
  /** collected − settled − deductions (still owed by the courier). */
  pendingAmount: number;
  status: CodSettlementStatus;
  settlementReference: string | null;
  settledAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /payments?orderId= */
export interface OrderPaymentsDto {
  orderId: string;
  orderNumber: string;
  orderStatus: OrderStatus;
  paymentMode: PaymentMode;
  summary: PaymentSummary;
  /** Every record (succeeded, failed and voided), newest first. */
  payments: PaymentDto[];
  /** Newest first. */
  codSettlements: CodSettlementDto[];
  /** Razorpay payment links, newest first. */
  paymentLinks: PaymentLinkDto[];
  razorpay: OrderRazorpayDto;
}

/** Result of recording or voiding a payment. */
export interface PaymentMutationResult {
  payment: PaymentDto;
  summary: PaymentSummary;
}

/** Result of recording a refund. */
export interface RefundMutationResult {
  refund: RefundDto;
  payment: PaymentDto;
  summary: PaymentSummary;
}

export interface CodSettlementTotals {
  count: number;
  collected: number;
  settled: number;
  deductions: number;
  /** collected − settled − deductions over the filtered settlements. */
  pending: number;
}

export type CodSettlementListMeta = PageMeta & { totals: CodSettlementTotals };

export interface CodSettlementList {
  data: CodSettlementDto[];
  meta: CodSettlementListMeta;
}

/** Result of `recordCodCollectionTx` (used by the shipping module). */
export interface CodCollectionResult {
  /** False when the shipment's collection was already recorded or nothing is due. */
  created: boolean;
  paymentId: string | null;
  settlementId: string | null;
}
