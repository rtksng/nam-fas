import { describe, expect, it } from "vitest";

import {
  amountInWords,
  buildInvoiceSnapshot,
  type BuildInvoiceSnapshotInput,
  canIssueInvoice,
  canPrintPackingSlip,
  describeInvoiceItem,
  determineSupplyType,
  formatInvoiceNumber,
  INVOICE_NUMBER_MAX_LENGTH,
  invoiceBlockedReason,
  invoiceNumberingPeriod,
  invoicePdfFilename,
  InvoiceRuleError,
  invoiceSequenceKey,
  type InvoiceSnapshot,
  type InvoiceSourceOrder,
  numberToIndianWords,
  packingSlipBlockedReason,
  packingSlipFilename,
  parseInvoiceSnapshot,
  placeOfSupplyOf,
  PRICES_INCLUDE_GST_NOTE,
  splitGst,
} from "@/modules/invoices/invoices.rules";
import {
  cancelInvoiceSchema,
  invoicePdfQuerySchema,
  issueInvoiceSchema,
  listInvoicesQuerySchema,
} from "@/modules/invoices/invoices.schemas";
import { computeOrderTotals, type OrderDiscountKind, ORDER_STATUSES } from "@/modules/orders/orders.rules";

const TZ = "Asia/Kolkata";

const BENGALURU = {
  name: "Priya Sharma",
  phone: "+919876543210",
  line1: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
  country: "India",
};
const MUMBAI = {
  ...BENGALURU,
  name: "Meera Iyer",
  line1: "4 Marine Drive",
  city: "Mumbai",
  state: "Maharashtra",
  pincode: "400002",
};

const SELLER = {
  shopName: "Lakshmi Silks",
  address: { line1: "1 Silk Street", city: "Bengaluru", state: "Karnataka", pincode: "560002", country: "India" },
  phone: "+919800000000",
  email: "hello@lakshmisilks.example",
  gstin: "29ABCDE1234F1Z5",
  state: "Karnataka",
};

interface LineSpec {
  price: number;
  quantity?: number;
  rateBps?: number;
  name?: string;
  variant?: string | null;
}

/** An order snapshot computed exactly like the orders module does (server-side totals). */
function orderOf(
  lines: LineSpec[],
  options: {
    gst?: boolean;
    discount?: { type: OrderDiscountKind; value: number };
    shipping?: number;
    codFee?: number;
    shippingAddress?: InvoiceSourceOrder["shippingAddress"];
    billingAddress?: InvoiceSourceOrder["billingAddress"];
  } = {},
): InvoiceSourceOrder {
  const gst = options.gst ?? true;
  const totals = computeOrderTotals({
    lines: lines.map((line, index) => ({
      key: `variant-${index}`,
      quantity: line.quantity ?? 1,
      unitMrp: line.price,
      unitPrice: line.price,
      unitDiscount: 0,
      unitCost: Math.floor(line.price / 2),
      taxRateBps: line.rateBps ?? 500,
    })),
    orderDiscount: options.discount ?? { type: "NONE", value: 0 },
    shippingCharge: options.shipping ?? 0,
    codFee: options.codFee ?? 0,
    gstApplicable: gst,
  });
  return {
    orderNumber: "ORD-2026-00042",
    placedAt: new Date("2026-11-25T20:00:00Z"), // 26 Nov 2026, 01:30 in India
    customerName: "Priya Sharma",
    customerPhone: "+919876543210",
    customerEmail: "priya@example.com",
    shippingAddress: options.shippingAddress ?? BENGALURU,
    billingAddress: options.billingAddress ?? null,
    gstApplicable: gst,
    itemsSubtotal: totals.itemsSubtotal,
    orderDiscountAmount: totals.orderDiscountAmount,
    shippingCharge: totals.shippingCharge,
    codFee: totals.codFee,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    items: totals.lines.map((line, index) => ({
      productName: lines[index]?.name ?? `Silk Saree ${index + 1}`,
      variantName: lines[index]?.variant ?? null,
      sku: `SKU-${index + 1}`,
      hsnCode: "5007",
      quantity: line.quantity,
      unitFinalPrice: line.unitFinalPrice,
      orderDiscountShare: line.orderDiscountShare,
      lineTotal: line.lineTotal,
      taxRateBps: line.taxRateBps,
      taxableValue: line.taxableValue,
      taxAmount: line.taxAmount,
    })),
  };
}

function build(order: InvoiceSourceOrder, overrides: Partial<BuildInvoiceSnapshotInput> = {}): InvoiceSnapshot {
  return buildInvoiceSnapshot({
    invoiceNumber: "INV/2627/00001",
    issuedAt: new Date("2026-11-26T06:30:00Z"),
    timeZone: TZ,
    order,
    seller: SELLER,
    ...overrides,
  });
}

/** The three equations enforced by the invoices_amounts_chk CHECK constraint. */
function expectDbTotalsInvariants(snapshot: InvoiceSnapshot) {
  const t = snapshot.totals;
  expect(t.grandTotal).toBe(t.itemsSubtotal - t.discountTotal + t.shippingCharge + t.codFee);
  expect(t.taxableTotal + t.taxTotal).toBe(t.itemsSubtotal - t.discountTotal);
  expect(t.cgstTotal + t.sgstTotal + t.igstTotal).toBe(t.taxTotal);
  for (const value of Object.values(t)) expect(value).toBeGreaterThanOrEqual(0);
  const sum = (pick: (line: InvoiceSnapshot["lines"][number]) => number) =>
    snapshot.lines.reduce((total, line) => total + pick(line), 0);
  expect(sum((line) => line.total)).toBe(t.itemsSubtotal - t.discountTotal);
  expect(sum((line) => line.taxableValue)).toBe(t.taxableTotal);
  expect(sum((line) => line.cgst)).toBe(t.cgstTotal);
  expect(sum((line) => line.sgst)).toBe(t.sgstTotal);
  expect(sum((line) => line.igst)).toBe(t.igstTotal);
  for (const line of snapshot.lines) {
    expect(line.taxableValue + line.taxAmount).toBe(line.total);
    expect(line.cgst + line.sgst + line.igst).toBe(line.taxAmount);
    expect(line.unitPrice * line.quantity - line.discount).toBe(line.total);
  }
}

describe("invoice snapshot: GST split", () => {
  it("splits GST into CGST + SGST for a delivery inside the seller's state", () => {
    const snapshot = build(
      orderOf([{ price: 149_900, quantity: 2, rateBps: 1200, name: "Kanjivaram Silk", variant: "Red" }]),
    );

    expect(snapshot.gstApplicable).toBe(true);
    expect(snapshot.title).toBe("TAX INVOICE");
    expect(snapshot.supplyType).toBe("INTRA_STATE");
    expect(snapshot.placeOfSupply).toBe("Karnataka");
    expect(snapshot.placeOfSupplyStateCode).toBe("29");
    expect(snapshot.seller).toMatchObject({ state: "Karnataka", stateCode: "29", gstin: "29ABCDE1234F1Z5" });
    // 2 × ₹1,499 = ₹2,998 incl. 12% GST → tax = round(299800 × 1200 / 11200) = 32121 (odd)
    expect(snapshot.lines).toEqual([
      {
        description: "Kanjivaram Silk - Red",
        sku: "SKU-1",
        hsnCode: "5007",
        quantity: 2,
        unitPrice: 149_900,
        discount: 0,
        taxableValue: 267_679,
        taxRateBps: 1200,
        cgst: 16_060,
        sgst: 16_061,
        igst: 0,
        taxAmount: 32_121,
        total: 299_800,
      },
    ]);
    expect(snapshot.totals).toEqual({
      itemsSubtotal: 299_800,
      discountTotal: 0,
      shippingCharge: 0,
      codFee: 0,
      taxableTotal: 267_679,
      cgstTotal: 16_060,
      sgstTotal: 16_061,
      igstTotal: 0,
      taxTotal: 32_121,
      grandTotal: 299_800,
    });
    expect(snapshot.notes).toEqual([PRICES_INCLUDE_GST_NOTE]);
    expectDbTotalsInvariants(snapshot);
  });

  it("gives the odd paisa to SGST (cgst = floor(tax / 2)) on every line", () => {
    // ₹1,050.21 at 5% → tax = 105021 × 500 / 10500 = 5001 exactly.
    const snapshot = build(orderOf([{ price: 105_021 }, { price: 105_000 }, { price: 1, rateBps: 1200 }]));
    expect(snapshot.lines.map((line) => [line.taxAmount, line.cgst, line.sgst])).toEqual([
      [5001, 2500, 2501],
      [5000, 2500, 2500],
      [0, 0, 0],
    ]);
    expect(snapshot.totals).toMatchObject({ cgstTotal: 5000, sgstTotal: 5001, igstTotal: 0, taxTotal: 10_001 });
    expectDbTotalsInvariants(snapshot);
  });

  it("charges IGST when the goods are delivered to another state (place of supply = shipping state)", () => {
    const snapshot = build(
      orderOf([{ price: 105_021 }, { price: 249_900, quantity: 3, rateBps: 1200 }], {
        shippingAddress: MUMBAI,
        // The billing address in Karnataka does not decide the place of supply.
        billingAddress: { ...BENGALURU, name: "Meera Iyer" },
      }),
    );
    expect(snapshot.supplyType).toBe("INTER_STATE");
    expect(snapshot.placeOfSupply).toBe("Maharashtra");
    expect(snapshot.placeOfSupplyStateCode).toBe("27");
    for (const line of snapshot.lines) {
      expect(line.cgst).toBe(0);
      expect(line.sgst).toBe(0);
      expect(line.igst).toBe(line.taxAmount);
    }
    expect(snapshot.totals.igstTotal).toBe(snapshot.totals.taxTotal);
    expect(snapshot.totals.cgstTotal + snapshot.totals.sgstTotal).toBe(0);
    expectDbTotalsInvariants(snapshot);
  });

  it("compares states case-insensitively after normalising the names", () => {
    const lowerCase = build(
      orderOf([{ price: 105_000 }], { shippingAddress: { ...BENGALURU, state: "  karnataka " } }),
    );
    expect(lowerCase.supplyType).toBe("INTRA_STATE");
    expect(lowerCase.placeOfSupply).toBe("Karnataka");

    const sellerUpper = build(orderOf([{ price: 105_000 }]), { seller: { ...SELLER, state: "KARNATAKA" } });
    expect(sellerUpper.supplyType).toBe("INTRA_STATE");
    expect(sellerUpper.seller.state).toBe("Karnataka");

    expect(determineSupplyType("Karnataka", "KARNATAKA")).toBe("INTRA_STATE");
    expect(determineSupplyType("Karnataka", "Kerala")).toBe("INTER_STATE");
    expect(determineSupplyType("Karnataka", "Karnataka", false)).toBe("INTER_STATE");
  });

  it("treats deliveries outside India as inter-state supplies", () => {
    expect(placeOfSupplyOf({ state: "Bagmati", country: "Nepal" })).toEqual({
      placeOfSupply: "Outside India (Nepal)",
      stateCode: null,
      inIndia: false,
    });
    const snapshot = build(
      orderOf([{ price: 105_000 }], { shippingAddress: { ...BENGALURU, state: "Bagmati", country: "Nepal" } }),
    );
    expect(snapshot.supplyType).toBe("INTER_STATE");
    expect(snapshot.totals.igstTotal).toBe(5000);
  });

  it("allocates order discounts and adds shipping outside GST while all totals still add up", () => {
    const snapshot = build(
      orderOf(
        [
          { price: 149_900, quantity: 2, rateBps: 500 },
          { price: 89_999, rateBps: 1200 },
          { price: 12_345, quantity: 3, rateBps: 500 },
        ],
        { discount: { type: "PERCENTAGE", value: 1_000 }, shipping: 9_900 },
      ),
    );
    const t = snapshot.totals;
    expect(t.itemsSubtotal).toBe(299_800 + 89_999 + 37_035);
    expect(t.discountTotal).toBe(Math.floor((t.itemsSubtotal * 1_000 * 2 + 10_000) / 20_000));
    expect(t.shippingCharge).toBe(9_900);
    expect(t.grandTotal).toBe(t.itemsSubtotal - t.discountTotal + 9_900);
    expect(snapshot.lines.map((line) => line.discount).reduce((a, b) => a + b, 0)).toBe(t.discountTotal);
    expectDbTotalsInvariants(snapshot);
  });

  it("shows no GST at all when GST does not apply to the order", () => {
    const order = orderOf([{ price: 149_900, quantity: 2 }, { price: 89_999 }], {
      gst: false,
      discount: { type: "FIXED", value: 10_000 },
      shipping: 5_000,
    });
    // Even if an item carried stray tax figures, nothing is represented as GST.
    order.items[0] = {
      ...order.items[0]!,
      taxRateBps: 500,
      taxAmount: 14_000,
      taxableValue: order.items[0]!.lineTotal - 14_000,
    };
    const snapshot = build(order, { seller: { ...SELLER, gstin: null } });

    expect(snapshot.title).toBe("INVOICE");
    expect(snapshot.gstApplicable).toBe(false);
    expect(snapshot.supplyType).toBeNull();
    expect(snapshot.notes).toEqual([]);
    expect(snapshot.seller.gstin).toBeNull();
    for (const line of snapshot.lines) {
      expect(line).toMatchObject({ taxRateBps: 0, cgst: 0, sgst: 0, igst: 0, taxAmount: 0, taxableValue: line.total });
    }
    expect(snapshot.totals).toMatchObject({ taxTotal: 0, cgstTotal: 0, sgstTotal: 0, igstTotal: 0 });
    expect(snapshot.totals.taxableTotal).toBe(snapshot.totals.itemsSubtotal - snapshot.totals.discountTotal);
    expect(snapshot.totals.grandTotal).toBe(299_800 + 89_999 - 10_000 + 5_000);
    expectDbTotalsInvariants(snapshot);
  });

  it("splits tax per line exactly as splitGst describes", () => {
    expect(splitGst(0, "INTRA_STATE")).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(splitGst(1, "INTRA_STATE")).toEqual({ cgst: 0, sgst: 1, igst: 0 });
    expect(splitGst(32_121, "INTRA_STATE")).toEqual({ cgst: 16_060, sgst: 16_061, igst: 0 });
    expect(splitGst(32_121, "INTER_STATE")).toEqual({ cgst: 0, sgst: 0, igst: 32_121 });
  });
});

describe("invoice snapshot: content", () => {
  it("copies the order's customer and addresses and the seller's details", () => {
    const snapshot = build(orderOf([{ price: 105_000, name: "Banarasi Saree" }]));
    expect(snapshot).toMatchObject({
      version: 1,
      invoiceNumber: "INV/2627/00001",
      issuedAt: "2026-11-26T06:30:00.000Z",
      invoiceDate: "2026-11-26",
      financialYear: "2026-27",
      timeZone: TZ,
      orderNumber: "ORD-2026-00042",
      // Placed at 20:00 UTC on 25 Nov = 01:30 on 26 Nov in India.
      orderDate: "2026-11-26",
      buyer: { name: "Priya Sharma", phone: "+919876543210", email: "priya@example.com" },
      seller: {
        shopName: "Lakshmi Silks",
        phone: "+919800000000",
        email: "hello@lakshmisilks.example",
        address: SELLER.address,
      },
    });
    // No billing address on the order = same as shipping.
    expect(snapshot.buyer.billingAddress).toEqual(BENGALURU);
    expect(snapshot.buyer.shippingAddress).toEqual(BENGALURU);
    expect(snapshot.lines[0]?.description).toBe("Banarasi Saree");
    expect(snapshot.amountInWords).toBe("Rupees One Thousand Fifty Only");
  });

  it("uses the business-local date and financial year at the end of March", () => {
    const lastMinute = build(orderOf([{ price: 105_000 }]), { issuedAt: new Date("2027-03-31T18:29:59.999Z") });
    expect(lastMinute).toMatchObject({ invoiceDate: "2027-03-31", financialYear: "2026-27" });
    const nextYear = build(orderOf([{ price: 105_000 }]), { issuedAt: new Date("2027-03-31T18:30:00.000Z") });
    expect(nextYear).toMatchObject({ invoiceDate: "2027-04-01", financialYear: "2027-28" });
  });

  it("describes items with their variant name", () => {
    expect(describeInvoiceItem("Kanjivaram Silk", "Red")).toBe("Kanjivaram Silk - Red");
    expect(describeInvoiceItem("Kanjivaram Silk", null)).toBe("Kanjivaram Silk");
  });

  it("rejects inconsistent order data instead of printing wrong totals", () => {
    const order = orderOf([{ price: 105_000 }, { price: 50_000 }]);
    expect(() => build({ ...order, itemsSubtotal: order.itemsSubtotal + 1 })).toThrow(InvoiceRuleError);
    expect(() => build({ ...order, grandTotal: order.grandTotal - 1 })).toThrow(/do not match/);
    expect(() => build({ ...order, taxTotal: order.taxTotal + 1 })).toThrow(InvoiceRuleError);
    expect(() => build({ ...order, items: [{ ...order.items[0]!, lineTotal: 1 }, order.items[1]!] })).toThrow(
      /do not add up/,
    );
    expect(() =>
      build({ ...order, items: [{ ...order.items[0]!, taxAmount: order.items[0]!.taxAmount + 1 }, order.items[1]!] }),
    ).toThrow(/tax amounts/);
    expect(() => build({ ...order, items: [] })).toThrow(/no items/);
  });

  it("requires the seller's state for a tax invoice", () => {
    const order = orderOf([{ price: 105_000 }]);
    expect(() => build(order, { seller: { ...SELLER, state: null } })).toThrow(/business state/);
    // Without GST the state is not needed.
    expect(
      build({ ...orderOf([{ price: 105_000 }], { gst: false }) }, { seller: { ...SELLER, state: null } }).title,
    ).toBe("INVOICE");
  });

  it("reads back only snapshots of the supported version", () => {
    const snapshot = build(orderOf([{ price: 105_000 }]));
    expect(parseInvoiceSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(() => parseInvoiceSnapshot({ ...snapshot, version: 2 })).toThrow();
    expect(() => parseInvoiceSnapshot(null)).toThrow();
    expect(() => parseInvoiceSnapshot([snapshot])).toThrow();
  });
});

describe("invoice numbers", () => {
  it("formats PREFIX/FY/00001 within the 16 characters GST allows", () => {
    expect(formatInvoiceNumber("INV", "2627", 1)).toBe("INV/2627/00001");
    expect(formatInvoiceNumber("INV", "2627", 42)).toBe("INV/2627/00042");
    expect(formatInvoiceNumber("INV", "2627", 123_456)).toBe("INV/2627/123456");
    const longest = formatInvoiceNumber("SAREE", "2627", 99_999);
    expect(longest).toBe("SAREE/2627/99999");
    expect(longest).toHaveLength(INVOICE_NUMBER_MAX_LENGTH);
  });

  it("refuses numbers that would be too long or malformed", () => {
    expect(() => formatInvoiceNumber("SAREE", "2627", 100_000)).toThrow(InvoiceRuleError);
    expect(() => formatInvoiceNumber("SAREE", "2627", 100_000)).toThrow(/shorter invoice prefix/);
    expect(() => formatInvoiceNumber("inv", "2627", 1)).toThrow(InvoiceRuleError);
    expect(() => formatInvoiceNumber("TOOLONG", "2627", 1)).toThrow(InvoiceRuleError);
    expect(() => formatInvoiceNumber("INV", "26-27", 1)).toThrow(RangeError);
    expect(() => formatInvoiceNumber("INV", "2627", 0)).toThrow(RangeError);
    expect(() => formatInvoiceNumber("INV", "2627", 1.5)).toThrow(RangeError);
  });

  it("numbers per Indian financial year in the business time zone", () => {
    expect(invoiceSequenceKey("2026-27")).toBe("invoice:2026-27");
    expect(invoiceNumberingPeriod(new Date("2026-11-26T06:30:00Z"), TZ)).toEqual({
      financialYear: "2026-27",
      financialYearShort: "2627",
      sequenceKey: "invoice:2026-27",
    });
    // 31 Mar 2027 23:59:59 in India still belongs to FY 2026-27; 1 Apr 00:00 starts FY 2027-28.
    expect(invoiceNumberingPeriod(new Date("2027-03-31T18:29:59.999Z"), TZ).sequenceKey).toBe("invoice:2026-27");
    expect(invoiceNumberingPeriod(new Date("2027-03-31T18:30:00.000Z"), TZ)).toEqual({
      financialYear: "2027-28",
      financialYearShort: "2728",
      sequenceKey: "invoice:2027-28",
    });
    // The same instant is still 31 March in UTC.
    expect(invoiceNumberingPeriod(new Date("2027-03-31T18:30:00.000Z"), "UTC").financialYear).toBe("2026-27");
  });

  it("derives safe PDF file names", () => {
    expect(invoicePdfFilename("INV/2627/00001")).toBe("invoice-INV-2627-00001.pdf");
    expect(packingSlipFilename("ORD-2026-00042")).toBe("packing-slip-ORD-2026-00042.pdf");
  });
});

describe("amount in words (Indian numbering)", () => {
  it.each([
    [0, "Rupees Zero Only"],
    [100, "Rupees One Only"],
    [5, "Five Paise Only"],
    [99, "Ninety Nine Paise Only"],
    [1_100, "Rupees Eleven Only"],
    [123_450, "Rupees One Thousand Two Hundred Thirty Four and Fifty Paise Only"],
    [105_000, "Rupees One Thousand Fifty Only"],
    [10_000_000, "Rupees One Lakh Only"],
    [10_100_000, "Rupees One Lakh One Thousand Only"],
    [123_456_789, "Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only"],
    [1_000_000_000, "Rupees One Crore Only"],
    [2_000_000_000, "Rupees Two Crore Only"],
    [
      2_147_483_647,
      "Rupees Two Crore Fourteen Lakh Seventy Four Thousand Eight Hundred Thirty Six and Forty Seven Paise Only",
    ],
    [100_000_000_000, "Rupees One Hundred Crore Only"],
    [
      1_234_567_890_123,
      "Rupees One Thousand Two Hundred Thirty Four Crore Fifty Six Lakh Seventy Eight Thousand Nine Hundred One and Twenty Three Paise Only",
    ],
  ])("%i paise → %s", (paise, words) => {
    expect(amountInWords(paise)).toBe(words);
  });

  it("spells whole numbers with crore, lakh, thousand and hundred", () => {
    expect(numberToIndianWords(0)).toBe("Zero");
    expect(numberToIndianWords(15)).toBe("Fifteen");
    expect(numberToIndianWords(70)).toBe("Seventy");
    expect(numberToIndianWords(100)).toBe("One Hundred");
    expect(numberToIndianWords(1_005)).toBe("One Thousand Five");
    expect(numberToIndianWords(99_999)).toBe("Ninety Nine Thousand Nine Hundred Ninety Nine");
    expect(numberToIndianWords(1_00_00_001)).toBe("One Crore One");
  });

  it("rejects negative and fractional amounts", () => {
    expect(() => amountInWords(-1)).toThrow(RangeError);
    expect(() => amountInWords(10.5)).toThrow(RangeError);
    expect(() => numberToIndianWords(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });
});

describe("order status rules", () => {
  it("issues invoices and packing slips only for confirmed, packed, shipped and delivered orders", () => {
    const allowed = ORDER_STATUSES.filter((status) => canIssueInvoice(status));
    expect(allowed).toEqual(["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED"]);
    expect(ORDER_STATUSES.filter((status) => canPrintPackingSlip(status))).toEqual(allowed);
    for (const status of allowed) {
      expect(invoiceBlockedReason(status, "ORD-2026-00001")).toBeNull();
      expect(packingSlipBlockedReason(status, "ORD-2026-00001")).toBeNull();
    }
  });

  it("explains why pending, cancelled and returned orders are refused", () => {
    expect(invoiceBlockedReason("PENDING", "ORD-2026-00001")).toBe(
      "Order ORD-2026-00001 is still pending. Confirm the order before issuing an invoice.",
    );
    expect(invoiceBlockedReason("CANCELLED", "ORD-2026-00001")).toMatch(/cancelled/);
    expect(invoiceBlockedReason("RETURNED", "ORD-2026-00001")).toMatch(/returned/);
    expect(packingSlipBlockedReason("PENDING", "ORD-2026-00001")).toMatch(/Confirm the order before printing/);
    expect(packingSlipBlockedReason("CANCELLED", "ORD-2026-00001")).toMatch(/cancelled/);
    expect(packingSlipBlockedReason("RETURNED", "ORD-2026-00001")).toMatch(/returned/);
  });
});

describe("invoice request schemas", () => {
  it("validates the order id of POST /invoices and GET /invoices", () => {
    const id = "01960000-0000-7000-8000-000000000001";
    expect(issueInvoiceSchema.parse({ orderId: id })).toEqual({ orderId: id });
    expect(issueInvoiceSchema.safeParse({}).error?.issues[0]?.message).toBe("orderId is required.");
    expect(issueInvoiceSchema.safeParse({ orderId: "42" }).error?.issues[0]?.message).toBe("Choose a valid order.");
    // GET /invoices: one order's invoices, or (without an order) every invoice, a page at a time.
    expect(listInvoicesQuerySchema.parse({})).toMatchObject({ page: 1 });
    expect(listInvoicesQuerySchema.safeParse({ orderId: "42" }).error?.issues[0]?.message).toBe(
      "Choose a valid order.",
    );
    expect(listInvoicesQuerySchema.safeParse({ status: "PAID" }).success).toBe(false);
    expect(listInvoicesQuerySchema.safeParse({ from: "2026-12-02", to: "2026-12-01" }).error?.issues[0]?.message).toBe(
      "The end date must be on or after the start date.",
    );
  });

  it("requires a meaningful cancellation reason", () => {
    expect(cancelInvoiceSchema.parse({ reason: "  Wrong billing address  " })).toEqual({
      reason: "Wrong billing address",
    });
    expect(cancelInvoiceSchema.safeParse({ reason: " x " }).success).toBe(false);
    expect(cancelInvoiceSchema.safeParse({}).error?.issues[0]?.message).toBe("A cancellation reason is required.");
    expect(cancelInvoiceSchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("reads the download flag of the PDF route", () => {
    expect(invoicePdfQuerySchema.parse({})).toEqual({ download: undefined });
    expect(invoicePdfQuerySchema.parse({ download: "1" })).toEqual({ download: true });
    expect(invoicePdfQuerySchema.parse({ download: "false" })).toEqual({ download: false });
    expect(invoicePdfQuerySchema.safeParse({ download: "yes" }).success).toBe(false);
  });
});

describe("invoice snapshot: cash on delivery fee", () => {
  it("carries the order's COD fee as its own line, without GST, inside the grand total", () => {
    const order = orderOf([{ price: 149_900 }], { gst: true, shipping: 9_900, codFee: 3_900 });
    const snapshot = build(order);
    expect(snapshot.totals.codFee).toBe(3_900);
    expect(snapshot.totals.grandTotal).toBe(149_900 + 9_900 + 3_900);
    // GST stays on the goods only, as for the shipping charge.
    expect(snapshot.totals.taxableTotal + snapshot.totals.taxTotal).toBe(149_900);
    expect(snapshot.amountInWords).toBe(amountInWords(163_700));
    expectDbTotalsInvariants(snapshot);
  });

  it("refuses an order whose total does not include its COD fee", () => {
    const order = orderOf([{ price: 149_900 }], { codFee: 3_900 });
    expect(() => build({ ...order, grandTotal: order.grandTotal - 3_900 })).toThrow(InvoiceRuleError);
  });

  it("reads invoices issued before the fee existed as having none", () => {
    const snapshot = build(orderOf([{ price: 99_900 }]));
    const { codFee: _dropped, ...oldTotals } = snapshot.totals;
    const old = JSON.parse(JSON.stringify({ ...snapshot, totals: oldTotals }));
    expect(parseInvoiceSnapshot(old).totals.codFee).toBe(0);
    expect(parseInvoiceSnapshot(JSON.parse(JSON.stringify(snapshot))).totals.codFee).toBe(0);
    const withFee = build(orderOf([{ price: 99_900 }], { codFee: 2_500 }));
    expect(parseInvoiceSnapshot(JSON.parse(JSON.stringify(withFee))).totals.codFee).toBe(2_500);
  });
});
