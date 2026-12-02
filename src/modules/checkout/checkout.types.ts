/**
 * What the website's customer order endpoints answer (client-safe). Built field by field from the
 * customer's own order: no cost, SKU, tax detail, internal note, admin-only state or the owner's words.
 */
import type {
  OrderStatus,
  PaymentMode,
  PaymentStatus,
  ReturnRequestReason,
  ReturnRequestStatus,
  ReturnStatus,
  ShipmentStatus,
} from "@/generated/prisma/enums";
import type { AddressSnapshot } from "@/modules/orders/orders.types";

export interface CustomerOrderItemDto {
  /** The order line (what a return request names). */
  id: string;
  productName: string;
  /** Null for a product without choices. */
  variantName: string | null;
  quantity: number;
  unitMrp: number;
  /** What one costs, after the product discount. */
  unitPrice: number;
  lineTotal: number;
  /** Units that could still be asked to be returned (0 outside the return window too). */
  returnableQuantity: number;
}

/** A step the order went through, oldest first. */
export interface CustomerOrderStepDto {
  step: "PLACED" | "CONFIRMED" | "PACKED" | "SHIPPED" | "DELIVERED" | "CANCELLED" | "RETURNED";
  at: string;
}

export interface CustomerShipmentDto {
  courierName: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  status: ShipmentStatus;
}

export interface CustomerReturnDto {
  id: string;
  status: ReturnStatus;
  requestedAt: string;
  receivedAt: string | null;
  items: { orderItemId: string; quantity: number }[];
}

export interface CustomerReturnRequestDto {
  id: string;
  status: ReturnRequestStatus;
  reason: ReturnRequestReason;
  details: string | null;
  items: { orderItemId: string; quantity: number }[];
  /** DECLINED: the shop's reason. */
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  photoIds: string[];
}

export interface CustomerOrderDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentMode: PaymentMode;
  paymentStatus: PaymentStatus;
  /** Placed on the website (only these can be cancelled or returned here). */
  website: boolean;
  placedAt: string;
  /** AWAITING_PAYMENT: pay before this, or the order is cancelled and the stock released. */
  paymentDueAt: string | null;
  /** True when the order was cancelled because it was not paid in time. */
  paymentExpired: boolean;
  items: CustomerOrderItemDto[];
  totals: {
    items: number;
    discount: number;
    delivery: number;
    codFee: number;
    total: number;
    paid: number;
    refunded: number;
    /** Refunds sent through Razorpay that have not gone through yet. */
    refunding: number;
  };
  shippingAddress: AddressSnapshot | null;
  customerNotes: string | null;
  timeline: CustomerOrderStepDto[];
  /** The delivery: courier, tracking number and link (null before it is booked). */
  shipment: CustomerShipmentDto | null;
  /** The invoice to download (GET …/invoice), once issued. */
  invoice: { invoiceNumber: string; issuedAt: string } | null;
  /** Returns the shop recorded (from an accepted request, or by itself). */
  returns: CustomerReturnDto[];
  returnRequests: CustomerReturnRequestDto[];
  actions: {
    canPay: boolean;
    canCancel: boolean;
    canRequestReturn: boolean;
    /** The last moment to ask for a return (delivered website orders). */
    returnWindowEndsAt: string | null;
  };
}

/** One row of "My orders". */
export interface CustomerOrderSummaryDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentMode: PaymentMode;
  paymentStatus: PaymentStatus;
  website: boolean;
  placedAt: string;
  paymentDueAt: string | null;
  total: number;
  itemCount: number;
  /** "Kanjivaram Silk (Red)" and "+ 2 more", for the list. */
  firstItemName: string;
  moreItems: number;
}

/** What the browser hands Razorpay Checkout (the key id is public; never the key secret). */
export interface CheckoutPaymentDto {
  keyId: string;
  razorpayOrderId: string;
  /** Paise. */
  amount: number;
  currency: "INR";
  name: string;
  description: string;
  prefill: { name: string; email: string | null; contact: string };
  /** Pay before this. */
  dueAt: string;
}

/** POST /api/customer/orders: the order, and for an online payment what Checkout needs (null: ask /pay). */
export interface PlacedOrderDto {
  order: CustomerOrderDto;
  payment: CheckoutPaymentDto | null;
}
