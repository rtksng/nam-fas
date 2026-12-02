import { describe, expect, it } from "vitest";

import {
  addressToFormValues,
  buildOrderUpdatePayload,
  codOverCollection,
  collapseQueryKeys,
  isNotFoundError,
  isUuidLike,
  lineDiscounts,
  marginSummary,
  planStatusActions,
  plural,
  recordPaymentBlockedReason,
  sameAddress,
  statusActionCopy,
  statusChangePayload,
  stockShortagesFromError,
  totalUnits,
  type OrderEditFormValues,
  type StatusCopyOrder,
} from "@/app/(admin)/admin/orders/[id]/_components/order-detail-rules";
import { ApiError } from "@/lib/http/client";
import { orderRelatedKeys, queryKeys } from "@/lib/query-keys";
import { allowedManualTransitions } from "@/modules/orders/order-workflow.rules";
import { orderStatusChangeSchema, updateOrderSchema } from "@/modules/orders/orders.schemas";
import type { OrderItemDto } from "@/modules/orders/orders.types";

function item(overrides: Partial<OrderItemDto> = {}): OrderItemDto {
  return {
    id: "item-1",
    productId: "product-1",
    variantId: "variant-1",
    productName: "Kanjivaram Silk",
    variantName: null,
    sku: "KS-1",
    hsnCode: "5007",
    quantity: 2,
    unitMrp: 300_000,
    unitPrice: 250_000,
    unitDiscount: 0,
    unitFinalPrice: 250_000,
    unitCost: 140_000,
    lineSubtotal: 500_000,
    orderDiscountShare: 0,
    lineTotal: 500_000,
    taxRateBps: 0,
    taxableValue: 500_000,
    taxAmount: 0,
    returnedQuantity: 0,
    pendingReturnQuantity: 0,
    returnableQuantity: 2,
    ...overrides,
  };
}

function copyOrder(overrides: Partial<StatusCopyOrder> = {}): StatusCopyOrder {
  return {
    orderNumber: "ORD-2026-00012",
    status: "CONFIRMED",
    items: [item(), item({ id: "item-2", quantity: 1 })],
    paymentSummary: {
      grandTotal: 750_000,
      amountPaid: 0,
      amountRefunded: 0,
      netPaid: 0,
      balanceDue: 750_000,
      paymentStatus: "UNPAID",
      hasFailedAttempt: false,
    },
    invoice: null,
    ...overrides,
  };
}

describe("planStatusActions", () => {
  it("puts confirm and pack in the header and the rest in the menu", () => {
    expect(planStatusActions("PENDING", ["CONFIRMED", "CANCELLED"])).toEqual({
      primary: ["CONFIRMED"],
      menu: ["CANCELLED"],
    });
    expect(planStatusActions("CONFIRMED", ["PACKED", "SHIPPED", "DELIVERED", "CANCELLED"])).toEqual({
      primary: ["PACKED"],
      menu: ["SHIPPED", "DELIVERED", "CANCELLED"],
    });
    expect(planStatusActions("PACKED", ["SHIPPED", "DELIVERED", "CANCELLED"])).toEqual({
      primary: [],
      menu: ["SHIPPED", "DELIVERED", "CANCELLED"],
    });
  });

  it("makes 'delivered' the next step only for orders shipped without a tracked shipment", () => {
    expect(planStatusActions("SHIPPED", ["DELIVERED"])).toEqual({ primary: ["DELIVERED"], menu: [] });
  });

  it("offers nothing the server does not allow", () => {
    // An active shipment controls SHIPPED/DELIVERED/CANCELLED (server rule).
    const allowed = allowedManualTransitions("CONFIRMED", { hasActiveShipment: true });
    expect(planStatusActions("CONFIRMED", allowed)).toEqual({ primary: ["PACKED"], menu: [] });
    expect(planStatusActions("DELIVERED", [])).toEqual({ primary: [], menu: [] });
    expect(planStatusActions("CANCELLED", [])).toEqual({ primary: [], menu: [] });
  });
});

describe("statusActionCopy", () => {
  it("explains that confirming reserves stock", () => {
    const copy = statusActionCopy("CONFIRMED", copyOrder({ status: "PENDING" }));
    expect(copy.label).toBe("Confirm order");
    expect(copy.consequences[0]).toBe("3 units will be reserved across 2 items.");
    expect(copy.input.kind).toBe("note");
    expect(copy.destructive).toBe(false);
  });

  it("explains releasing reserved stock, payments and the invoice when cancelling", () => {
    const copy = statusActionCopy(
      "CANCELLED",
      copyOrder({
        paymentSummary: { ...copyOrder().paymentSummary, amountPaid: 100_000, netPaid: 100_000 },
        invoice: { id: "inv-1", invoiceNumber: "INV/2627/00007", issuedAt: "2026-11-26T10:00:00.000Z" },
      }),
    );
    expect(copy.destructive).toBe(true);
    expect(copy.input).toMatchObject({ kind: "reason" });
    expect(copy.cancelLabel).toBe("Keep order");
    expect(copy.consequences.join(" ")).toContain("3 units reserved for this order will be released");
    expect(copy.consequences.join(" ")).toContain("₹1,000.00 has been paid");
    expect(copy.consequences.join(" ")).toContain("Invoice INV/2627/00007 will be cancelled with the order");
    expect(copy.success).toContain("Reserved stock was released");
  });

  it("does not mention releasing stock for a pending order", () => {
    const copy = statusActionCopy("CANCELLED", copyOrder({ status: "PENDING" }));
    expect(copy.consequences[0]).toContain("No stock has been reserved");
    expect(copy.success).not.toContain("released");
  });

  it("describes in-person delivery (stock deducted) differently from delivering a shipped order", () => {
    const inPerson = statusActionCopy("DELIVERED", copyOrder({ status: "PACKED" }));
    expect(inPerson.label).toBe("Mark as delivered (handed over in person)");
    expect(inPerson.consequences[0]).toBe("3 units will be deducted from your stock.");
    expect(inPerson.consequences.join(" ")).toContain("₹7,500.00 is still due");

    const shipped = statusActionCopy(
      "DELIVERED",
      copyOrder({ status: "SHIPPED", paymentSummary: { ...copyOrder().paymentSummary, balanceDue: 0 } }),
    );
    expect(shipped.label).toBe("Mark as delivered");
    expect(shipped.consequences).toEqual(["The order will be completed."]);
  });

  it("warns that shipping without a shipment deducts stock", () => {
    const copy = statusActionCopy("SHIPPED", copyOrder());
    expect(copy.consequences[0]).toBe("3 units will be deducted from your stock.");
    expect(copy.description).toContain("Create shipment");
  });
});

describe("statusChangePayload", () => {
  it("sends the reason for cancellations and an optional note otherwise", () => {
    expect(statusChangePayload("CANCELLED", "  Customer changed mind ")).toEqual({
      status: "CANCELLED",
      reason: "Customer changed mind",
    });
    expect(statusChangePayload("PACKED", "  ")).toEqual({ status: "PACKED" });
    expect(statusChangePayload("PACKED", "Packed by Meena")).toEqual({ status: "PACKED", note: "Packed by Meena" });
  });

  it("produces bodies the API accepts", () => {
    expect(orderStatusChangeSchema.safeParse(statusChangePayload("CANCELLED", "Out of stock")).success).toBe(true);
    expect(orderStatusChangeSchema.safeParse(statusChangePayload("CONFIRMED", "")).success).toBe(true);
    expect(orderStatusChangeSchema.safeParse(statusChangePayload("CANCELLED", "no")).success).toBe(false);
  });
});

describe("stockShortagesFromError", () => {
  it("lists the items that are short from a 409 INSUFFICIENT_STOCK", () => {
    const error = new ApiError({
      status: 409,
      code: "INSUFFICIENT_STOCK",
      message: "Not enough stock for Kanjivaram Silk: requested 2, available 1.",
      details: {
        shortages: [
          { variantId: "v1", sku: "KS-1", name: "Kanjivaram Silk", requested: 2, available: 1 },
          { variantId: "v2", sku: "BN-2", requested: 3, available: 0 },
          { variantId: "v3", name: "Broken entry" },
        ],
      },
    });
    expect(stockShortagesFromError(error)).toEqual([
      { key: "v1", name: "Kanjivaram Silk", sku: "KS-1", requested: 2, available: 1 },
      { key: "v2", name: "BN-2", sku: "BN-2", requested: 3, available: 0 },
    ]);
  });

  it("ignores every other error", () => {
    expect(stockShortagesFromError(new ApiError({ status: 409, code: "CONFLICT", message: "x" }))).toEqual([]);
    expect(stockShortagesFromError(new Error("boom"))).toEqual([]);
    expect(stockShortagesFromError(new ApiError({ status: 409, code: "INSUFFICIENT_STOCK", message: "x" }))).toEqual(
      [],
    );
  });
});

describe("ids and not-found errors", () => {
  it("recognises UUID-shaped order ids (v4 and v7)", () => {
    expect(isUuidLike("01a2174f-117d-7638-9875-be66d634f16e")).toBe(true);
    expect(isUuidLike("3F2504E0-4F89-41D3-9A0C-0305E82C3301")).toBe(true);
    expect(isUuidLike("not-an-id")).toBe(false);
    expect(isUuidLike("01a2174f-117d-7638-9875-be66d634f16e-extra")).toBe(false);
  });

  it("treats 404 and malformed-id validation errors as not found", () => {
    expect(isNotFoundError(new ApiError({ status: 404, code: "NOT_FOUND", message: "Order not found." }))).toBe(true);
    expect(isNotFoundError(new ApiError({ status: 400, code: "VALIDATION_ERROR", message: "Invalid id." }))).toBe(true);
    expect(isNotFoundError(new ApiError({ status: 500, code: "INTERNAL_ERROR", message: "x" }))).toBe(false);
    expect(isNotFoundError(new ApiError({ status: 0, code: "NETWORK_ERROR", message: "x" }))).toBe(false);
  });
});

describe("totals helpers", () => {
  it("computes the internal margin on net sales (after discount and included GST)", () => {
    expect(
      marginSummary({ itemsSubtotal: 1_000_000, orderDiscountAmount: 100_000, taxTotal: 42_857, totalCost: 500_000 }),
    ).toEqual({
      cost: 500_000,
      margin: 357_143,
      percent: 41.7,
    });
    expect(marginSummary({ itemsSubtotal: 0, orderDiscountAmount: 0, taxTotal: 0, totalCost: 0 }).percent).toBeNull();
  });

  it("splits line discounts into product discount and order-discount share", () => {
    expect(lineDiscounts({ unitDiscount: 25_000, quantity: 2, orderDiscountShare: 10_000 })).toEqual({
      productDiscountTotal: 50_000,
      orderDiscountShare: 10_000,
    });
  });

  it("counts units and pluralises", () => {
    expect(totalUnits([{ quantity: 2 }, { quantity: 1 }])).toBe(3);
    expect(plural(1, "unit")).toBe("1 unit");
    expect(plural(2, "unit")).toBe("2 units");
    expect(plural(2, "return is", "returns are")).toBe("2 returns are");
  });
});

describe("order edit payload", () => {
  const shipping = addressToFormValues({
    name: "Priya Sharma",
    phone: "+919876543210",
    line1: "12 MG Road",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560038",
    country: "India",
  });
  const values: OrderEditFormValues = {
    shippingAddress: shipping,
    billingSameAsShipping: true,
    billingAddress: addressToFormValues(null),
    customerNotes: "  Gift wrap please ",
    internalNotes: "   ",
  };

  it("fills optional address lines with empty strings for the form", () => {
    expect(shipping.line2).toBe("");
    expect(shipping.landmark).toBe("");
    expect(addressToFormValues(null).country).toBe("India");
  });

  it("sends addresses and notes after confirmation; same billing = null; empty notes clear", () => {
    const payload = buildOrderUpdatePayload(values, { addresses: true, internalNotes: true });
    expect(payload).toEqual({
      shippingAddress: {
        name: "Priya Sharma",
        phone: "+919876543210",
        line1: "12 MG Road",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560038",
        country: "India",
      },
      billingAddress: null,
      customerNotes: "Gift wrap please",
      internalNotes: null,
    });
    expect(updateOrderSchema.safeParse(payload).success).toBe(true);
  });

  it("sends a separate billing address when it differs", () => {
    const payload = buildOrderUpdatePayload(
      {
        ...values,
        billingSameAsShipping: false,
        billingAddress: { ...shipping, line1: "4 Park Street", line2: "Flat 2" },
      },
      { addresses: true, internalNotes: true },
    );
    expect(payload.billingAddress).toMatchObject({ line1: "4 Park Street", line2: "Flat 2" });
  });

  it("keeps 'same as shipping' when the billing fields are an unchanged copy", () => {
    const copy = { ...shipping, city: " bengaluru ", line2: "  " };
    expect(sameAddress(copy, shipping)).toBe(true);
    expect(sameAddress({ ...shipping, pincode: "560001" }, shipping)).toBe(false);
    const payload = buildOrderUpdatePayload(
      { ...values, billingSameAsShipping: false, billingAddress: copy },
      { addresses: true, internalNotes: true },
    );
    expect(payload.billingAddress).toBeNull();
  });

  it("only sends internal notes once the order has been handed over", () => {
    const payload = buildOrderUpdatePayload(
      { ...values, internalNotes: " Called the customer " },
      { addresses: false, internalNotes: true },
    );
    expect(payload).toEqual({ internalNotes: "Called the customer" });
    expect(updateOrderSchema.safeParse(payload).success).toBe(true);
  });
});

describe("recordPaymentBlockedReason", () => {
  it("explains why a payment cannot be recorded", () => {
    expect(recordPaymentBlockedReason("CONFIRMED", 10_000)).toBeNull();
    expect(recordPaymentBlockedReason("PENDING", 10_000)).toBeNull();
    expect(recordPaymentBlockedReason("DELIVERED", 0)).toBe("Nothing is due — this order is fully paid.");
    expect(recordPaymentBlockedReason("CANCELLED", 0)).toContain("cancelled order");
    expect(recordPaymentBlockedReason("RETURNED", 0)).toContain("returned order");
    // An open payment link could be paid as well, so a payment made another way waits until it is cancelled.
    expect(recordPaymentBlockedReason("PENDING", 10_000, true)).toContain("cancel the link first");
    expect(recordPaymentBlockedReason("PENDING", 0, true)).toBe("Nothing is due — this order is fully paid.");
  });
});

describe("codOverCollection", () => {
  const shipment = (status: string, codAmount: number) => ({
    id: "s1",
    status: status as "BOOKED",
    provider: "MANUAL" as const,
    courierName: "DTDC",
    awbNumber: null,
    trackingUrl: null,
    codAmount,
  });

  it("warns when an advance after booking leaves the courier collecting more than is due", () => {
    const order = { paymentMode: "COD" as const, activeShipment: shipment("IN_TRANSIT", 300_000) };
    // ₹3,000 due, the courier collects ₹3,000; a ₹1,000 advance leaves ₹2,000 due: ₹1,000 too much.
    expect(codOverCollection(order, 300_000, 100_000)).toEqual({
      courierCollects: 300_000,
      dueAfter: 200_000,
      overCollection: 100_000,
    });
    // Nothing typed yet, or a failed try: nothing to warn about.
    expect(codOverCollection(order, 300_000, 0).overCollection).toBe(0);
    expect(codOverCollection(order, 300_000, Number.NaN).overCollection).toBe(0);
  });

  it("stays quiet without a COD shipment still on its way", () => {
    expect(codOverCollection({ paymentMode: "COD", activeShipment: null }, 300_000, 100_000).overCollection).toBe(0);
    for (const status of ["DELIVERED", "RTO_INITIATED", "CANCELLED"]) {
      const order = { paymentMode: "COD" as const, activeShipment: shipment(status, 300_000) };
      expect(codOverCollection(order, 300_000, 100_000).overCollection, status).toBe(0);
    }
    const prepaid = { paymentMode: "PREPAID" as const, activeShipment: shipment("BOOKED", 0) };
    expect(codOverCollection(prepaid, 300_000, 100_000).overCollection).toBe(0);
  });
});

describe("collapseQueryKeys", () => {
  it("drops keys covered by a shorter prefix so nothing refetches twice", () => {
    const keys = collapseQueryKeys([...orderRelatedKeys("o1"), ["payments"], queryKeys.customers.all()]);
    expect(keys).toEqual([
      ["orders"],
      ["shipping", "order", "o1"],
      ["invoices", "order", "o1"],
      ["return-requests", "order", "o1"],
      ["inventory"],
      ["emails", "list"],
      ["dashboard"],
      ["payments"],
      ["customers"],
    ]);
  });

  it("keeps unrelated keys and replaces longer keys by a later prefix", () => {
    expect(collapseQueryKeys([["a", 1], ["a", 2], ["a"], ["b"]])).toEqual([["a"], ["b"]]);
  });
});
