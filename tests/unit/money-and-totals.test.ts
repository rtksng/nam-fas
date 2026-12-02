import { describe, expect, it } from "vitest";

import {
  allocateProportionally,
  applyBps,
  formatBps,
  includedTax,
  paiseToRupeeString,
  parseRupeesToPaise,
  roundDiv,
} from "@/lib/money";
import { computeOrderTotals, OrderTotalsError, canTransition, ORDER_TRANSITIONS } from "@/modules/orders/orders.rules";
import { derivePaymentStatus, refundableAmount } from "@/modules/payments/payments.rules";
import { computeFinalPrice, resolveVariantPricing, validatePricing } from "@/modules/products/pricing.rules";
import { shouldApplyShipmentEvent } from "@/modules/shipping/shipping.rules";

describe("money helpers", () => {
  it("rounds half up with integer arithmetic", () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(4, 2)).toBe(2);
    expect(roundDiv(149_950 * 1250, 10_000)).toBe(18_744); // 18743.75 → 18744
    expect(applyBps(100_000, 1250)).toBe(12_500);
  });

  it("extracts GST included in an inclusive amount", () => {
    expect(includedTax(105_000, 500)).toBe(5_000);
    expect(includedTax(112_000, 1200)).toBe(12_000);
    expect(includedTax(0, 500)).toBe(0);
    expect(includedTax(10_000, 0)).toBe(0);
  });

  it("allocates exactly with the largest-remainder method", () => {
    const shares = allocateProportionally(100, [1, 1, 1]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100);
    expect(shares).toEqual([34, 33, 33]);
    expect(allocateProportionally(0, [5, 5])).toEqual([0, 0]);
  });

  it("parses rupee input without floating point", () => {
    expect(parseRupeesToPaise("1499")).toBe(149_900);
    expect(parseRupeesToPaise("1,499.5")).toBe(149_950);
    expect(parseRupeesToPaise("₹ 1,499.05")).toBe(149_905);
    expect(parseRupeesToPaise("0.1")).toBe(10);
    expect(parseRupeesToPaise("12.345")).toBeNull();
    expect(parseRupeesToPaise("-5")).toBeNull();
    expect(parseRupeesToPaise("abc")).toBeNull();
    expect(paiseToRupeeString(149_905)).toBe("1499.05");
    expect(formatBps(1250)).toBe("12.5%");
    expect(formatBps(500)).toBe("5%");
  });
});

describe("product pricing rules", () => {
  it("computes final prices for each discount type", () => {
    expect(computeFinalPrice(200_000, "NONE", 0)).toBe(200_000);
    expect(computeFinalPrice(200_000, "PERCENTAGE", 1000)).toBe(180_000);
    expect(computeFinalPrice(200_000, "FIXED", 25_000)).toBe(175_000);
  });

  it("rejects invalid pricing", () => {
    const base = {
      costPrice: 50_000,
      mrp: 100_000,
      sellingPrice: 90_000,
      discountType: "NONE" as const,
      discountValue: 0,
    };
    expect(validatePricing(base)).toEqual([]);
    expect(validatePricing({ ...base, sellingPrice: 110_000 }).map((issue) => issue.field)).toContain("sellingPrice");
    expect(validatePricing({ ...base, costPrice: -1 }).map((issue) => issue.field)).toContain("costPrice");
    expect(validatePricing({ ...base, discountType: "FIXED", discountValue: 90_000 }).length).toBeGreaterThan(0);
    expect(validatePricing({ ...base, discountType: "PERCENTAGE", discountValue: 10_000 }).length).toBeGreaterThan(0);
    expect(validatePricing({ ...base, discountType: "NONE", discountValue: 5 }).length).toBeGreaterThan(0);
  });

  it("resolves variant overrides with the product discount", () => {
    const product = {
      costPrice: 50_000,
      mrp: 120_000,
      sellingPrice: 100_000,
      discountType: "PERCENTAGE" as const,
      discountValue: 1000,
      taxRateBps: 500,
    };
    expect(resolveVariantPricing(product, { costPrice: null, sellingPrice: null })).toMatchObject({
      finalPrice: 90_000,
      costPrice: 50_000,
    });
    expect(resolveVariantPricing(product, { costPrice: 60_000, sellingPrice: 110_000 })).toMatchObject({
      finalPrice: 99_000,
      costPrice: 60_000,
    });
  });
});

describe("order totals", () => {
  const line = (key: string, quantity: number, unitPrice: number, unitDiscount = 0) => ({
    key,
    quantity,
    unitMrp: unitPrice,
    unitPrice,
    unitDiscount,
    unitCost: Math.floor(unitPrice / 2),
    taxRateBps: 500,
  });

  it("computes subtotal, allocated discount, tax and grand total consistently", () => {
    const totals = computeOrderTotals({
      lines: [line("a", 2, 105_000), line("b", 1, 52_500, 2_500)],
      orderDiscount: { type: "FIXED", value: 10_000 },
      shippingCharge: 9_900,
      gstApplicable: true,
    });
    expect(totals.itemsSubtotal).toBe(260_000);
    expect(totals.orderDiscountAmount).toBe(10_000);
    expect(totals.lines.reduce((sum, l) => sum + l.orderDiscountShare, 0)).toBe(10_000);
    expect(totals.grandTotal).toBe(260_000 - 10_000 + 9_900);
    for (const l of totals.lines) {
      expect(l.taxableValue + l.taxAmount).toBe(l.lineTotal);
      expect(l.lineTotal).toBe(l.lineSubtotal - l.orderDiscountShare);
    }
    expect(totals.taxTotal).toBe(totals.lines.reduce((sum, l) => sum + l.taxAmount, 0));
  });

  it("applies no tax when GST does not apply", () => {
    const totals = computeOrderTotals({
      lines: [line("a", 1, 100_000)],
      orderDiscount: { type: "NONE", value: 0 },
      shippingCharge: 0,
      gstApplicable: false,
    });
    expect(totals.taxTotal).toBe(0);
    expect(totals.lines[0]!.taxRateBps).toBe(0);
  });

  it("rejects invalid discounts and duplicate lines", () => {
    expect(() =>
      computeOrderTotals({
        lines: [line("a", 1, 100_000)],
        orderDiscount: { type: "FIXED", value: 100_000 },
        shippingCharge: 0,
        gstApplicable: false,
      }),
    ).toThrow(OrderTotalsError);
    expect(() =>
      computeOrderTotals({
        lines: [line("a", 1, 100_000), line("a", 1, 100_000)],
        orderDiscount: { type: "NONE", value: 0 },
        shippingCharge: 0,
        gstApplicable: false,
      }),
    ).toThrow(OrderTotalsError);
    expect(() =>
      computeOrderTotals({
        lines: [],
        orderDiscount: { type: "NONE", value: 0 },
        shippingCharge: 0,
        gstApplicable: false,
      }),
    ).toThrow(OrderTotalsError);
  });

  it("enforces the order state machine", () => {
    expect(canTransition("PENDING", "CONFIRMED")).toBe(true);
    expect(canTransition("CANCELLED", "CONFIRMED")).toBe(false);
    expect(canTransition("DELIVERED", "CANCELLED")).toBe(false);
    expect(ORDER_TRANSITIONS.RETURNED).toEqual([]);
  });
});

describe("payment status", () => {
  it("derives status from records", () => {
    expect(derivePaymentStatus({ grandTotal: 1000, paid: 0, refunded: 0, hasFailedAttempt: false })).toBe("UNPAID");
    expect(derivePaymentStatus({ grandTotal: 1000, paid: 0, refunded: 0, hasFailedAttempt: true })).toBe("FAILED");
    expect(derivePaymentStatus({ grandTotal: 1000, paid: 400, refunded: 0, hasFailedAttempt: false })).toBe(
      "PARTIALLY_PAID",
    );
    expect(derivePaymentStatus({ grandTotal: 1000, paid: 1000, refunded: 0, hasFailedAttempt: false })).toBe("PAID");
    expect(derivePaymentStatus({ grandTotal: 1000, paid: 1000, refunded: 300, hasFailedAttempt: false })).toBe(
      "PARTIALLY_REFUNDED",
    );
    expect(derivePaymentStatus({ grandTotal: 1000, paid: 1000, refunded: 1000, hasFailedAttempt: false })).toBe(
      "REFUNDED",
    );
    expect(refundableAmount(1000, 300, "SUCCEEDED")).toBe(700);
    expect(refundableAmount(1000, 0, "VOIDED")).toBe(0);
  });
});

describe("shipment event ordering", () => {
  const t = (minutes: number) => new Date(Date.UTC(2026, 10, 26, 10, minutes));
  it("ignores stale and regressive events", () => {
    expect(
      shouldApplyShipmentEvent({ current: "IN_TRANSIT", incoming: "PICKED_UP", lastEventAt: t(10), occurredAt: t(5) }),
    ).toBe(false);
    expect(
      shouldApplyShipmentEvent({ current: "BOOKED", incoming: "IN_TRANSIT", lastEventAt: t(10), occurredAt: t(5) }),
    ).toBe(true);
    expect(
      shouldApplyShipmentEvent({
        current: "DELIVERED",
        incoming: "OUT_FOR_DELIVERY",
        lastEventAt: t(10),
        occurredAt: t(20),
      }),
    ).toBe(false);
    expect(
      shouldApplyShipmentEvent({
        current: "DELIVERY_FAILED",
        incoming: "OUT_FOR_DELIVERY",
        lastEventAt: t(10),
        occurredAt: t(20),
      }),
    ).toBe(true);
    expect(
      shouldApplyShipmentEvent({
        current: "OUT_FOR_DELIVERY",
        incoming: "DELIVERY_FAILED",
        lastEventAt: t(20),
        occurredAt: t(10),
      }),
    ).toBe(false);
    expect(
      shouldApplyShipmentEvent({
        current: "RTO_IN_TRANSIT",
        incoming: "IN_TRANSIT",
        lastEventAt: t(10),
        occurredAt: t(20),
      }),
    ).toBe(false);
    expect(
      shouldApplyShipmentEvent({ current: "IN_TRANSIT", incoming: "CANCELLED", lastEventAt: t(10), occurredAt: t(20) }),
    ).toBe(false);
    expect(
      shouldApplyShipmentEvent({ current: "BOOKED", incoming: "CANCELLED", lastEventAt: t(10), occurredAt: t(20) }),
    ).toBe(true);
  });
});
