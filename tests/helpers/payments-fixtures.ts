import { db } from "@/lib/db";
import {
  recordPaymentSchema,
  recordRefundSchema,
  type RecordPaymentInput,
  type RecordRefundInput,
} from "@/modules/payments/payments.schemas";

import { makeOrder, makeProduct, type MakeOrderOptions } from "./factories";

/**
 * Payments test fixtures: orders with a known grand total, order state changes the payments
 * module reacts to, and shipments for COD collections (written directly with Prisma).
 */

export interface PayableOrderOptions {
  /** Unit selling price in paise (default ₹1,000). */
  unitPrice?: number;
  quantity?: number;
  shippingCharge?: number;
  status?: MakeOrderOptions["status"];
  paymentMode?: "PREPAID" | "COD";
}

/** Creates an order whose grand total is unitPrice × quantity + shippingCharge. */
export async function makePayableOrder(options: PayableOrderOptions = {}) {
  const unitPrice = options.unitPrice ?? 100_000;
  const quantity = options.quantity ?? 1;
  const { variant } = await makeProduct({
    stock: quantity + 5,
    sellingPrice: unitPrice,
    mrp: Math.max(unitPrice, 200_000),
    costPrice: Math.floor(unitPrice / 2),
  });
  return makeOrder({
    lines: [{ variantId: variant.id, quantity }],
    shippingCharge: options.shippingCharge ?? 0,
    status: options.status ?? "PENDING",
    paymentMode: options.paymentMode ?? "PREPAID",
  });
}

/** Cancels a PENDING order directly (the orders service is not under test here). */
export async function cancelOrderDirectly(orderId: string) {
  return db.order.update({
    where: { id: orderId },
    data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "Customer changed their mind" },
  });
}

/** Marks a SHIPPED/DELIVERED order as RETURNED directly. */
export async function markOrderReturnedDirectly(orderId: string) {
  return db.order.update({ where: { id: orderId }, data: { status: "RETURNED", returnedAt: new Date() } });
}

export interface TestShipmentOptions {
  paymentMode?: "PREPAID" | "COD";
  codAmount?: number;
  awbNumber?: string | null;
  provider?: "MANUAL" | "DELHIVERY";
  courierName?: string;
  /** Inactive shipments are inserted as CANCELLED (one active shipment per order). */
  active?: boolean;
}

/** Inserts a shipment row (PENDING + active marker, or CANCELLED when inactive). */
export async function makeTestShipment(orderId: string, options: TestShipmentOptions = {}) {
  const paymentMode = options.paymentMode ?? "COD";
  const active = options.active ?? true;
  return db.shipment.create({
    data: {
      orderId,
      activeForOrderId: active ? orderId : null,
      provider: options.provider ?? "MANUAL",
      courierName: options.courierName ?? "DTDC",
      awbNumber:
        options.awbNumber === undefined ? `AWB${Date.now()}${Math.floor(Math.random() * 1e6)}` : options.awbNumber,
      paymentMode,
      codAmount: paymentMode === "COD" ? (options.codAmount ?? 0) : 0,
      packageWeightGrams: 600,
      packageLengthCm: 35,
      packageWidthCm: 25,
      packageHeightCm: 5,
      status: active ? "PENDING" : "CANCELLED",
      cancelledAt: active ? null : new Date(),
    },
  });
}

/** Builds a validated service input exactly as the route handler would (schema defaults applied). */
export function paymentInput(orderId: string, overrides: Partial<RecordPaymentInput> = {}) {
  return recordPaymentSchema.parse({ orderId, method: "UPI", amount: 10_000, ...overrides });
}

export function refundInput(overrides: Partial<RecordRefundInput> = {}) {
  return recordRefundSchema.parse({ amount: 10_000, reason: "Customer returned the saree", ...overrides });
}

export async function orderPaymentFields(orderId: string) {
  return db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { grandTotal: true, amountPaid: true, amountRefunded: true, paymentStatus: true, status: true },
  });
}
