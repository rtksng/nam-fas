import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { verifyCheckoutSignature } from "@/lib/payments/razorpay";
import { codRefusal, NOTHING_ORDERED, nothingWasOrdered, unpaidLimitRefusal } from "@/modules/checkout/checkout.rules";
import { placeOrderSchema, verifyPaymentSchema } from "@/modules/checkout/checkout.schemas";
import { allowedManualTransitions, phoneCheckMessage } from "@/modules/orders/order-workflow.rules";
import {
  canTransition,
  holdsReservation,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  orderEditability,
} from "@/modules/orders/orders.rules";

/** Website checkout rules (storefront step 6). */

describe("the order status machine with online payment", () => {
  it("lets a website order wait for its payment, then only be paid or cancelled", () => {
    expect(canTransition("PENDING", "AWAITING_PAYMENT")).toBe(true);
    expect(ORDER_TRANSITIONS.AWAITING_PAYMENT).toEqual(["CONFIRMED", "CANCELLED"]);
    for (const status of ORDER_STATUSES) {
      if (status !== "PENDING") expect(canTransition(status, "AWAITING_PAYMENT"), status).toBe(false);
    }
  });

  it("holds the stock while waiting, and keeps the amount fixed", () => {
    expect(holdsReservation("AWAITING_PAYMENT")).toBe(true);
    expect(orderEditability("AWAITING_PAYMENT")).toEqual({ items: false, addresses: true, internalNotes: true });
  });

  it("offers the admin only a cancellation: the customer's payment confirms it", () => {
    expect(allowedManualTransitions("AWAITING_PAYMENT", { hasActiveShipment: false })).toEqual(["CANCELLED"]);
  });

  it("words the phone check with the customer's name and number", () => {
    expect(phoneCheckMessage("SS-2026-0042", "Asha Rao", "+919876543210")).toMatch(
      /^Call Asha Rao on \+919876543210 to check cash on delivery order SS-2026-0042 first/,
    );
  });
});

describe("cash on delivery on the website", () => {
  const base = { codEnabled: true, total: 313_900, maxTotal: 1_000_000, openCodOrders: 0, maxOpenOrders: 2 };

  it("is allowed within the shop rules", () => {
    expect(codRefusal(base)).toBeNull();
    expect(codRefusal({ ...base, total: 1_000_000 })).toBeNull();
    expect(codRefusal({ ...base, openCodOrders: 1 })).toBeNull();
  });

  it("is refused when switched off, over the total, or with too many open COD orders", () => {
    expect(codRefusal({ ...base, codEnabled: false })).toMatch(/not offered/);
    expect(codRefusal({ ...base, total: 1_000_001 })).toMatch(/orders up to ₹10,000/);
    expect(codRefusal({ ...base, openCodOrders: 2 })).toMatch(/already have 2 cash on delivery orders/);
    expect(codRefusal({ ...base, openCodOrders: 1, maxOpenOrders: 1 })).toMatch(
      /already have a cash on delivery order/,
    );
  });
});

describe("unpaid online orders", () => {
  it("are limited per customer", () => {
    expect(unpaidLimitRefusal(1, 2, 30)).toBeNull();
    expect(unpaidLimitRefusal(2, 2, 30)).toMatch(/2 orders waiting for payment.*after 30 minutes/);
    expect(unpaidLimitRefusal(1, 1, 30)).toMatch(/an order waiting for payment/);
  });
});

describe("checkout input", () => {
  const order = {
    items: [{ variantId: "019a0000-0000-7000-8000-000000000001", quantity: 1 }],
    addressId: "019a0000-0000-7000-8000-000000000002",
    paymentMode: "COD",
  };

  it("takes the items, a saved address and the payment mode; notes are optional", () => {
    expect(placeOrderSchema.parse({ ...order, customerNotes: "  " }).customerNotes).toBeUndefined();
    expect(placeOrderSchema.safeParse({ ...order, paymentMode: "CARD" }).success).toBe(false);
    expect(
      placeOrderSchema.safeParse({ ...order, items: [order.items[0], order.items[0]] }).success,
      "the same item twice",
    ).toBe(false);
    expect(placeOrderSchema.safeParse({ ...order, items: [{ ...order.items[0], quantity: 11 }] }).success).toBe(false);
  });

  it("takes only Razorpay-shaped ids and a 64-hex signature back from Checkout", () => {
    const good = {
      razorpayOrderId: "order_Abc123",
      razorpayPaymentId: "pay_Xyz789",
      razorpaySignature: "a".repeat(64),
    };
    expect(verifyPaymentSchema.safeParse(good).success).toBe(true);
    expect(verifyPaymentSchema.safeParse({ ...good, razorpayOrderId: "plink_Abc" }).success).toBe(false);
    expect(verifyPaymentSchema.safeParse({ ...good, razorpaySignature: "a".repeat(63) }).success).toBe(false);
  });
});

describe("Razorpay Checkout's signature", () => {
  const secret = "checkout-key-secret";
  const sign = (orderId: string, paymentId: string, key = secret) =>
    createHmac("sha256", key).update(`${orderId}|${paymentId}`).digest("hex");

  it("is the HMAC-SHA256 of 'order|payment' with the key secret", () => {
    const signature = sign("order_A1", "pay_B2");
    expect(verifyCheckoutSignature("order_A1", "pay_B2", signature, secret)).toBe(true);
    expect(verifyCheckoutSignature("order_A1", "pay_B2", signature.toUpperCase(), secret)).toBe(true);
  });

  it("refuses another order, another payment, another secret and anything but 64 hex digits", () => {
    const signature = sign("order_A1", "pay_B2");
    expect(verifyCheckoutSignature("order_Other", "pay_B2", signature, secret)).toBe(false);
    expect(verifyCheckoutSignature("order_A1", "pay_Other", signature, secret)).toBe(false);
    expect(verifyCheckoutSignature("order_A1", "pay_B2", sign("order_A1", "pay_B2", "other"), secret)).toBe(false);
    expect(verifyCheckoutSignature("order_A1", "pay_B2", signature.slice(0, 63), secret)).toBe(false);
    expect(verifyCheckoutSignature("order_A1", "pay_B2", null, secret)).toBe(false);
    expect(verifyCheckoutSignature("", "pay_B2", signature, secret)).toBe(false);
  });
});

describe("trying an order again", () => {
  it("starts afresh only when the answer says for certain that nothing was ordered", () => {
    expect(nothingWasOrdered(NOTHING_ORDERED)).toBe(true);
    expect(nothingWasOrdered({ items: [{ problem: "SOLD_OUT" }], ...NOTHING_ORDERED })).toBe(true);
    // No answer, "taking longer", or a failure without the mark: keep the key (one order, never two).
    for (const details of [undefined, null, {}, { orderPlaced: true }, { orderPlaced: "false" }, [false]]) {
      expect(nothingWasOrdered(details), JSON.stringify(details)).toBe(false);
    }
  });
});
