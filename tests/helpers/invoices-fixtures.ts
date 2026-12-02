import { DEFAULT_TIME_ZONE } from "@/config/constants";
import { financialYear } from "@/lib/datetime";
import { db } from "@/lib/db";

import { ensureSettings, makeOrder, makeProduct, type MakeOrderOptions, sampleAddress } from "./factories";

/**
 * Invoices test fixtures: GST settings, orders with known lines (written directly with Prisma through
 * the shared factories) and order status changes the invoices module reacts to.
 */

/** Valid GSTIN of a Karnataka (state code 29) business. */
export const KARNATAKA_GSTIN = "29ABCDE1234F1Z5";

/** A shipping address in another state than the shop (Karnataka) → IGST. */
export const MAHARASHTRA_ADDRESS = {
  ...sampleAddress,
  name: "Meera Iyer",
  line1: "4 Marine Drive",
  city: "Mumbai",
  state: "Maharashtra",
  pincode: "400002",
};

/** Business settings of a GST-registered shop in Karnataka. */
export async function gstSettings(overrides: { shopName?: string; gstin?: string | null } = {}) {
  return ensureSettings({
    gstRegistered: overrides.gstin === null ? false : true,
    gstin: overrides.gstin === undefined ? KARNATAKA_GSTIN : overrides.gstin,
    shopName: overrides.shopName ?? "Lakshmi Silks",
  });
}

export interface InvoiceOrderLine {
  /** Unit selling price in paise (GST-inclusive). */
  unitPrice: number;
  quantity?: number;
  taxRateBps?: number;
  name?: string;
  hsnCode?: string | null;
}

export interface InvoiceOrderOptions {
  status?: MakeOrderOptions["status"];
  gstApplicable?: boolean;
  lines?: InvoiceOrderLine[];
  shippingCharge?: number;
  orderDiscount?: MakeOrderOptions["orderDiscount"];
  customerId?: string;
  /** Replaces the factory's Karnataka shipping address. */
  shippingAddress?: typeof sampleAddress;
  customerNotes?: string;
}

/** Creates one product per line and an order for them (CONFIRMED and GST-applicable by default). */
export async function makeInvoiceOrder(options: InvoiceOrderOptions = {}) {
  const lines = options.lines ?? [{ unitPrice: 105_000 }];
  const orderLines: { variantId: string; quantity: number }[] = [];
  for (const line of lines) {
    const quantity = line.quantity ?? 1;
    const { variant } = await makeProduct({
      name: line.name,
      sellingPrice: line.unitPrice,
      mrp: Math.max(line.unitPrice, 200_000),
      costPrice: Math.floor(line.unitPrice / 2),
      taxRateBps: line.taxRateBps ?? 500,
      hsnCode: line.hsnCode,
      stock: quantity + 5,
    });
    orderLines.push({ variantId: variant.id, quantity });
  }
  const order = await makeOrder({
    lines: orderLines,
    customerId: options.customerId,
    status: options.status ?? "CONFIRMED",
    gstApplicable: options.gstApplicable ?? true,
    shippingCharge: options.shippingCharge ?? 0,
    orderDiscount: options.orderDiscount,
  });
  if (options.shippingAddress || options.customerNotes) {
    return db.order.update({
      where: { id: order.id },
      data: {
        ...(options.shippingAddress && { shippingAddress: options.shippingAddress }),
        ...(options.customerNotes && { customerNotes: options.customerNotes }),
      },
      include: { items: true },
    });
  }
  return order;
}

/** PENDING → CANCELLED directly (the orders service is not under test here). */
export async function cancelPendingOrder(orderId: string) {
  return db.order.update({
    where: { id: orderId },
    data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "Customer changed their mind" },
  });
}

/** DELIVERED/SHIPPED → RETURNED directly. */
export async function markOrderReturned(orderId: string) {
  return db.order.update({ where: { id: orderId }, data: { status: "RETURNED", returnedAt: new Date() } });
}

/** Financial year used for invoice numbers issued now (default business time zone). */
export function currentFinancialYear() {
  return financialYear(new Date(), DEFAULT_TIME_ZONE);
}

/** Expected invoice number for the n-th invoice of the current financial year. */
export function expectedInvoiceNumber(sequence: number, prefix = "INV"): string {
  return `${prefix}/${currentFinancialYear().short}/${String(sequence).padStart(5, "0")}`;
}

/** Current value of the invoice counter of this financial year (null when no invoice was numbered). */
export async function invoiceSequenceValue(): Promise<number | null> {
  const row = await db.numberSequence.findUnique({ where: { key: `invoice:${currentFinancialYear().label}` } });
  return row?.currentValue ?? null;
}
