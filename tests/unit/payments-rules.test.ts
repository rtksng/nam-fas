import { describe, expect, it } from "vitest";

import {
  balanceDue,
  deriveCodSettlementStatus,
  derivePaymentStatus,
  pendingCodAmount,
  refundableAmount,
  summarizePayments,
} from "@/modules/payments/payments.rules";

const status = (paid: number, refunded = 0, hasFailedAttempt = false, grandTotal = 10_000) =>
  derivePaymentStatus({ grandTotal, paid, refunded, hasFailedAttempt });

describe("payment status derivation (docs/lifecycles.md §3)", () => {
  it("follows the payment lifecycle", () => {
    expect(status(0)).toBe("UNPAID");
    expect(status(0, 0, true)).toBe("FAILED");
    expect(status(4_000, 0, true)).toBe("PARTIALLY_PAID"); // FAILED → PARTIALLY_PAID
    expect(status(10_000, 0, true)).toBe("PAID"); // FAILED → PAID
    expect(status(9_999)).toBe("PARTIALLY_PAID");
    expect(status(10_000)).toBe("PAID");
    expect(status(10_000, 1)).toBe("PARTIALLY_REFUNDED");
    expect(status(4_000, 1_000)).toBe("PARTIALLY_REFUNDED"); // PARTIALLY_PAID → PARTIALLY_REFUNDED
    expect(status(10_000, 10_000)).toBe("REFUNDED");
    expect(status(4_000, 4_000)).toBe("REFUNDED");
  });

  it("never reports PAID without money", () => {
    expect(status(0, 0, false, 0)).toBe("UNPAID");
  });
});

describe("balance due", () => {
  it("is grand total minus succeeded payments, never negative", () => {
    expect(balanceDue(10_000, 0, "PENDING")).toBe(10_000);
    expect(balanceDue(10_000, 3_500, "CONFIRMED")).toBe(6_500);
    expect(balanceDue(10_000, 10_000, "DELIVERED")).toBe(0);
    expect(balanceDue(10_000, 12_000, "SHIPPED")).toBe(0);
  });

  it("is zero for cancelled and returned orders", () => {
    expect(balanceDue(10_000, 0, "CANCELLED")).toBe(0);
    expect(balanceDue(10_000, 2_000, "RETURNED")).toBe(0);
  });

  it("is summarized with net paid", () => {
    expect(
      summarizePayments({
        grandTotal: 10_000,
        paid: 8_000,
        refunded: 3_000,
        hasFailedAttempt: false,
        orderStatus: "DELIVERED",
      }),
    ).toEqual({
      grandTotal: 10_000,
      amountPaid: 8_000,
      amountRefunded: 3_000,
      netPaid: 5_000,
      balanceDue: 2_000,
      paymentStatus: "PARTIALLY_REFUNDED",
    });
    expect(
      summarizePayments({
        grandTotal: 10_000,
        paid: 0,
        refunded: 0,
        hasFailedAttempt: false,
        orderStatus: "CANCELLED",
      }),
    ).toMatchObject({
      balanceDue: 0,
      paymentStatus: "UNPAID",
    });
  });
});

describe("refundable amount", () => {
  it("is the payment amount minus earlier refunds for succeeded payments only", () => {
    expect(refundableAmount(5_000, 0, "SUCCEEDED")).toBe(5_000);
    expect(refundableAmount(5_000, 4_999, "SUCCEEDED")).toBe(1);
    expect(refundableAmount(5_000, 5_000, "SUCCEEDED")).toBe(0);
    expect(refundableAmount(5_000, 6_000, "SUCCEEDED")).toBe(0);
    expect(refundableAmount(5_000, 0, "FAILED")).toBe(0);
    expect(refundableAmount(5_000, 0, "VOIDED")).toBe(0);
  });
});

describe("COD settlement", () => {
  it("derives the settlement status from settled amount and deductions", () => {
    expect(deriveCodSettlementStatus(10_000, 0, 0)).toBe("PENDING");
    expect(deriveCodSettlementStatus(10_000, 4_000, 0)).toBe("PARTIALLY_SETTLED");
    expect(deriveCodSettlementStatus(10_000, 0, 300)).toBe("PARTIALLY_SETTLED");
    expect(deriveCodSettlementStatus(10_000, 9_700, 300)).toBe("SETTLED");
    expect(deriveCodSettlementStatus(10_000, 0, 10_000)).toBe("SETTLED");
  });

  it("computes the pending remittance", () => {
    expect(pendingCodAmount(10_000, 0, 0)).toBe(10_000);
    expect(pendingCodAmount(10_000, 4_000, 250)).toBe(5_750);
    expect(pendingCodAmount(10_000, 9_700, 300)).toBe(0);
  });
});
