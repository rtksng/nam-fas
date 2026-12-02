import { randomUUID } from "node:crypto";

import type { PaymentMethod, PaymentRecordStatus, ShipmentStatus, VariantStatus } from "@/generated/prisma/enums";
import { db, withTransaction } from "@/lib/db";
import { applyStockAdjustment, restockReturnItem } from "@/modules/inventory/inventory.core";
import { deriveCodSettlementStatus, derivePaymentStatus } from "@/modules/payments/payments.rules";

import { makeCustomer } from "./factories";

/**
 * Dashboard test fixtures: direct Prisma writes (bypassing the services) that put orders, stock,
 * payments, refunds and COD settlements into the states the dashboard aggregates. Every write keeps
 * the database invariants (CHECK constraints and the deferred payment/total triggers) satisfied.
 */

/** Updates the settings row created by `ensureSettings()` (time zone, default low-stock threshold). */
export async function setBusinessSettings(data: { timeZone?: string; defaultLowStockThreshold?: number }) {
  await db.businessSettings.update({ where: { id: 1 }, data });
}

/** A customer whose `createdAt` is fixed (for the "new customers in range" metric). */
export async function makeCustomerAt(createdAt: Date, name = "Priya Sharma") {
  const customer = await makeCustomer({ name });
  return db.customer.update({ where: { id: customer.id }, data: { createdAt } });
}

/** Archives a product the way the products service does (status + archivedAt). */
export async function archiveProductDirectly(productId: string) {
  await db.product.update({ where: { id: productId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
}

/** Turns a product's internal default variant into a named variant (what the first named variant does). */
export async function convertDefaultVariant(variantId: string, name: string) {
  return db.productVariant.update({
    where: { id: variantId },
    data: { isDefault: false, defaultForProductId: null, name },
  });
}

/** Activates or deactivates a variant (SKU). */
export async function setVariantStatus(variantId: string, status: Exclude<VariantStatus, "ARCHIVED">) {
  await db.productVariant.update({ where: { id: variantId }, data: { status } });
}

/** Sets a SKU's own low-stock threshold (NULL = use the business default). */
export async function setLowStockThreshold(variantId: string, lowStockThreshold: number | null) {
  await db.inventory.update({ where: { variantId }, data: { lowStockThreshold } });
}

/** Moves sellable units to damaged through the real stock ledger (DAMAGED movement). */
export async function damageStock(variantId: string, quantity: number) {
  await withTransaction((tx) =>
    applyStockAdjustment(tx, variantId, { kind: "damage", quantity, reason: "Water damage" }, null),
  );
}

/** PENDING → CANCELLED (no stock was reserved, so nothing to release). */
export async function cancelPendingOrder(orderId: string, cancelledAt: Date) {
  await withTransaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { status: "CANCELLED", cancelledAt, cancellationReason: "Customer changed their mind" },
    });
    await tx.orderStatusHistory.create({ data: { orderId, fromStatus: "PENDING", toStatus: "CANCELLED" } });
  });
}

/**
 * DELIVERED → RETURNED through a received customer return of every unit: `damagedPerLine` units of each
 * line go to damaged stock and the rest back to sellable stock (CUSTOMER_RETURN movements).
 */
export async function returnDeliveredOrder(
  orderId: string,
  options: { damagedPerLine?: number; receivedAt?: Date } = {},
) {
  const receivedAt = options.receivedAt ?? new Date();
  await withTransaction(async (tx) => {
    const items = await tx.orderItem.findMany({ where: { orderId } });
    const orderReturn = await tx.orderReturn.create({
      data: {
        orderId,
        type: "CUSTOMER_RETURN",
        status: "RECEIVED",
        reason: "Colour differs from the photo",
        receivedAt,
      },
    });
    for (const item of items) {
      const damaged = Math.min(options.damagedPerLine ?? 0, item.quantity);
      const returnItem = await tx.orderReturnItem.create({
        data: {
          returnId: orderReturn.id,
          orderItemId: item.id,
          quantity: item.quantity,
          restockedQuantity: item.quantity - damaged,
          damagedQuantity: damaged,
        },
      });
      await restockReturnItem(tx, {
        orderId,
        orderItemId: item.id,
        returnItemId: returnItem.id,
        variantId: item.variantId,
        type: "CUSTOMER_RETURN",
        restocked: item.quantity - damaged,
        damaged,
      });
    }
    await tx.order.update({ where: { id: orderId }, data: { status: "RETURNED", returnedAt: receivedAt } });
    await tx.orderStatusHistory.create({ data: { orderId, fromStatus: "DELIVERED", toStatus: "RETURNED" } });
  });
}

/** Courier shipment of a COD order (DELIVERED shipments get shipped/delivered timestamps). */
export async function makeCodShipment(
  orderId: string,
  options: { codAmount: number; status?: ShipmentStatus; deliveredAt?: Date },
) {
  const status = options.status ?? "DELIVERED";
  const deliveredAt = status === "DELIVERED" ? (options.deliveredAt ?? new Date()) : null;
  return db.shipment.create({
    data: {
      orderId,
      activeForOrderId: orderId,
      provider: "MANUAL",
      courierName: "DTDC",
      awbNumber: `D${randomUUID().replace(/-/g, "").slice(0, 11).toUpperCase()}`,
      paymentMode: "COD",
      codAmount: options.codAmount,
      packageWeightGrams: 700,
      packageLengthCm: 35,
      packageWidthCm: 25,
      packageHeightCm: 6,
      status,
      shippedAt: deliveredAt ?? new Date(),
      deliveredAt,
    },
  });
}

export interface TestPaymentSpec {
  method: PaymentMethod;
  amount: number;
  paidAt: Date;
  /** Default SUCCEEDED. VOIDED payments are inserted already voided (with a reason). */
  status?: PaymentRecordStatus;
  /** COD only: the delivered shipment whose courier collected the cash (its AWB becomes the reference). */
  shipment?: { id: string; awbNumber: string | null };
  refunds?: { amount: number; refundedAt: Date }[];
  /**
   * COD only: the courier's remittance so far (cumulative). A COD collection always gets its settlement
   * row, PENDING when this is omitted; the status is derived from the amounts like the payments module does.
   */
  settlement?: { settledAmount: number; deductionAmount?: number; settledAt: Date };
}

/**
 * Inserts payment, refund and COD settlement rows for one order in ONE transaction and sets
 * orders.amount_paid / amount_refunded / payment_status from the records (the deferred
 * orders_payment_consistency trigger re-checks them at COMMIT).
 */
export async function recordOrderMoney(orderId: string, payments: TestPaymentSpec[]) {
  await withTransaction(async (tx) => {
    for (const spec of payments) {
      const status = spec.status ?? "SUCCEEDED";
      if (spec.method === "COD" && !spec.shipment)
        throw new Error("COD payments need the shipment that collected them.");
      const payment = await tx.payment.create({
        data: {
          orderId,
          method: spec.method,
          status,
          amount: spec.amount,
          transactionReference: spec.shipment?.awbNumber ?? `${spec.method}-${randomUUID()}`,
          paidAt: spec.paidAt,
          shipmentId: spec.shipment?.id ?? null,
          ...(status === "VOIDED" && { voidedAt: spec.paidAt, voidReason: "Recorded twice by mistake" }),
        },
      });
      for (const refund of spec.refunds ?? []) {
        await tx.refund.create({
          data: {
            paymentId: payment.id,
            orderId,
            amount: refund.amount,
            reason: "Goodwill refund",
            refundedAt: refund.refundedAt,
          },
        });
      }
      if (spec.method === "COD" && spec.shipment && status === "SUCCEEDED") {
        const settled = spec.settlement?.settledAmount ?? 0;
        const deductions = spec.settlement?.deductionAmount ?? 0;
        const settlement = await tx.codSettlement.create({
          data: {
            shipmentId: spec.shipment.id,
            orderId,
            paymentId: payment.id,
            codAmount: spec.amount,
            collectedAmount: spec.amount,
            collectedAt: spec.paidAt,
            settledAmount: settled,
            deductionAmount: deductions,
            status: deriveCodSettlementStatus(spec.amount, settled, deductions),
            settledAt: settled + deductions > 0 ? (spec.settlement?.settledAt ?? null) : null,
          },
        });
        if (settled > 0) {
          await tx.codRemittance.create({
            data: {
              settlementId: settlement.id,
              amount: settled,
              remittedAt: spec.settlement?.settledAt ?? spec.paidAt,
            },
          });
        }
      }
    }

    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { grandTotal: true } });
    const succeeded = await tx.payment.aggregate({ where: { orderId, status: "SUCCEEDED" }, _sum: { amount: true } });
    const refunded = await tx.refund.aggregate({ where: { orderId }, _sum: { amount: true } });
    const failed = await tx.payment.count({ where: { orderId, status: "FAILED" } });
    const paid = succeeded._sum.amount ?? 0;
    const refundedTotal = refunded._sum.amount ?? 0;
    await tx.order.update({
      where: { id: orderId },
      data: {
        amountPaid: paid,
        amountRefunded: refundedTotal,
        paymentStatus: derivePaymentStatus({
          grandTotal: order.grandTotal,
          paid,
          refunded: refundedTotal,
          hasFailedAttempt: failed > 0,
        }),
      },
    });
  });
}
