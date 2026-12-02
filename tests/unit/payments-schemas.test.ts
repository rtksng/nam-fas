import { describe, expect, it } from "vitest";

import {
  listCodSettlementsQuerySchema,
  orderPaymentsQuerySchema,
  recordPaymentSchema,
  recordRefundSchema,
  updateCodSettlementSchema,
  voidPaymentSchema,
} from "@/modules/payments/payments.schemas";

const ORDER_ID = "01960000-0000-7000-8000-000000000000";

function messages(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return (result.error?.issues ?? []).map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`);
}

describe("recordPaymentSchema", () => {
  it("applies defaults and normalizes text", () => {
    const parsed = recordPaymentSchema.parse({
      orderId: ORDER_ID,
      method: "UPI",
      amount: 149_950,
      transactionReference: "  412345678901 ",
      notes: "  ",
    });
    expect(parsed).toEqual({
      orderId: ORDER_ID,
      method: "UPI",
      amount: 149_950,
      status: "SUCCEEDED",
      transactionReference: "412345678901",
      notes: undefined,
    });
    expect(
      recordPaymentSchema.parse({ orderId: ORDER_ID, method: "CASH", amount: 1, transactionReference: "" })
        .transactionReference,
    ).toBeUndefined();
  });

  it("accepts every manual method and FAILED attempts", () => {
    for (const method of ["UPI", "BANK_TRANSFER", "CASH", "OTHER"]) {
      expect(recordPaymentSchema.safeParse({ orderId: ORDER_ID, method, amount: 100 }).success).toBe(true);
    }
    expect(recordPaymentSchema.parse({ orderId: ORDER_ID, method: "UPI", amount: 100, status: "FAILED" }).status).toBe(
      "FAILED",
    );
    expect(
      recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 100, status: "VOIDED" }).success,
    ).toBe(false);
  });

  it("rejects COD with an explanation", () => {
    const result = recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "COD", amount: 100 });
    expect(result.success).toBe(false);
    expect(messages(result)).toEqual([
      "method: COD collections are recorded automatically when a COD shipment is delivered.",
    ]);
    expect(messages(recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "CHEQUE", amount: 100 }))[0]).toMatch(
      /Choose a payment method/,
    );
  });

  it("requires a positive whole number of paise within limits", () => {
    for (const amount of [0, -100, 10.5, "100", 2_000_000_001, Number.NaN]) {
      expect(recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount }).success).toBe(false);
    }
    expect(messages(recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 0 }))).toEqual([
      "amount: Payment amount must be greater than zero.",
    ]);
    expect(recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 2_000_000_000 }).success).toBe(
      true,
    );
  });

  it("validates the order id, reference length and notes length", () => {
    expect(recordPaymentSchema.safeParse({ orderId: "order-1", method: "UPI", amount: 100 }).success).toBe(false);
    expect(
      recordPaymentSchema.safeParse({
        orderId: ORDER_ID,
        method: "UPI",
        amount: 100,
        transactionReference: "x".repeat(120),
      }).success,
    ).toBe(true);
    expect(
      recordPaymentSchema.safeParse({
        orderId: ORDER_ID,
        method: "UPI",
        amount: 100,
        transactionReference: "x".repeat(121),
      }).success,
    ).toBe(false);
    expect(
      recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 100, notes: "n".repeat(501) }).success,
    ).toBe(false);
  });

  it("parses payment dates and rejects future ones", () => {
    const parsed = recordPaymentSchema.parse({
      orderId: ORDER_ID,
      method: "UPI",
      amount: 100,
      paidAt: "2026-11-20T15:30:00+05:30",
    });
    expect(parsed.paidAt?.toISOString()).toBe("2026-11-20T10:00:00.000Z");
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    expect(
      messages(recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 100, paidAt: future })),
    ).toEqual(["paidAt: Payment date cannot be in the future."]);
    // Small clock differences between the admin's device and the server are tolerated.
    const slightlyAhead = new Date(Date.now() + 60 * 1000).toISOString();
    expect(
      recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 100, paidAt: slightlyAhead }).success,
    ).toBe(true);
    expect(
      recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 100, paidAt: "yesterday" }).success,
    ).toBe(false);
    expect(
      recordPaymentSchema.safeParse({ orderId: ORDER_ID, method: "UPI", amount: 100, paidAt: "2026-11-20T10:00:00" })
        .success,
    ).toBe(false);
  });
});

describe("recordRefundSchema", () => {
  it("requires an amount and a reason of 3-500 characters", () => {
    expect(recordRefundSchema.parse({ amount: 500, reason: "  Damaged  " })).toEqual({
      amount: 500,
      reason: "Damaged",
      method: undefined,
      reference: undefined,
      refundedAt: undefined,
      notes: undefined,
    });
    expect(messages(recordRefundSchema.safeParse({ amount: 500, reason: "  no " }))).toEqual([
      "reason: Refund reason must be at least 3 characters.",
    ]);
    expect(messages(recordRefundSchema.safeParse({ amount: 500 }))).toEqual(["reason: Refund reason is required."]);
    expect(recordRefundSchema.safeParse({ amount: 500, reason: "r".repeat(501) }).success).toBe(false);
    expect(recordRefundSchema.safeParse({ amount: 0, reason: "Damaged" }).success).toBe(false);
  });

  it("accepts manual refund methods only and past dates", () => {
    expect(
      recordRefundSchema.parse({ amount: 1, reason: "Damaged", method: "BANK_TRANSFER", reference: " RF1 " }),
    ).toMatchObject({
      method: "BANK_TRANSFER",
      reference: "RF1",
    });
    expect(recordRefundSchema.safeParse({ amount: 1, reason: "Damaged", method: "COD" }).success).toBe(false);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(messages(recordRefundSchema.safeParse({ amount: 1, reason: "Damaged", refundedAt: future }))).toEqual([
      "refundedAt: Refund date cannot be in the future.",
    ]);
  });
});

describe("voidPaymentSchema", () => {
  it("requires a reason", () => {
    expect(voidPaymentSchema.parse({ reason: " Wrong order " })).toEqual({ reason: "Wrong order" });
    expect(voidPaymentSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(voidPaymentSchema.safeParse({}).success).toBe(false);
  });
});

describe("orderPaymentsQuerySchema", () => {
  it("requires a valid order id", () => {
    expect(orderPaymentsQuerySchema.parse({ orderId: ORDER_ID })).toEqual({ orderId: ORDER_ID });
    expect(messages(orderPaymentsQuerySchema.safeParse({}))).toEqual(["orderId: orderId is required."]);
    expect(messages(orderPaymentsQuerySchema.safeParse({ orderId: "abc" }))).toEqual(["orderId: Invalid order id."]);
  });
});

describe("updateCodSettlementSchema", () => {
  it("defaults deductions to 0 and distinguishes omitted from cleared text", () => {
    expect(updateCodSettlementSchema.parse({ settledAmount: 1000 })).toEqual({
      settledAmount: 1000,
      deductionAmount: 0,
      settlementReference: undefined,
      settledAt: undefined,
      notes: undefined,
    });
    expect(updateCodSettlementSchema.parse({ settledAmount: 0, settlementReference: "", notes: null })).toMatchObject({
      settlementReference: null,
      notes: null,
    });
    expect(
      updateCodSettlementSchema.parse({ settledAmount: 0, settlementReference: " REM-1 " }).settlementReference,
    ).toBe("REM-1");
  });

  it("rejects negative or fractional amounts and future settlement dates", () => {
    expect(updateCodSettlementSchema.safeParse({}).success).toBe(false);
    expect(updateCodSettlementSchema.safeParse({ settledAmount: -1 }).success).toBe(false);
    expect(updateCodSettlementSchema.safeParse({ settledAmount: 10, deductionAmount: -1 }).success).toBe(false);
    expect(updateCodSettlementSchema.safeParse({ settledAmount: 10.5 }).success).toBe(false);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(updateCodSettlementSchema.safeParse({ settledAmount: 10, settledAt: future }).success).toBe(false);
  });
});

describe("listCodSettlementsQuerySchema", () => {
  it("parses pagination and the status filter from query strings", () => {
    expect(listCodSettlementsQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20, status: undefined });
    expect(listCodSettlementsQuerySchema.parse({ page: "2", pageSize: "50", status: "UNSETTLED" })).toEqual({
      page: 2,
      pageSize: 50,
      status: "UNSETTLED",
    });
    expect(listCodSettlementsQuerySchema.parse({ status: "" }).status).toBeUndefined();
    for (const status of ["PENDING", "PARTIALLY_SETTLED", "SETTLED"]) {
      expect(listCodSettlementsQuerySchema.parse({ status }).status).toBe(status);
    }
    expect(messages(listCodSettlementsQuerySchema.safeParse({ status: "DONE" }))).toEqual([
      "status: status must be PENDING, PARTIALLY_SETTLED, SETTLED or UNSETTLED.",
    ]);
    expect(listCodSettlementsQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(listCodSettlementsQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});
