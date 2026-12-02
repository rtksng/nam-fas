import { randomUUID } from "node:crypto";

import type { ShipmentStatus } from "@/generated/prisma/enums";
import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction } from "@/lib/db";
import {
  type CreateOrder,
  type CreateOrderInput,
  createOrderSchema,
  type OrderStatusChange,
  type OrderStatusChangeInput,
  orderStatusChangeSchema,
} from "@/modules/orders/orders.schemas";
import { createOrder, transitionOrder } from "@/modules/orders/orders.service";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { makeCustomer } from "./factories";

/** Shipping address as the admin would type it (phone and state are normalized by the schema/service). */
export const shippingAddressInput = {
  name: "Priya Sharma",
  phone: "98765 43210",
  line1: "12 MG Road",
  line2: "Near City Mall",
  city: "Bengaluru",
  state: "karnataka",
  pincode: "560001",
};

/** Builds a validated create-order payload (parsed with the real schema, like the API route does). */
export function orderInput(overrides: Partial<CreateOrderInput> & Pick<CreateOrderInput, "items">): CreateOrder {
  return createOrderSchema.parse({
    source: "WHATSAPP",
    paymentMode: "PREPAID",
    shippingAddress: shippingAddressInput,
    ...overrides,
  });
}

export async function inventoryOf(variantId: string) {
  return db.inventory.findUniqueOrThrow({ where: { variantId } });
}

/** Inserts a shipment row directly (the shipping module is tested separately). */
export async function makeShipment(
  orderId: string,
  options: { status?: ShipmentStatus; awbNumber?: string | null; paymentMode?: "PREPAID" | "COD" } = {},
) {
  const status = options.status ?? "BOOKED";
  const cancelled = status === "CANCELLED";
  return db.shipment.create({
    data: {
      orderId,
      activeForOrderId: cancelled ? null : orderId,
      provider: "MANUAL",
      courierName: "DTDC",
      awbNumber: options.awbNumber === undefined ? `AWB${randomUUID().slice(0, 8).toUpperCase()}` : options.awbNumber,
      paymentMode: options.paymentMode ?? "PREPAID",
      codAmount: 0,
      packageWeightGrams: 500,
      packageLengthCm: 30,
      packageWidthCm: 20,
      packageHeightCm: 5,
      status,
      cancelledAt: cancelled ? new Date() : null,
    },
  });
}

/** Records a SUCCEEDED payment and keeps the order's payment fields consistent (DB-checked at commit). */
export async function recordTestPayment(orderId: string, amount: number) {
  await withTransaction(async (tx) => {
    await tx.payment.create({
      data: {
        orderId,
        method: "UPI",
        status: "SUCCEEDED",
        amount,
        transactionReference: `UTR${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        paidAt: new Date(),
      },
    });
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { amountPaid: true, grandTotal: true },
    });
    const paid = order.amountPaid + amount;
    await tx.order.update({
      where: { id: orderId },
      data: { amountPaid: paid, paymentStatus: paid >= order.grandTotal ? "PAID" : "PARTIALLY_PAID" },
    });
  });
}

export async function historyOf(orderId: string) {
  return db.orderStatusHistory.findMany({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

export async function movementsOf(orderId: string) {
  return db.inventoryMovement.findMany({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

/** A validated status-change payload (e.g. statusChange("CANCELLED", { reason: "Out of stock" })). */
export function statusChange(
  status: OrderStatusChangeInput["status"],
  extra: Omit<OrderStatusChangeInput, "status"> = {},
): OrderStatusChange {
  return orderStatusChangeSchema.parse({ status, ...extra });
}

/**
 * Creates an order through the real orders service. Without `customerId`/`newCustomer` a fresh
 * customer is created first. `placedAt` (a Date) bypasses the schema's date bounds so tests can use
 * fixed historical instants.
 */
export async function placeOrder(
  ctx: ServiceContext,
  items: { variantId: string; quantity: number }[],
  overrides: Partial<Omit<CreateOrderInput, "items" | "placedAt">> & { placedAt?: Date } = {},
): Promise<OrderDetailDto> {
  const { placedAt, ...rest } = overrides;
  const customerId = rest.customerId ?? (rest.newCustomer ? undefined : (await makeCustomer()).id);
  const input = orderInput({ ...rest, items, ...(customerId ? { customerId } : {}) });
  if (placedAt) input.placedAt = placedAt;
  return (await createOrder(input, ctx)).data;
}

/** Applies manual status changes in sequence and returns the final order detail. */
export async function advanceOrder(
  ctx: ServiceContext,
  orderId: string,
  ...targets: (OrderStatusChangeInput["status"] | OrderStatusChangeInput)[]
): Promise<OrderDetailDto> {
  let detail: OrderDetailDto | undefined;
  for (const target of targets) {
    const change = typeof target === "string" ? statusChange(target) : orderStatusChangeSchema.parse(target);
    detail = (await transitionOrder(orderId, change, ctx)).data;
  }
  if (!detail) throw new Error("advanceOrder needs at least one target status");
  return detail;
}
