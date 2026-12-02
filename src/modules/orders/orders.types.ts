/**
 * DTOs returned by the orders services (plain JSON-friendly objects; timestamps are ISO strings).
 * Client-safe: types only.
 */
import type {
  DiscountType,
  OrderSource,
  OrderStatus,
  PaymentMode,
  PaymentStatus,
  ReturnStatus,
  ReturnType,
  ShipmentStatus,
  ShippingProvider,
} from "@/generated/prisma/enums";
import type { PaymentSummary } from "@/modules/payments/payments.rules";

import type { ManualStatusTarget, OrderEditability } from "./orders.rules";

/**
 * Address copied onto the order at creation/edit time (never updated from the customer record).
 * A type alias (not an interface) so it is assignable to Prisma's JSON input type.
 */
export type AddressSnapshot = {
  name: string;
  phone: string;
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
};

export interface OrderListRowDto {
  id: string;
  orderNumber: string;
  /** Order-time snapshot of the customer. */
  customer: { id: string; name: string; phone: string };
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  shipmentStatus: ShipmentStatus | null;
  paymentMode: PaymentMode;
  source: OrderSource;
  /** Total units ordered (Σ quantity). */
  itemCount: number;
  /** Number of order lines. */
  lineCount: number;
  grandTotal: number;
  amountPaid: number;
  balanceDue: number;
  placedAt: string;
  /** A website cash on delivery order the owner still has to call about before packing. */
  phoneCheckPending: boolean;
  /** A website customer asked for a return the owner has not answered yet. */
  returnRequestPending: boolean;
}

export interface OrderItemDto {
  id: string;
  productId: string;
  variantId: string;
  productName: string;
  /** null for the internal default variant. */
  variantName: string | null;
  sku: string;
  hsnCode: string | null;
  quantity: number;
  unitMrp: number;
  unitPrice: number;
  unitDiscount: number;
  unitFinalPrice: number;
  unitCost: number;
  lineSubtotal: number;
  orderDiscountShare: number;
  lineTotal: number;
  taxRateBps: number;
  taxableValue: number;
  taxAmount: number;
  /** Units in RECEIVED returns. */
  returnedQuantity: number;
  /** Units in REQUESTED (not yet received) returns. */
  pendingReturnQuantity: number;
  /** ordered − units in non-cancelled returns. */
  returnableQuantity: number;
}

export interface OrderStatusHistoryDto {
  id: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  note: string | null;
  /** null = system (e.g. courier tracking). */
  adminId: string | null;
  createdAt: string;
}

export interface OrderReturnItemDto {
  id: string;
  orderItemId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  quantity: number;
  restockedQuantity: number;
  damagedQuantity: number;
}

export interface OrderReturnDto {
  id: string;
  orderId: string;
  shipmentId: string | null;
  type: ReturnType;
  status: ReturnStatus;
  reason: string;
  notes: string | null;
  requestedAt: string;
  receivedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  items: OrderReturnItemDto[];
}

/** Result of a return operation: the return plus the order status afterwards. */
export interface OrderReturnResultDto extends OrderReturnDto {
  orderStatus: OrderStatus;
}

export interface ActiveShipmentSummaryDto {
  id: string;
  status: ShipmentStatus;
  provider: ShippingProvider;
  courierName: string;
  awbNumber: string | null;
  trackingUrl: string | null;
  /** What the courier collects on delivery, in paise (fixed when the shipment was booked; 0 if prepaid). */
  codAmount: number;
}

export interface OrderInvoiceSummaryDto {
  id: string;
  invoiceNumber: string;
  issuedAt: string;
}

export interface OrderPaymentSummaryDto extends PaymentSummary {
  /** At least one FAILED payment attempt is recorded. */
  hasFailedAttempt: boolean;
}

export interface OrderDetailDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode;
  shipmentStatus: ShipmentStatus | null;
  source: OrderSource;
  /** Order-time snapshot of the customer (`id` links to the customer record). */
  customer: { id: string; name: string; phone: string; email: string | null };
  shippingAddress: AddressSnapshot;
  /** null = same as the shipping address. */
  billingAddress: AddressSnapshot | null;
  itemsSubtotal: number;
  orderDiscountType: DiscountType;
  orderDiscountValue: number;
  orderDiscountAmount: number;
  shippingCharge: number;
  /** Cash on delivery fee: its own line, part of the grand total (0 unless COD). */
  codFee: number;
  taxTotal: number;
  grandTotal: number;
  totalCost: number;
  amountPaid: number;
  amountRefunded: number;
  gstApplicable: boolean;
  customerNotes: string | null;
  internalNotes: string | null;
  cancellationReason: string | null;
  /** Website orders paid online: the stock is held until then while the order awaits its payment. */
  paymentDueAt: string | null;
  /** When an unpaid website order was cancelled for not being paid in time. */
  paymentExpiredAt: string | null;
  /** Website cash on delivery: the owner calls the customer before packing (null when not needed). */
  phoneCheck: { checkedAt: string | null } | null;
  /** Website return requests: how many, and how many wait for an answer (GET /orders/{id}/return-requests). */
  returnRequests: { total: number; pending: number };
  placedAt: string;
  confirmedAt: string | null;
  packedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  returnedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDto[];
  /** Newest first. */
  statusHistory: OrderStatusHistoryDto[];
  /** Newest first. */
  returns: OrderReturnDto[];
  paymentSummary: OrderPaymentSummaryDto;
  /** The non-cancelled shipment, if any. */
  activeShipment: ActiveShipmentSummaryDto | null;
  /** The ISSUED invoice, if any. */
  invoice: OrderInvoiceSummaryDto | null;
  /** Targets accepted by POST /orders/{id}/status right now. */
  allowedTransitions: ManualStatusTarget[];
  /** Field groups PATCH /orders/{id} accepts in the current status. */
  editability: OrderEditability;
  /** Return types that can be recorded now. */
  returnOptions: { customerReturn: boolean; rto: boolean };
}

export type OrderQuoteWarningCode = "INSUFFICIENT_STOCK" | "NOT_SELLABLE";

export interface OrderQuoteWarningDto {
  code: OrderQuoteWarningCode;
  variantId: string;
  sku: string;
  message: string;
  requested: number;
  available: number;
}

export interface OrderQuoteLineDto {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  quantity: number;
  unitMrp: number;
  unitPrice: number;
  unitDiscount: number;
  unitFinalPrice: number;
  unitCost: number;
  lineSubtotal: number;
  orderDiscountShare: number;
  lineTotal: number;
  taxRateBps: number;
  taxableValue: number;
  taxAmount: number;
  /** Current available stock (physical − reserved). */
  availableStock: number;
  /** False when the product/variant can no longer be sold (draft, archived). */
  sellable: boolean;
}

/** What the shop rules say for the quoted order (the order form uses these as its defaults). */
export interface OrderQuoteRulesDto {
  /** The shipping charge the rules give this order: 0 when its goods reach the free-shipping amount. */
  shippingCharge: number;
  /** The usual shipping charge (when the order does not ship free). */
  usualShippingCharge: number;
  /** Goods value from which shipping is free; null = never free. */
  freeShippingFrom: number | null;
  /** Cash on delivery can be chosen for new orders. */
  codEnabled: boolean;
  /** The COD fee for COD orders. */
  codFee: number;
}

export interface OrderQuoteDto {
  lines: OrderQuoteLineDto[];
  itemsSubtotal: number;
  orderDiscountType: DiscountType;
  orderDiscountValue: number;
  orderDiscountAmount: number;
  shippingCharge: number;
  codFee: number;
  taxTotal: number;
  grandTotal: number;
  totalCost: number;
  gstApplicable: boolean;
  rules: OrderQuoteRulesDto;
  warnings: OrderQuoteWarningDto[];
}
