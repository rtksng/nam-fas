import { describe, expect, it } from "vitest";

import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError, NotFoundError } from "@/lib/errors";
import { updateCodSettlementSchema, type UpdateCodSettlementInput } from "@/modules/payments/payments.schemas";
import {
  getOrderPayments,
  listCodSettlements,
  recordCodCollectionTx,
  recordPayment,
  recordRefund,
  updateCodSettlement,
  voidPayment,
} from "@/modules/payments/payments.service";

import { adminContext } from "../helpers/context";
import {
  makePayableOrder,
  makeTestShipment,
  orderPaymentFields,
  paymentInput,
  refundInput,
} from "../helpers/payments-fixtures";

const collectedAt = new Date("2026-11-20T10:30:00.000Z");

/** A delivered COD order with an active COD shipment for its full balance. */
async function deliveredCodOrder(
  options: { unitPrice?: number; awbNumber?: string | null; provider?: "MANUAL" | "DELHIVERY" } = {},
) {
  const order = await makePayableOrder({
    unitPrice: options.unitPrice ?? 100_000,
    status: "DELIVERED",
    paymentMode: "COD",
  });
  const shipment = await makeTestShipment(order.id, {
    codAmount: order.grandTotal,
    awbNumber: options.awbNumber === undefined ? `DTDC${order.id.slice(-10)}` : options.awbNumber,
    provider: options.provider,
  });
  return { order, shipment };
}

function collect(input: {
  orderId: string;
  shipmentId: string;
  awbNumber: string | null;
  amount: number;
  adminId?: string | null;
}) {
  return withTransaction((tx) => recordCodCollectionTx(tx, { collectedAt, adminId: null, ...input }));
}

function settlementUpdate(input: UpdateCodSettlementInput) {
  return updateCodSettlementSchema.parse(input);
}

describe("recordCodCollectionTx", () => {
  it("records a COD payment and a pending settlement for a delivered COD shipment", async () => {
    const { order, shipment } = await deliveredCodOrder({ unitPrice: 120_000 });
    const result = await collect({
      orderId: order.id,
      shipmentId: shipment.id,
      awbNumber: shipment.awbNumber,
      amount: 120_000,
    });

    expect(result.created).toBe(true);
    const payment = await db.payment.findUniqueOrThrow({ where: { id: result.paymentId! } });
    expect(payment).toMatchObject({
      orderId: order.id,
      method: "COD",
      status: "SUCCEEDED",
      amount: 120_000,
      transactionReference: shipment.awbNumber,
      shipmentId: shipment.id,
      paidAt: collectedAt,
      adminId: null,
    });
    const settlement = await db.codSettlement.findUniqueOrThrow({ where: { id: result.settlementId! } });
    expect(settlement).toMatchObject({
      shipmentId: shipment.id,
      orderId: order.id,
      paymentId: payment.id,
      codAmount: 120_000,
      collectedAmount: 120_000,
      collectedAt,
      settledAmount: 0,
      deductionAmount: 0,
      status: "PENDING",
    });
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 120_000, paymentStatus: "PAID" });

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "cod.collected", entityId: settlement.id } });
    expect(audit).toMatchObject({ adminId: null, entityType: "cod_settlement" });
    expect(audit.changes).toMatchObject({ amount: 120_000, paymentStatus: { from: "UNPAID", to: "PAID" } });
    expect(JSON.stringify(audit)).not.toContain(order.customerPhone);
  });

  it("is idempotent per shipment, including concurrent deliveries", async () => {
    const { order, shipment } = await deliveredCodOrder();
    const input = {
      orderId: order.id,
      shipmentId: shipment.id,
      awbNumber: shipment.awbNumber,
      amount: order.grandTotal,
    };
    const results = await Promise.all([collect(input), collect(input)]);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    const again = await collect(input);
    expect(again.created).toBe(false);
    expect(again.paymentId).toBe(results.find((result) => result.created)!.paymentId);
    expect(again.settlementId).toBe(results.find((result) => result.created)!.settlementId);
    expect(new Set(results.map((result) => result.settlementId)).size).toBe(1);
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
    expect(await db.codSettlement.count({ where: { orderId: order.id } })).toBe(1);
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: order.grandTotal, paymentStatus: "PAID" });
  });

  it("caps the collection at the balance due", async () => {
    const ctx = await adminContext();
    const { order, shipment } = await deliveredCodOrder({ unitPrice: 100_000 });
    // The customer paid part of the order by UPI after the shipment was booked for the full amount.
    await recordPayment(paymentInput(order.id, { amount: 30_000 }), ctx);

    const result = await collect({
      orderId: order.id,
      shipmentId: shipment.id,
      awbNumber: shipment.awbNumber,
      amount: 100_000,
      adminId: ctx.adminId,
    });
    expect(result.created).toBe(true);
    expect(await db.payment.findUniqueOrThrow({ where: { id: result.paymentId! } })).toMatchObject({
      amount: 70_000,
      adminId: ctx.adminId,
    });
    expect(await db.codSettlement.findUniqueOrThrow({ where: { id: result.settlementId! } })).toMatchObject({
      codAmount: 70_000,
      collectedAmount: 70_000,
    });
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 100_000, paymentStatus: "PAID" });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "cod.collected" } });
    expect(audit.summary).toMatch(/capped at the balance due/);
  });

  it("records nothing when nothing is due or the shipment is prepaid", async () => {
    const ctx = await adminContext();
    const { order, shipment } = await deliveredCodOrder({ unitPrice: 100_000 });
    await recordPayment(paymentInput(order.id, { amount: 100_000 }), ctx);
    const paidUp = await collect({
      orderId: order.id,
      shipmentId: shipment.id,
      awbNumber: shipment.awbNumber,
      amount: 100_000,
    });
    expect(paidUp).toEqual({ created: false, paymentId: null, settlementId: null });

    const prepaidOrder = await makePayableOrder({ status: "DELIVERED" });
    const prepaidShipment = await makeTestShipment(prepaidOrder.id, { paymentMode: "PREPAID" });
    const prepaid = await collect({
      orderId: prepaidOrder.id,
      shipmentId: prepaidShipment.id,
      awbNumber: prepaidShipment.awbNumber,
      amount: 5_000,
    });
    expect(prepaid).toEqual({ created: false, paymentId: null, settlementId: null });

    const zero = await deliveredCodOrder();
    expect(
      await collect({ orderId: zero.order.id, shipmentId: zero.shipment.id, awbNumber: null, amount: 0 }),
    ).toMatchObject({
      created: false,
    });
    expect(await db.codSettlement.count()).toBe(0);
    expect(await db.payment.count({ where: { method: "COD" } })).toBe(0);
  });

  it("uses COD-<shipment id> as the reference without an AWB or when the AWB is already taken", async () => {
    const withoutAwb = await deliveredCodOrder({ awbNumber: null });
    const first = await collect({
      orderId: withoutAwb.order.id,
      shipmentId: withoutAwb.shipment.id,
      awbNumber: null,
      amount: withoutAwb.order.grandTotal,
    });
    expect((await db.payment.findUniqueOrThrow({ where: { id: first.paymentId! } })).transactionReference).toBe(
      `COD-${withoutAwb.shipment.id}`,
    );

    const manual = await deliveredCodOrder({ awbNumber: "SAME-AWB-1", provider: "MANUAL" });
    await collect({
      orderId: manual.order.id,
      shipmentId: manual.shipment.id,
      awbNumber: "SAME-AWB-1",
      amount: manual.order.grandTotal,
    });
    const api = await deliveredCodOrder({ awbNumber: "SAME-AWB-1", provider: "DELHIVERY" });
    const clash = await collect({
      orderId: api.order.id,
      shipmentId: api.shipment.id,
      awbNumber: "SAME-AWB-1",
      amount: api.order.grandTotal,
    });
    expect(clash.created).toBe(true);
    expect((await db.payment.findUniqueOrThrow({ where: { id: clash.paymentId! } })).transactionReference).toBe(
      `COD-${api.shipment.id}`,
    );
  });

  it("rejects shipments of other orders and unknown shipments or orders", async () => {
    const a = await deliveredCodOrder();
    const b = await deliveredCodOrder();
    await expect(
      collect({ orderId: a.order.id, shipmentId: b.shipment.id, awbNumber: null, amount: 1_000 }),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(
      collect({
        orderId: a.order.id,
        shipmentId: "01960000-0000-7000-8000-0000000000c1",
        awbNumber: null,
        amount: 1_000,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      collect({
        orderId: "01960000-0000-7000-8000-0000000000c2",
        shipmentId: a.shipment.id,
        awbNumber: null,
        amount: 1_000,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      collect({ orderId: a.order.id, shipmentId: a.shipment.id, awbNumber: null, amount: -5 }),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it("keeps COD collections non-voidable but refundable", async () => {
    const ctx = await adminContext();
    const { order, shipment } = await deliveredCodOrder({ unitPrice: 100_000 });
    const result = await collect({
      orderId: order.id,
      shipmentId: shipment.id,
      awbNumber: shipment.awbNumber,
      amount: 100_000,
    });

    await expect(voidPayment(result.paymentId!, { reason: "Mistake" }, ctx)).rejects.toThrow(/COD collections/);
    const refund = await recordRefund(result.paymentId!, refundInput({ amount: 40_000, method: "UPI" }), ctx);
    expect(refund.data.summary).toMatchObject({
      amountRefunded: 40_000,
      netPaid: 60_000,
      paymentStatus: "PARTIALLY_REFUNDED",
    });

    const overview = await getOrderPayments(order.id);
    expect(overview.paymentMode).toBe("COD");
    expect(overview.payments[0]).toMatchObject({
      method: "COD",
      isCodCollection: true,
      canVoid: false,
      canRefund: true,
    });
    expect(overview.codSettlements).toHaveLength(1);
    expect(overview.codSettlements[0]).toMatchObject({
      shipmentId: shipment.id,
      orderNumber: order.orderNumber,
      awbNumber: shipment.awbNumber,
      courierName: "DTDC",
      provider: "MANUAL",
      collectedAmount: 100_000,
      pendingAmount: 100_000,
      status: "PENDING",
    });
  });
});

describe("COD settlements", () => {
  async function pendingSettlement(unitPrice = 100_000) {
    const { order, shipment } = await deliveredCodOrder({ unitPrice });
    const result = await collect({
      orderId: order.id,
      shipmentId: shipment.id,
      awbNumber: shipment.awbNumber,
      amount: order.grandTotal,
    });
    return { order, shipment, settlementId: result.settlementId! };
  }

  it("moves PENDING → PARTIALLY_SETTLED → SETTLED with deductions", async () => {
    const ctx = await adminContext();
    const { order, settlementId } = await pendingSettlement(100_000);

    const before = Date.now();
    const partial = await updateCodSettlement(
      settlementId,
      settlementUpdate({ settledAmount: 40_000, settlementReference: "REM-001" }),
      ctx,
    );
    expect(partial).toMatchObject({
      status: "PARTIALLY_SETTLED",
      settledAmount: 40_000,
      deductionAmount: 0,
      pendingAmount: 60_000,
      settlementReference: "REM-001",
      orderNumber: order.orderNumber,
    });
    expect(new Date(partial.settledAt!).getTime()).toBeGreaterThanOrEqual(before - 1_000);

    const settledAt = "2026-11-24T09:00:00.000Z";
    const settled = await updateCodSettlement(
      settlementId,
      settlementUpdate({ settledAmount: 97_500, deductionAmount: 2_500, settledAt, notes: "Courier fee deducted" }),
      ctx,
    );
    expect(settled).toMatchObject({
      status: "SETTLED",
      settledAmount: 97_500,
      deductionAmount: 2_500,
      pendingAmount: 0,
      settledAt,
      settlementReference: "REM-001",
      notes: "Courier fee deducted",
    });
    // Remittance never changes what the customer paid.
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 100_000, paymentStatus: "PAID" });

    const audits = await db.auditLog.findMany({
      where: { action: "cod.settlement_updated", entityId: settlementId },
      orderBy: { createdAt: "asc" },
    });
    expect(audits).toHaveLength(2);
    expect(audits[1]!.changes).toMatchObject({
      status: { from: "PARTIALLY_SETTLED", to: "SETTLED" },
      notesUpdated: true,
    });
    expect(JSON.stringify(audits[1])).not.toContain("Courier fee deducted");

    // Each instalment is kept with its own date (40,000 now, then 57,500 on 24 Nov), for the cash figures.
    const remittances = await db.codRemittance.findMany({ where: { settlementId }, orderBy: { createdAt: "asc" } });
    expect(remittances.map((row) => row.amount)).toEqual([40_000, 57_500]);
    expect(remittances[1]!.remittedAt.toISOString()).toBe(settledAt);
    // A correction down is a negative remittance; the rows themselves never change.
    await updateCodSettlement(settlementId, settlementUpdate({ settledAmount: 90_000, deductionAmount: 2_500 }), ctx);
    expect((await db.codRemittance.findMany({ where: { settlementId } })).map((row) => row.amount).sort()).toEqual(
      [-7_500, 40_000, 57_500].sort(),
    );
    await expect(db.codRemittance.deleteMany({ where: { settlementId } })).rejects.toThrow();
  });

  it("enforces settled + deductions ≤ collected", async () => {
    const ctx = await adminContext();
    const { settlementId } = await pendingSettlement(100_000);
    const over = updateCodSettlement(
      settlementId,
      settlementUpdate({ settledAmount: 98_000, deductionAmount: 2_001 }),
      ctx,
    );
    await expect(over).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(over).rejects.toMatchObject({ details: { collectedAmount: 100_000 } });
    await expect(
      updateCodSettlement(settlementId, settlementUpdate({ settledAmount: 100_001 }), ctx),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    const exact = await updateCodSettlement(
      settlementId,
      settlementUpdate({ settledAmount: 0, deductionAmount: 100_000 }),
      ctx,
    );
    expect(exact).toMatchObject({ status: "SETTLED", pendingAmount: 0 });
    expect(exact.settledAt).not.toBeNull();
  });

  it("keeps the settlement date when only notes change and clears it when reset to zero", async () => {
    const ctx = await adminContext();
    const { settlementId } = await pendingSettlement(100_000);
    const settledAt = "2026-11-22T12:00:00.000Z";
    await updateCodSettlement(settlementId, settlementUpdate({ settledAmount: 50_000, settledAt }), ctx);

    const notesOnly = await updateCodSettlement(
      settlementId,
      settlementUpdate({ settledAmount: 50_000, notes: "Called courier" }),
      ctx,
    );
    expect(notesOnly).toMatchObject({ settledAt, notes: "Called courier", status: "PARTIALLY_SETTLED" });

    const cleared = await updateCodSettlement(
      settlementId,
      settlementUpdate({ settledAmount: 0, settlementReference: "", notes: null }),
      ctx,
    );
    expect(cleared).toMatchObject({
      status: "PENDING",
      settledAt: null,
      settlementReference: null,
      notes: null,
      pendingAmount: 100_000,
    });
  });

  it("reports a missing settlement", async () => {
    const ctx = await adminContext();
    await expect(
      updateCodSettlement("01960000-0000-7000-8000-0000000000d1", settlementUpdate({ settledAmount: 1 }), ctx),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lists settlements with order, courier and AWB plus totals for the filter", async () => {
    const ctx = await adminContext();
    const first = await pendingSettlement(100_000);
    const second = await pendingSettlement(50_000);
    const third = await pendingSettlement(80_000);
    await updateCodSettlement(
      second.settlementId,
      settlementUpdate({ settledAmount: 20_000, deductionAmount: 1_000 }),
      ctx,
    );
    await updateCodSettlement(
      third.settlementId,
      settlementUpdate({ settledAmount: 78_000, deductionAmount: 2_000 }),
      ctx,
    );

    const all = await listCodSettlements({ page: 1, pageSize: 20 });
    expect(all.meta).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 3,
      totalPages: 1,
      totals: { count: 3, collected: 230_000, settled: 98_000, deductions: 3_000, pending: 129_000 },
    });
    expect(all.data.map((row) => row.status).sort()).toEqual(["PARTIALLY_SETTLED", "PENDING", "SETTLED"]);
    const firstRow = all.data.find((row) => row.id === first.settlementId)!;
    expect(firstRow).toMatchObject({
      orderNumber: first.order.orderNumber,
      awbNumber: first.shipment.awbNumber,
      courierName: "DTDC",
      provider: "MANUAL",
      pendingAmount: 100_000,
    });

    const unsettled = await listCodSettlements({ page: 1, pageSize: 20, status: "UNSETTLED" });
    expect(unsettled.meta.totals).toEqual({
      count: 2,
      collected: 150_000,
      settled: 20_000,
      deductions: 1_000,
      pending: 129_000,
    });
    expect(unsettled.data.map((row) => row.id).sort()).toEqual([first.settlementId, second.settlementId].sort());

    const settled = await listCodSettlements({ page: 1, pageSize: 20, status: "SETTLED" });
    expect(settled.data.map((row) => row.id)).toEqual([third.settlementId]);
    expect(settled.meta.totals.pending).toBe(0);

    const paged = await listCodSettlements({ page: 2, pageSize: 2 });
    expect(paged.data).toHaveLength(1);
    expect(paged.meta).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });

    const none = await listCodSettlements({ page: 1, pageSize: 20, status: "PENDING" });
    expect(none.meta.totals.count).toBe(1);
  });

  it("returns empty totals when there are no settlements", async () => {
    const empty = await listCodSettlements({ page: 1, pageSize: 20 });
    expect(empty).toEqual({
      data: [],
      meta: {
        page: 1,
        pageSize: 20,
        total: 0,
        totalPages: 1,
        totals: { count: 0, collected: 0, settled: 0, deductions: 0, pending: 0 },
      },
    });
  });
});
