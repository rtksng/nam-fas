import { describe, expect, it } from "vitest";

import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError, ConflictError, NotFoundError } from "@/lib/errors";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import {
  getOrderPayments,
  recomputeOrderPaymentsTx,
  recordPayment,
  recordRefund,
} from "@/modules/payments/payments.service";

import { adminContext, idempotency } from "../helpers/context";
import {
  cancelOrderDirectly,
  makePayableOrder,
  markOrderReturnedDirectly,
  orderPaymentFields,
  paymentInput,
  refundInput,
} from "../helpers/payments-fixtures";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

describe("recording payments", () => {
  it("marks an order PAID after a full payment and audits it without customer data", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 120_000, shippingCharge: 5_000 });
    expect(order.grandTotal).toBe(125_000);

    const result = await recordPayment(
      paymentInput(order.id, { amount: 125_000, transactionReference: "  412345678901  ", notes: "Paid on WhatsApp" }),
      ctx,
    );

    expect(result.replayed).toBe(false);
    expect(result.status).toBe(201);
    expect(result.data.summary).toEqual({
      grandTotal: 125_000,
      amountPaid: 125_000,
      amountRefunded: 0,
      netPaid: 125_000,
      balanceDue: 0,
      paymentStatus: "PAID",
    });
    expect(result.data.payment).toMatchObject({
      orderId: order.id,
      method: "UPI",
      status: "SUCCEEDED",
      amount: 125_000,
      transactionReference: "412345678901",
      notes: "Paid on WhatsApp",
      adminId: ctx.adminId,
      refunds: [],
      refundedAmount: 0,
      refundableAmount: 125_000,
      canRefund: true,
      canVoid: true,
      isCodCollection: false,
    });
    expect(await orderPaymentFields(order.id)).toMatchObject({
      amountPaid: 125_000,
      amountRefunded: 0,
      paymentStatus: "PAID",
    });

    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: "payment.recorded", entityId: result.data.payment.id },
    });
    expect(audit).toMatchObject({ adminId: ctx.adminId, entityType: "payment" });
    expect(audit.summary).toContain(order.orderNumber);
    expect(audit.changes).toMatchObject({
      method: "UPI",
      amount: 125_000,
      paymentStatus: { from: "UNPAID", to: "PAID" },
    });
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(order.customerPhone);
    expect(serialized).not.toContain(order.customerName);
    expect(serialized).not.toContain("412345678901");
  });

  it("moves through PARTIALLY_PAID to PAID with multiple payments", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });

    const first = await recordPayment(paymentInput(order.id, { method: "CASH", amount: 30_000 }), ctx);
    expect(first.data.summary).toMatchObject({
      amountPaid: 30_000,
      balanceDue: 70_000,
      paymentStatus: "PARTIALLY_PAID",
    });

    const second = await recordPayment(
      paymentInput(order.id, { method: "BANK_TRANSFER", amount: 45_000, transactionReference: "NEFT-1" }),
      ctx,
    );
    expect(second.data.summary).toMatchObject({
      amountPaid: 75_000,
      balanceDue: 25_000,
      paymentStatus: "PARTIALLY_PAID",
    });

    const third = await recordPayment(paymentInput(order.id, { method: "UPI", amount: 25_000 }), ctx);
    expect(third.data.summary).toMatchObject({
      amountPaid: 100_000,
      balanceDue: 0,
      netPaid: 100_000,
      paymentStatus: "PAID",
    });
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 100_000, paymentStatus: "PAID" });
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(3);
  });

  it("rejects overpayment and payments on a fully paid order", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    await recordPayment(paymentInput(order.id, { amount: 60_000 }), ctx);

    const over = recordPayment(paymentInput(order.id, { amount: 40_001 }), ctx);
    await expect(over).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(over).rejects.toMatchObject({ status: 422, details: { balanceDue: 40_000 } });

    await recordPayment(paymentInput(order.id, { amount: 40_000 }), ctx);
    await expect(recordPayment(paymentInput(order.id, { amount: 1 }), ctx)).rejects.toThrow(/already fully paid/);
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 100_000, paymentStatus: "PAID" });
  });

  it("records FAILED attempts without counting them", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });

    // A failed attempt is history only: it may even exceed the balance due.
    const failed = await recordPayment(
      paymentInput(order.id, { status: "FAILED", amount: 150_000, transactionReference: "UTR-F1" }),
      ctx,
    );
    expect(failed.data.payment).toMatchObject({
      status: "FAILED",
      refundableAmount: 0,
      canRefund: false,
      canVoid: false,
    });
    expect(failed.data.summary).toMatchObject({ amountPaid: 0, balanceDue: 100_000, paymentStatus: "FAILED" });
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 0, paymentStatus: "FAILED" });

    const partial = await recordPayment(paymentInput(order.id, { amount: 40_000 }), ctx);
    expect(partial.data.summary).toMatchObject({ amountPaid: 40_000, paymentStatus: "PARTIALLY_PAID" });

    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: failed.data.payment.id } });
    expect(audit.summary).toMatch(/failed payment attempt of .* \(UPI\)/);
  });

  it("rejects duplicate transaction references for the same method", async () => {
    const ctx = await adminContext();
    const orderA = await makePayableOrder();
    const orderB = await makePayableOrder();
    await recordPayment(paymentInput(orderA.id, { amount: 10_000, transactionReference: "UTR123456" }), ctx);

    const duplicate = recordPayment(
      paymentInput(orderB.id, { amount: 10_000, transactionReference: "UTR123456" }),
      ctx,
    );
    await expect(duplicate).rejects.toBeInstanceOf(ConflictError);
    await expect(duplicate).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(orderA.orderNumber),
      details: { field: "transactionReference", orderNumber: orderA.orderNumber },
    });
    // Same reference typed in a different case is still the same transaction.
    await expect(
      recordPayment(paymentInput(orderB.id, { amount: 10_000, transactionReference: "utr123456" }), ctx),
    ).rejects.toBeInstanceOf(ConflictError);
    // The same reference under another method is a different transaction.
    const other = await recordPayment(
      paymentInput(orderB.id, { method: "BANK_TRANSFER", amount: 10_000, transactionReference: "UTR123456" }),
      ctx,
    );
    expect(other.data.payment.method).toBe("BANK_TRANSFER");
    // Payments without a reference never collide.
    await recordPayment(paymentInput(orderB.id, { method: "CASH", amount: 5_000 }), ctx);
    await recordPayment(paymentInput(orderB.id, { method: "CASH", amount: 5_000 }), ctx);
    expect(await db.payment.count({ where: { orderId: orderB.id } })).toBe(3);
  });

  it("matches references literally (no wildcard characters)", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    await recordPayment(
      paymentInput(order.id, { method: "OTHER", amount: 1_000, transactionReference: "CHQX1ABC" }),
      ctx,
    );
    await recordPayment(
      paymentInput(order.id, { method: "OTHER", amount: 1_000, transactionReference: "CHQ_1%" }),
      ctx,
    );
    await recordPayment(
      paymentInput(order.id, { method: "OTHER", amount: 1_000, transactionReference: "CHQ\\1" }),
      ctx,
    );
    await expect(
      recordPayment(paymentInput(order.id, { method: "OTHER", amount: 1_000, transactionReference: "chq_1%" }), ctx),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(3);
  });

  it("explains duplicates of failed attempts", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder();
    await recordPayment(
      paymentInput(order.id, { status: "FAILED", amount: 10_000, transactionReference: "UTR-FAILED" }),
      ctx,
    );
    await expect(
      recordPayment(paymentInput(order.id, { amount: 10_000, transactionReference: "UTR-FAILED" }), ctx),
    ).rejects.toThrow(/failed payment attempt with reference "UTR-FAILED" \(UPI\)/);
  });

  it("maps a concurrent duplicate reference to a friendly conflict", async () => {
    const ctx = await adminContext();
    const [orderA, orderB] = await Promise.all([makePayableOrder(), makePayableOrder()]);
    const results = await Promise.allSettled([
      recordPayment(paymentInput(orderA.id, { amount: 10_000, transactionReference: "UTR-RACE" }), ctx),
      recordPayment(paymentInput(orderB.id, { amount: 10_000, transactionReference: "UTR-RACE" }), ctx),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ConflictError);
    expect(await db.payment.count({ where: { transactionReference: "UTR-RACE" } })).toBe(1);
  });

  it("never lets concurrent payments exceed the balance due", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => recordPayment(paymentInput(order.id, { method: "CASH", amount: 40_000 }), ctx)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(BusinessRuleError);
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 80_000, paymentStatus: "PARTIALLY_PAID" });
  });

  it("rejects payments and failed attempts on cancelled, returned and fully paid orders", async () => {
    const ctx = await adminContext();
    const cancelled = await makePayableOrder();
    await cancelOrderDirectly(cancelled.id);
    await expect(recordPayment(paymentInput(cancelled.id, { amount: 10_000 }), ctx)).rejects.toThrow(/cancelled order/);
    // A failed try only where the order page offers "Record payment" (30 Nov 2026).
    await expect(recordPayment(paymentInput(cancelled.id, { status: "FAILED", amount: 10_000 }), ctx)).rejects.toThrow(
      /cancelled order/,
    );

    const paid = await makePayableOrder({ unitPrice: 50_000 });
    await recordPayment(paymentInput(paid.id, { method: "CASH", amount: 50_000 }), ctx);
    await expect(recordPayment(paymentInput(paid.id, { status: "FAILED", amount: 10_000 }), ctx)).rejects.toThrow(
      /already fully paid/,
    );
    expect(await db.payment.count({ where: { orderId: { in: [cancelled.id, paid.id] }, status: "FAILED" } })).toBe(0);

    const returned = await makePayableOrder({ status: "DELIVERED" });
    await markOrderReturnedDirectly(returned.id);
    await expect(recordPayment(paymentInput(returned.id, { amount: 10_000 }), ctx)).rejects.toThrow(/returned order/);
  });

  it("accepts payments on pending and delivered orders and keeps the given payment date", async () => {
    const ctx = await adminContext();
    const pending = await makePayableOrder();
    const paidAt = daysAgo(3);
    const advance = await recordPayment(paymentInput(pending.id, { amount: 20_000, paidAt }), ctx);
    expect(advance.data.payment.paidAt).toBe(new Date(paidAt).toISOString());

    const delivered = await makePayableOrder({ status: "DELIVERED" });
    const result = await recordPayment(paymentInput(delivered.id, { amount: delivered.grandTotal }), ctx);
    expect(result.data.summary.paymentStatus).toBe("PAID");
  });

  it("reports a missing order", async () => {
    const ctx = await adminContext();
    await expect(
      recordPayment(paymentInput("01960000-0000-7000-8000-000000000000", { amount: 1_000 }), ctx),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("idempotent payment recording", () => {
  it("replays the stored response for the same key and body", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder();
    const key = idempotency("payments.record");
    const input = paymentInput(order.id, { amount: 25_000, transactionReference: "UTR-IDEM" });

    const first = await recordPayment(input, ctx, { idempotency: key });
    const second = await recordPayment(input, ctx, { idempotency: key });

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.status).toBe(201);
    expect(second.data).toEqual(first.data);
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 25_000 });
  });

  it("rejects reuse of a key with a different body", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder();
    const key = idempotency("payments.record");
    await recordPayment(paymentInput(order.id, { amount: 25_000 }), ctx, { idempotency: key });
    await expect(
      recordPayment(paymentInput(order.id, { amount: 30_000 }), ctx, {
        idempotency: { ...key, requestHash: "different-body" },
      }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("does not store the key when the operation fails", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const key = idempotency("payments.record");
    await expect(
      recordPayment(paymentInput(order.id, { amount: 100_001 }), ctx, { idempotency: key }),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    const retry = await recordPayment(paymentInput(order.id, { amount: 100_000 }), ctx, {
      idempotency: { ...key, requestHash: "corrected-body" },
    });
    expect(retry.replayed).toBe(false);
    expect(retry.data.summary.paymentStatus).toBe("PAID");
  });

  it("serializes concurrent requests with the same key", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder();
    const key = idempotency("payments.record");
    const input = paymentInput(order.id, { amount: 10_000 });
    const results = await Promise.all([1, 2, 3].map(() => recordPayment(input, ctx, { idempotency: key })));
    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(new Set(results.map((result) => result.data.payment.id)).size).toBe(1);
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
  });
});

describe("order payment overview", () => {
  it("summarizes payments, refunds and failed attempts from the records (newest first)", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const older = await recordPayment(
      paymentInput(order.id, { amount: 30_000, paidAt: daysAgo(2), transactionReference: "UTR-OLD" }),
      ctx,
    );
    await recordPayment(paymentInput(order.id, { status: "FAILED", amount: 20_000, paidAt: daysAgo(1) }), ctx);
    const newer = await recordPayment(
      paymentInput(order.id, { method: "CASH", amount: 20_000, paidAt: daysAgo(0) }),
      ctx,
    );
    await recordRefund(older.data.payment.id, refundInput({ amount: 5_000 }), ctx);

    const overview = await getOrderPayments(order.id);
    expect(overview).toMatchObject({
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderStatus: "PENDING",
      paymentMode: "PREPAID",
    });
    expect(overview.summary).toEqual({
      grandTotal: 100_000,
      amountPaid: 50_000,
      amountRefunded: 5_000,
      netPaid: 45_000,
      balanceDue: 50_000,
      paymentStatus: "PARTIALLY_REFUNDED",
    });
    expect(overview.payments.map((payment) => payment.status)).toEqual(["SUCCEEDED", "FAILED", "SUCCEEDED"]);
    expect(overview.payments[0]!.id).toBe(newer.data.payment.id);
    const refundedPayment = overview.payments[2]!;
    expect(refundedPayment).toMatchObject({
      refundedAmount: 5_000,
      refundableAmount: 25_000,
      canRefund: true,
      canVoid: false,
    });
    expect(refundedPayment.refunds).toHaveLength(1);
    expect(refundedPayment.refunds[0]).toMatchObject({ amount: 5_000, reason: "Customer returned the saree" });
    expect(overview.codSettlements).toEqual([]);

    const stored = await orderPaymentFields(order.id);
    expect(stored).toMatchObject({ amountPaid: 50_000, amountRefunded: 5_000, paymentStatus: "PARTIALLY_REFUNDED" });
  });

  it("owes nothing on a cancelled order", async () => {
    const ctx = await adminContext();
    const unpaid = await makePayableOrder();
    await cancelOrderDirectly(unpaid.id);
    expect((await getOrderPayments(unpaid.id)).summary).toMatchObject({
      balanceDue: 0,
      amountPaid: 0,
      paymentStatus: "UNPAID",
    });

    const partlyPaid = await makePayableOrder({ unitPrice: 100_000 });
    await recordPayment(paymentInput(partlyPaid.id, { amount: 30_000 }), ctx);
    await cancelOrderDirectly(partlyPaid.id);
    expect((await getOrderPayments(partlyPaid.id)).summary).toMatchObject({
      grandTotal: 100_000,
      amountPaid: 30_000,
      netPaid: 30_000,
      balanceDue: 0,
      paymentStatus: "PARTIALLY_PAID",
    });
  });

  it("reports a missing order", async () => {
    await expect(getOrderPayments("01960000-0000-7000-8000-000000000001")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("recomputeOrderPaymentsTx", () => {
  it("derives the stored payment status from the records", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    await recordPayment(paymentInput(order.id, { amount: 100_000 }), ctx);
    // payment_status is derived data: a stale value is corrected by the next recompute.
    await db.order.update({ where: { id: order.id }, data: { paymentStatus: "UNPAID" } });

    const summary = await withTransaction((tx) => recomputeOrderPaymentsTx(tx, order.id));
    expect(summary).toEqual({
      grandTotal: 100_000,
      amountPaid: 100_000,
      amountRefunded: 0,
      netPaid: 100_000,
      balanceDue: 0,
      paymentStatus: "PAID",
    });
    expect(await orderPaymentFields(order.id)).toMatchObject({ paymentStatus: "PAID" });
  });

  it("returns UNPAID for an order without records and rejects unknown orders", async () => {
    const order = await makePayableOrder();
    const summary = await withTransaction((tx) => recomputeOrderPaymentsTx(tx, order.id));
    expect(summary).toMatchObject({ amountPaid: 0, balanceDue: order.grandTotal, paymentStatus: "UNPAID" });
    await expect(
      withTransaction((tx) => recomputeOrderPaymentsTx(tx, "01960000-0000-7000-8000-000000000002")),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
