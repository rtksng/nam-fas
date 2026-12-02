import { describe, expect, it } from "vitest";

import { cancelMyOrderSchema, myOrdersQuerySchema } from "@/modules/checkout/checkout.schemas";
import { renderCustomerEmail, sampleEmailInput } from "@/modules/notifications/notifications.templates";
import {
  parseRequestItems,
  RETURN_REQUEST_REASON_LABELS,
  RETURN_REQUEST_REASONS,
  returnableUnits,
  returnWindowEnd,
} from "@/modules/return-requests/return-requests.rules";
import {
  declineReturnRequestSchema,
  returnRequestInputSchema,
} from "@/modules/return-requests/return-requests.schemas";
import type { SecurityAlert } from "@/modules/security-alerts/security-alerts.types";

/** "My orders" rules (storefront step 7). */

const SHOP = {
  name: "Silk Corner",
  logoUrl: null,
  email: "hello@silkcorner.in",
  phone: "+91 98111 11111",
  whatsapp: null,
  address: "12 Silk Street, Bengaluru",
};

describe("return requests", () => {
  it("keep only well-formed items", () => {
    expect(
      parseRequestItems([
        { orderItemId: "a", quantity: 2 },
        { orderItemId: "b", quantity: 0 },
        { orderItemId: 3, quantity: 1 },
        "nonsense",
      ]),
    ).toEqual([{ orderItemId: "a", quantity: 2 }]);
    expect(parseRequestItems(null)).toEqual([]);
  });

  it("can be asked for until the window after delivery ends", () => {
    const delivered = new Date("2026-11-20T10:00:00Z");
    expect(returnWindowEnd(delivered, 3)?.toISOString()).toBe("2026-11-23T10:00:00.000Z");
    expect(returnWindowEnd(null, 3)).toBeNull();
    expect(returnWindowEnd(delivered, 0)).toBeNull();
  });

  it("never count units already in a return", () => {
    const left = returnableUnits([
      { orderItemId: "a", ordered: 2, inReturns: 1 },
      { orderItemId: "b", ordered: 1, inReturns: 3 },
    ]);
    expect(left.get("a")).toBe(1);
    expect(left.get("b")).toBe(0);
  });

  it("need a reason, at least one item each once, and short details", () => {
    const item = { orderItemId: "019a0000-0000-7000-8000-000000000001", quantity: 1 };
    expect(returnRequestInputSchema.safeParse({ reason: "DAMAGED", items: [item] }).success).toBe(true);
    expect(returnRequestInputSchema.safeParse({ reason: "BORED", items: [item] }).success).toBe(false);
    expect(returnRequestInputSchema.safeParse({ reason: "DAMAGED", items: [] }).success).toBe(false);
    expect(returnRequestInputSchema.safeParse({ reason: "DAMAGED", items: [item, item] }).success).toBe(false);
    expect(
      returnRequestInputSchema.safeParse({ reason: "OTHER", details: "x".repeat(1001), items: [item] }).success,
    ).toBe(false);
    expect(declineReturnRequestSchema.safeParse({ reason: "  " }).success).toBe(false);
    for (const reason of RETURN_REQUEST_REASONS) expect(RETURN_REQUEST_REASON_LABELS[reason].length).toBeGreaterThan(5);
  });
});

describe("my orders input", () => {
  it("takes an optional cancellation reason and a page", () => {
    expect(cancelMyOrderSchema.parse({}).reason).toBeUndefined();
    expect(cancelMyOrderSchema.safeParse({ reason: "x".repeat(301) }).success).toBe(false);
    expect(myOrdersQuerySchema.parse({}).page).toBe(1);
    expect(myOrdersQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});

describe("the emails", () => {
  it("tell a customer why their return request was declined", () => {
    const input = sampleEmailInput("RETURN_DECLINED", SHOP, "Asia/Kolkata", new Date("2026-11-29T06:00:00Z"));
    input.returnInfo = { items: [{ name: "Kanjivaram Silk", quantity: 1 }], note: "The saree was worn." };
    const email = renderCustomerEmail(input);
    expect(email.subject).toMatch(/^About your return request for order /);
    expect(email.text).toContain("The saree was worn.");
    expect(email.text).toContain("Kanjivaram Silk × 1");
  });

  it("tell the owner about a cancellation, a return request and a failed automatic invoice", () => {
    const base: SecurityAlert = {
      kind: "ORDER_CANCELLED_BY_CUSTOMER",
      at: "2026-11-29T06:00:00.000Z",
      ip: null,
      device: null,
      method: null,
      recoveryCodesLeft: null,
      where: null,
      orderNumber: "ORD-2026-00042",
      amount: 160_000,
      problem: null,
      detail: null,
      day: null,
      count: null,
      lines: null,
    };
    const render = (securityAlert: SecurityAlert) =>
      renderCustomerEmail({ type: "SECURITY_ALERT", shop: SHOP, timeZone: "Asia/Kolkata", order: null, securityAlert });
    const cancelled = render(base);
    expect(cancelled.subject).toContain("order ORD-2026-00042 was cancelled by the customer");
    expect(cancelled.text).toContain("₹1,600.00 is being refunded through Razorpay automatically");
    const asked = render({
      ...base,
      kind: "RETURN_REQUESTED_BY_CUSTOMER",
      amount: null,
      lines: ["Reason: Damaged or defective", "Kanjivaram Silk × 1"],
    });
    expect(asked.subject).toContain("asked to return items from order ORD-2026-00042");
    expect(asked.text).toContain("Reason: Damaged or defective");
    const invoice = render({ ...base, kind: "AUTO_INVOICE_FAILED", amount: null, detail: "The GSTIN is missing." });
    expect(invoice.subject).toContain("the invoice for order ORD-2026-00042 could not be issued");
    expect(invoice.text).toContain("The GSTIN is missing.");
  });
});
