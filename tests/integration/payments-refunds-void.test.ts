import { describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { BusinessRuleError, ConflictError, InvalidStateTransitionError, NotFoundError } from "@/lib/errors";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import { getOrderPayments, recordPayment, recordRefund, voidPayment } from "@/modules/payments/payments.service";

import { adminContext, idempotency } from "../helpers/context";
import {
  cancelOrderDirectly,
  makePayableOrder,
  orderPaymentFields,
  paymentInput,
  refundInput,
} from "../helpers/payments-fixtures";

async function paidOrder(amount = 100_000) {
  const ctx = await adminContext();
  const order = await makePayableOrder({ unitPrice: amount });
  const payment = await recordPayment(
    paymentInput(order.id, { amount, transactionReference: `UTR-${order.id.slice(-8)}` }),
    ctx,
  );
  return { ctx, order, payment: payment.data.payment };
}

describe("refunds", () => {
  it("moves PAID → PARTIALLY_REFUNDED → REFUNDED and tracks the refundable amount", async () => {
    const { ctx, order, payment } = await paidOrder(100_000);

    const partial = await recordRefund(
      payment.id,
      refundInput({ amount: 30_000, method: "UPI", reference: "RFND-1", notes: "Blouse piece missing" }),
      ctx,
    );
    expect(partial.status).toBe(201);
    expect(partial.data.refund).toMatchObject({
      paymentId: payment.id,
      orderId: order.id,
      amount: 30_000,
      method: "UPI",
      reference: "RFND-1",
      reason: "Customer returned the saree",
      adminId: ctx.adminId,
    });
    expect(partial.data.payment).toMatchObject({
      refundedAmount: 30_000,
      refundableAmount: 70_000,
      canRefund: true,
      canVoid: false,
    });
    expect(partial.data.summary).toEqual({
      grandTotal: 100_000,
      amountPaid: 100_000,
      amountRefunded: 30_000,
      netPaid: 70_000,
      balanceDue: 0,
      paymentStatus: "PARTIALLY_REFUNDED",
    });

    const rest = await recordRefund(payment.id, refundInput({ amount: 70_000 }), ctx);
    expect(rest.data.summary).toMatchObject({ amountRefunded: 100_000, netPaid: 0, paymentStatus: "REFUNDED" });
    expect(rest.data.payment).toMatchObject({ refundedAmount: 100_000, refundableAmount: 0, canRefund: false });
    expect(rest.data.payment.refunds).toHaveLength(2);
    expect(await orderPaymentFields(order.id)).toMatchObject({
      amountPaid: 100_000,
      amountRefunded: 100_000,
      paymentStatus: "REFUNDED",
    });

    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: "refund.recorded", entityId: partial.data.refund.id },
    });
    expect(audit.changes).toMatchObject({ amount: 30_000, paymentStatus: { from: "PAID", to: "PARTIALLY_REFUNDED" } });
    expect(JSON.stringify(audit)).not.toContain("Blouse piece missing");
  });

  it("rejects refunds above the refundable amount", async () => {
    const { ctx, payment } = await paidOrder(50_000);
    const tooMuch = recordRefund(payment.id, refundInput({ amount: 50_001 }), ctx);
    await expect(tooMuch).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(tooMuch).rejects.toMatchObject({ status: 422, details: { refundableAmount: 50_000 } });

    await recordRefund(payment.id, refundInput({ amount: 20_000 }), ctx);
    await expect(recordRefund(payment.id, refundInput({ amount: 30_001 }), ctx)).rejects.toMatchObject({
      details: { refundableAmount: 30_000 },
    });
    await recordRefund(payment.id, refundInput({ amount: 30_000 }), ctx);
    await expect(recordRefund(payment.id, refundInput({ amount: 1 }), ctx)).rejects.toThrow(
      /already been fully refunded/,
    );
    expect(await db.refund.count({ where: { paymentId: payment.id } })).toBe(2);
  });

  it("limits refunds per payment when an order has several payments", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const upi = (await recordPayment(paymentInput(order.id, { amount: 60_000 }), ctx)).data.payment;
    const cash = (await recordPayment(paymentInput(order.id, { method: "CASH", amount: 40_000 }), ctx)).data.payment;

    // 70,000 is below the order's net paid but above what the UPI payment can return.
    await expect(recordRefund(upi.id, refundInput({ amount: 70_000 }), ctx)).rejects.toMatchObject({
      details: { refundableAmount: 60_000 },
    });
    const first = await recordRefund(upi.id, refundInput({ amount: 60_000 }), ctx);
    expect(first.data.summary).toMatchObject({ netPaid: 40_000, paymentStatus: "PARTIALLY_REFUNDED" });
    const second = await recordRefund(cash.id, refundInput({ amount: 40_000, method: "CASH" }), ctx);
    expect(second.data.summary).toMatchObject({ amountRefunded: 100_000, netPaid: 0, paymentStatus: "REFUNDED" });
  });

  it("refunds payments of cancelled orders", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const advance = (await recordPayment(paymentInput(order.id, { amount: 25_000 }), ctx)).data.payment;
    await cancelOrderDirectly(order.id);

    const refund = await recordRefund(advance.id, refundInput({ amount: 25_000, reason: "Order cancelled" }), ctx);
    expect(refund.data.summary).toMatchObject({
      amountPaid: 25_000,
      amountRefunded: 25_000,
      balanceDue: 0,
      paymentStatus: "REFUNDED",
    });
  });

  it("only refunds successful payments", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder();
    const failed = (await recordPayment(paymentInput(order.id, { status: "FAILED", amount: 10_000 }), ctx)).data
      .payment;
    await expect(recordRefund(failed.id, refundInput({ amount: 1_000 }), ctx)).rejects.toThrow(
      /failed payment attempt/,
    );

    const mistaken = (await recordPayment(paymentInput(order.id, { amount: 10_000 }), ctx)).data.payment;
    await voidPayment(mistaken.id, { reason: "Recorded on the wrong order" }, ctx);
    await expect(recordRefund(mistaken.id, refundInput({ amount: 1_000 }), ctx)).rejects.toThrow(/voided/);
    expect(await db.refund.count()).toBe(0);
  });

  it("reports a missing payment", async () => {
    const ctx = await adminContext();
    await expect(recordRefund("01960000-0000-7000-8000-00000000000a", refundInput(), ctx)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("is idempotent per key", async () => {
    const { ctx, payment } = await paidOrder(100_000);
    const key = idempotency("payments.refund");
    const input = refundInput({ amount: 10_000 });
    const first = await recordRefund(payment.id, input, ctx, { idempotency: key });
    const replay = await recordRefund(payment.id, input, ctx, { idempotency: key });
    expect(replay.replayed).toBe(true);
    expect(replay.data).toEqual(first.data);
    expect(await db.refund.count({ where: { paymentId: payment.id } })).toBe(1);
    await expect(
      recordRefund(payment.id, refundInput({ amount: 20_000 }), ctx, { idempotency: { ...key, requestHash: "other" } }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
  });

  it("never lets concurrent refunds exceed the payment", async () => {
    const { ctx, order, payment } = await paidOrder(100_000);
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => recordRefund(payment.id, refundInput({ amount: 40_000 }), ctx)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(BusinessRuleError);
    expect(await orderPaymentFields(order.id)).toMatchObject({
      amountRefunded: 80_000,
      paymentStatus: "PARTIALLY_REFUNDED",
    });
  });
});

describe("voiding payments", () => {
  it("voids a mistaken payment, keeps it visible and stops counting it", async () => {
    const { ctx, order, payment } = await paidOrder(100_000);
    const result = await voidPayment(payment.id, { reason: "Recorded twice by mistake" }, ctx);

    expect(result.payment).toMatchObject({
      id: payment.id,
      status: "VOIDED",
      voidReason: "Recorded twice by mistake",
      canVoid: false,
      canRefund: false,
      refundableAmount: 0,
    });
    expect(result.payment.voidedAt).not.toBeNull();
    expect(result.summary).toMatchObject({ amountPaid: 0, balanceDue: 100_000, paymentStatus: "UNPAID" });
    expect(await orderPaymentFields(order.id)).toMatchObject({ amountPaid: 0, paymentStatus: "UNPAID" });

    const overview = await getOrderPayments(order.id);
    expect(overview.payments).toHaveLength(1);
    expect(overview.payments[0]!.status).toBe("VOIDED");

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "payment.voided", entityId: payment.id } });
    expect(audit.changes).toMatchObject({ amount: 100_000, paymentStatus: { from: "PAID", to: "UNPAID" } });

    // The balance is due again and can be paid with a corrected record.
    const corrected = await recordPayment(paymentInput(order.id, { amount: 100_000 }), ctx);
    expect(corrected.data.summary.paymentStatus).toBe("PAID");
  });

  it("restores PARTIALLY_PAID when one of several payments is voided", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    await recordPayment(paymentInput(order.id, { amount: 60_000 }), ctx);
    const second = (await recordPayment(paymentInput(order.id, { method: "CASH", amount: 40_000 }), ctx)).data.payment;
    const result = await voidPayment(second.id, { reason: "Cash was not received" }, ctx);
    expect(result.summary).toMatchObject({ amountPaid: 60_000, balanceDue: 40_000, paymentStatus: "PARTIALLY_PAID" });
  });

  it("rejects voiding twice, failed attempts and refunded payments", async () => {
    const { ctx, order, payment } = await paidOrder(100_000);
    await voidPayment(payment.id, { reason: "Wrong order" }, ctx);
    await expect(voidPayment(payment.id, { reason: "Again" }, ctx)).rejects.toBeInstanceOf(InvalidStateTransitionError);

    const failed = (await recordPayment(paymentInput(order.id, { status: "FAILED", amount: 5_000 }), ctx)).data.payment;
    await expect(voidPayment(failed.id, { reason: "Not needed" }, ctx)).rejects.toBeInstanceOf(
      InvalidStateTransitionError,
    );

    const refunded = (await recordPayment(paymentInput(order.id, { method: "CASH", amount: 50_000 }), ctx)).data
      .payment;
    await recordRefund(refunded.id, refundInput({ amount: 1_000 }), ctx);
    const blocked = voidPayment(refunded.id, { reason: "Mistake" }, ctx);
    await expect(blocked).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(blocked).rejects.toThrow(/refunds/);
    expect((await db.payment.findUniqueOrThrow({ where: { id: refunded.id } })).status).toBe("SUCCEEDED");
  });

  it("explains that a voided payment's reference stays taken", async () => {
    const ctx = await adminContext();
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const wrong = (
      await recordPayment(paymentInput(order.id, { amount: 10_000, transactionReference: "UTR-VOIDED" }), ctx)
    ).data.payment;
    await voidPayment(wrong.id, { reason: "Wrong amount" }, ctx);
    const again = recordPayment(paymentInput(order.id, { amount: 12_000, transactionReference: "UTR-VOIDED" }), ctx);
    await expect(again).rejects.toBeInstanceOf(ConflictError);
    await expect(again).rejects.toThrow(/voided UPI payment/);
  });

  it("reports a missing payment", async () => {
    const ctx = await adminContext();
    await expect(
      voidPayment("01960000-0000-7000-8000-00000000000b", { reason: "Mistake" }, ctx),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
