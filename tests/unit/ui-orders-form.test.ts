import { describe, expect, it } from "vitest";

import {
  addressValuesFrom,
  buildOrderPatch,
  createOrderFormSchema,
  discountPayload,
  duplicateMatchesFromDetails,
  hasAddressDetails,
  lineTitle,
  mapOrderApiPath,
  orderToFormValues,
  phoneForInput,
  pricingChanged,
  sameAddressValues,
  shortageMessage,
  shortagesFromDetails,
  toCreateOrderPayload,
  toQuoteRequest,
  totalsFromOrder,
  totalsFromQuote,
  type AddressFormValues,
  type OrderFormInput,
} from "@/app/(admin)/admin/orders/_components/order-form-model";
import { createOrderSchema, quoteOrderSchema, updateOrderSchema } from "@/modules/orders/orders.schemas";
import type { OrderDetailDto, OrderQuoteDto } from "@/modules/orders/orders.types";

const VARIANT_A = "3f1c2a4e-8b7d-4c6a-9e2f-1a2b3c4d5e6f";
const VARIANT_B = "7d9e6b52-1c3a-4f8e-a1b2-c3d4e5f60718";
const CUSTOMER_ID = "0b6f3c2d-5e4a-4b1c-8d7e-6f5a4b3c2d1e";

const blankAddress = (): AddressFormValues => ({
  name: "",
  phone: "",
  line1: "",
  line2: "",
  landmark: "",
  city: "",
  state: "",
  pincode: "",
  country: "India",
});

const deliveryAddress = (): AddressFormValues => ({
  name: "Priya Sharma",
  phone: "98765 43210",
  line1: "12 MG Road",
  line2: "",
  landmark: "Near the temple",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
  country: "India",
});

const lineInfo = {
  productName: "Banarasi silk",
  variantName: "Red",
  sku: "BS-RED",
  thumbnailUrl: null,
  unitPrice: 249900,
  available: 4,
};

function createValues(overrides: Partial<OrderFormInput> = {}): OrderFormInput {
  return {
    customerMode: "existing",
    customer: { id: CUSTOMER_ID, name: "Priya Sharma", phone: "+919876543210", email: null, orderCount: 2 },
    newCustomer: { name: "", phone: "", email: "" },
    allowDuplicate: false,
    shippingAddress: deliveryAddress(),
    billingSameAsShipping: true,
    billingAddress: blankAddress(),
    saveAddress: false,
    items: [{ variantId: VARIANT_A, quantity: 2, info: lineInfo }],
    orderDiscount: { type: "NONE", value: undefined },
    shippingCharge: 10000,
    shippingChargeAuto: 10000,
    codFee: 0,
    source: "WHATSAPP",
    paymentMode: "PREPAID",
    placedAt: undefined,
    customerNotes: "",
    internalNotes: "",
    confirm: false,
    ...overrides,
  };
}

const createSchema = createOrderFormSchema({ mode: "create" });

/** First message per field path (what React Hook Form shows). */
function issuePaths(values: OrderFormInput, schema = createSchema): Record<string, string> {
  const result = schema.safeParse(values);
  if (result.success) return {};
  const paths: Record<string, string> = {};
  for (const issue of result.error.issues) paths[issue.path.join(".")] ??= issue.message;
  return paths;
}

function makeOrder(overrides: Partial<OrderDetailDto> = {}): OrderDetailDto {
  const item = {
    id: "item-1",
    productId: "product-1",
    variantId: VARIANT_A,
    productName: "Banarasi silk",
    variantName: "Red",
    sku: "BS-RED",
    hsnCode: null,
    quantity: 2,
    unitMrp: 300000,
    unitPrice: 249900,
    unitDiscount: 0,
    unitFinalPrice: 249900,
    unitCost: 150000,
    lineSubtotal: 499800,
    orderDiscountShare: 0,
    lineTotal: 499800,
    taxRateBps: 500,
    taxableValue: 476000,
    taxAmount: 23800,
    returnedQuantity: 0,
    pendingReturnQuantity: 0,
    returnableQuantity: 2,
  };
  return {
    id: "order-1",
    orderNumber: "ORD-2026-00012",
    status: "PENDING",
    paymentStatus: "UNPAID",
    paymentMode: "PREPAID",
    shipmentStatus: null,
    source: "WHATSAPP",
    customer: { id: CUSTOMER_ID, name: "Priya Sharma", phone: "+919876543210", email: null },
    shippingAddress: {
      name: "Priya Sharma",
      phone: "+919876543210",
      line1: "12 MG Road",
      landmark: "Near the temple",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      country: "India",
    },
    billingAddress: null,
    itemsSubtotal: 499800,
    orderDiscountType: "NONE",
    orderDiscountValue: 0,
    orderDiscountAmount: 0,
    shippingCharge: 10000,
    codFee: 0,
    taxTotal: 23800,
    grandTotal: 509800,
    totalCost: 300000,
    amountPaid: 0,
    amountRefunded: 0,
    gstApplicable: true,
    customerNotes: "Gift wrap please",
    internalNotes: null,
    cancellationReason: null,
    paymentDueAt: null,
    paymentExpiredAt: null,
    phoneCheck: null,
    returnRequests: { total: 0, pending: 0 },
    placedAt: "2026-11-20T06:30:00.000Z",
    confirmedAt: null,
    packedAt: null,
    shippedAt: null,
    deliveredAt: null,
    cancelledAt: null,
    returnedAt: null,
    createdAt: "2026-11-20T06:30:00.000Z",
    updatedAt: "2026-11-20T06:30:00.000Z",
    items: [item],
    statusHistory: [],
    returns: [],
    paymentSummary: {
      grandTotal: 509800,
      amountPaid: 0,
      amountRefunded: 0,
      netPaid: 0,
      balanceDue: 509800,
      paymentStatus: "UNPAID",
      hasFailedAttempt: false,
    },
    activeShipment: null,
    invoice: null,
    allowedTransitions: ["CONFIRMED", "CANCELLED"],
    editability: { items: true, addresses: true, internalNotes: true },
    returnOptions: { customerReturn: false, rto: false },
    ...overrides,
  };
}

describe("order form validation", () => {
  it("accepts a complete order for an existing customer", () => {
    expect(issuePaths(createValues())).toEqual({});
  });

  it("asks for a customer, items, the source and the payment mode", () => {
    const paths = issuePaths(
      createValues({ customer: null, items: [], source: undefined as never, paymentMode: undefined as never }),
    );
    expect(paths.customer).toBe("Choose a customer, or add a new customer.");
    expect(paths.items).toBe("Add at least one item to the order.");
    expect(paths.source).toBe("Choose where the order came from.");
    expect(paths.paymentMode).toBe("Choose how the customer will pay.");
  });

  it("validates the new customer only in new-customer mode", () => {
    const missing = issuePaths(createValues({ customerMode: "new", customer: null }));
    expect(missing["newCustomer.name"]).toBe("Customer name is required.");
    expect(missing["newCustomer.phone"]).toMatch(/phone number/i);
    expect(missing.customer).toBeUndefined();

    const invalidEmail = issuePaths(
      createValues({
        customerMode: "new",
        customer: null,
        newCustomer: { name: "Asha", phone: "9876543210", email: "not-an-email" },
      }),
    );
    expect(invalidEmail["newCustomer.email"]).toBe("Enter a valid email address.");

    const valid = issuePaths(
      createValues({
        customerMode: "new",
        customer: null,
        newCustomer: { name: "Asha", phone: "9876543210", email: "" },
      }),
    );
    expect(valid).toEqual({});
  });

  it("validates the billing address only when it differs from the delivery address", () => {
    expect(issuePaths(createValues({ billingSameAsShipping: true, billingAddress: blankAddress() }))).toEqual({});
    const paths = issuePaths(createValues({ billingSameAsShipping: false, billingAddress: blankAddress() }));
    expect(paths["billingAddress.line1"]).toBe("Address line 1 is required.");
    expect(paths["billingAddress.pincode"]).toBeDefined();
  });

  it("checks the delivery address with the shared address rules", () => {
    const paths = issuePaths(createValues({ shippingAddress: { ...deliveryAddress(), pincode: "123", state: "" } }));
    expect(paths["shippingAddress.pincode"]).toBe("Enter a valid 6-digit PIN code.");
    expect(paths["shippingAddress.state"]).toBe("State is required.");
  });

  it("explains discount problems in plain words", () => {
    expect(
      issuePaths(createValues({ orderDiscount: { type: "PERCENTAGE", value: undefined } }))["orderDiscount.value"],
    ).toBe("Enter the discount percentage.");
    expect(
      issuePaths(createValues({ orderDiscount: { type: "PERCENTAGE", value: 10_000 } }))["orderDiscount.value"],
    ).toBe("A percentage discount must be more than 0% and less than 100%.");
    expect(
      issuePaths(createValues({ orderDiscount: { type: "FIXED", value: undefined } }))["orderDiscount.value"],
    ).toBe("Enter the discount amount.");
    expect(issuePaths(createValues({ orderDiscount: { type: "FIXED", value: 0 } }))["orderDiscount.value"]).toBe(
      "The discount must be more than ₹0.",
    );
    expect(issuePaths(createValues({ orderDiscount: { type: "FIXED", value: 5000 } }))).toEqual({});
    expect(issuePaths(createValues({ orderDiscount: { type: "NONE", value: undefined } }))).toEqual({});
  });

  it("rejects bad quantities and the same product twice", () => {
    const paths = issuePaths(
      createValues({
        items: [
          { variantId: VARIANT_A, quantity: 0, info: lineInfo },
          { variantId: VARIANT_A, quantity: 1, info: lineInfo },
          { variantId: VARIANT_B, quantity: 1001, info: lineInfo },
        ],
      }),
    );
    expect(paths["items.0.quantity"]).toBe("Quantity must be at least 1.");
    expect(paths["items.1.variantId"]).toBe("This item is already in the order.");
    expect(paths["items.2.quantity"]).toBe("Quantity must be at most 1000.");
  });

  it("validates the order date, but not an unchanged date when editing", () => {
    const future = new Date(Date.now() + 2 * 3_600_000).toISOString();
    expect(issuePaths(createValues({ placedAt: future })).placedAt).toBe("The order date cannot be in the future.");
    const old = "2020-01-01T00:00:00.000Z";
    expect(issuePaths(createValues({ placedAt: old })).placedAt).toBe(
      "The order date cannot be more than a year in the past.",
    );
    const editSchema = createOrderFormSchema({ mode: "edit", originalPlacedAt: old });
    expect(issuePaths(createValues({ placedAt: old, customer: null }), editSchema)).toEqual({});
  });
});

describe("create order payload", () => {
  it("maps an existing-customer order and omits empty optional fields", () => {
    const values = createSchema.parse(createValues({ customerNotes: "  Gift wrap  ", saveAddress: true }));
    const payload = toCreateOrderPayload(values);
    expect(payload).toEqual({
      customerId: CUSTOMER_ID,
      shippingAddress: {
        name: "Priya Sharma",
        phone: "+919876543210",
        line1: "12 MG Road",
        landmark: "Near the temple",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        country: "India",
      },
      saveAddress: true,
      items: [{ variantId: VARIANT_A, quantity: 2 }],
      shippingCharge: 10000,
      source: "WHATSAPP",
      paymentMode: "PREPAID",
      confirm: false,
      customerNotes: "Gift wrap",
    });
    expect(createOrderSchema.safeParse(payload).success).toBe(true);
  });

  it("maps a new customer, a separate billing address, a discount, the date and confirm", () => {
    const values = createSchema.parse(
      createValues({
        customerMode: "new",
        customer: { id: CUSTOMER_ID, name: "Ignored", phone: "+919999999999", email: null },
        newCustomer: { name: " Asha Rao ", phone: "9876501234", email: "" },
        allowDuplicate: true,
        billingSameAsShipping: false,
        billingAddress: { ...deliveryAddress(), name: "Asha Rao", line1: "Office 4", landmark: "" },
        orderDiscount: { type: "PERCENTAGE", value: 1000 },
        placedAt: new Date(Date.now() - 3_600_000).toISOString(),
        internalNotes: "Repeat buyer",
        confirm: true,
      }),
    );
    const payload = toCreateOrderPayload(values);
    expect(payload.customerId).toBeUndefined();
    expect(payload.newCustomer).toEqual({ name: "Asha Rao", phone: "9876501234", allowDuplicate: true });
    expect(payload.billingAddress).toMatchObject({ name: "Asha Rao", line1: "Office 4", phone: "+919876543210" });
    expect(payload.billingAddress?.landmark).toBeUndefined();
    expect(payload.orderDiscount).toEqual({ type: "PERCENTAGE", value: 1000 });
    expect(payload.placedAt).toBe(values.placedAt);
    expect(payload.internalNotes).toBe("Repeat buyer");
    expect(payload.confirm).toBe(true);
    expect(createOrderSchema.safeParse(payload).success).toBe(true);
  });

  it("sends no discount for 'no discount'", () => {
    expect(discountPayload({ type: "NONE", value: 500 })).toBeUndefined();
    expect(discountPayload({ type: "FIXED", value: 500 })).toEqual({ type: "FIXED", value: 500 });
  });
});

describe("quote request", () => {
  const base = {
    items: [{ variantId: VARIANT_A, quantity: 2 }],
    orderDiscount: { type: "NONE" as const, value: undefined },
    shippingCharge: 0,
  };

  it("prices complete input", () => {
    const request = toQuoteRequest({ ...base, orderDiscount: { type: "FIXED", value: 5000 } });
    expect(request).toEqual({
      payload: {
        items: [{ variantId: VARIANT_A, quantity: 2 }],
        shippingCharge: 0,
        orderDiscount: { type: "FIXED", value: 5000 },
      },
      blocked: null,
    });
    expect(quoteOrderSchema.safeParse(request.payload).success).toBe(true);
    expect(toQuoteRequest(base).payload).not.toHaveProperty("orderDiscount");
  });

  it("waits for incomplete input instead of pricing something else", () => {
    expect(toQuoteRequest({ ...base, items: [] }).blocked).toBe("no_items");
    expect(toQuoteRequest({ ...base, items: undefined }).blocked).toBe("no_items");
    expect(toQuoteRequest({ ...base, items: [{ variantId: VARIANT_A, quantity: undefined }] }).blocked).toBe(
      "quantity",
    );
    expect(toQuoteRequest({ ...base, items: [{ variantId: VARIANT_A, quantity: Number.NaN }] }).blocked).toBe(
      "quantity",
    );
    expect(toQuoteRequest({ ...base, shippingCharge: undefined }).blocked).toBe("shipping");
    expect(toQuoteRequest({ ...base, shippingCharge: Number.NaN }).blocked).toBe("shipping");
    expect(toQuoteRequest({ ...base, orderDiscount: { type: "PERCENTAGE", value: undefined } }).blocked).toBe(
      "discount",
    );
    expect(toQuoteRequest({ ...base, orderDiscount: { type: "PERCENTAGE", value: 10_000 } }).blocked).toBe("discount");
    expect(toQuoteRequest({ ...base, orderDiscount: { type: "FIXED", value: 0 } }).blocked).toBe("discount");
  });
});

describe("edit order", () => {
  const order = makeOrder();
  const editSchema = createOrderFormSchema({ mode: "edit", originalPlacedAt: order.placedAt });
  const formValues = () => orderToFormValues(order, blankAddress());

  it("turns an order into form values", () => {
    const values = formValues();
    expect(values.shippingAddress.phone).toBe("9876543210");
    expect(values.billingSameAsShipping).toBe(true);
    expect(values.items).toEqual([
      {
        variantId: VARIANT_A,
        quantity: 2,
        info: {
          productName: "Banarasi silk",
          variantName: "Red",
          sku: "BS-RED",
          thumbnailUrl: null,
          unitPrice: 249900,
          available: null,
        },
      },
    ]);
    expect(values.orderDiscount).toEqual({ type: "NONE", value: undefined });
    expect(values.customerNotes).toBe("Gift wrap please");
    expect(values.internalNotes).toBe("");
  });

  it("sends nothing when nothing changed (after the server's normalisation)", () => {
    expect(buildOrderPatch(order, editSchema.parse(formValues()))).toEqual({});
    const sameInstant = { ...formValues(), placedAt: "2026-11-20T12:00:00+05:30" };
    expect(buildOrderPatch(order, editSchema.parse(sameInstant))).toEqual({});
  });

  it("sends only the changed fields", () => {
    const values = formValues();
    const patch = buildOrderPatch(
      order,
      editSchema.parse({
        ...values,
        items: [
          { ...values.items[0]!, quantity: 3 },
          { variantId: VARIANT_B, quantity: 1, info: lineInfo },
        ],
        orderDiscount: { type: "FIXED", value: 20000 },
        shippingCharge: 0,
        paymentMode: "COD",
        codFee: 3900,
        customerNotes: "",
        internalNotes: "Call before delivery",
      }),
    );
    expect(patch).toEqual({
      items: [
        { variantId: VARIANT_A, quantity: 3 },
        { variantId: VARIANT_B, quantity: 1 },
      ],
      orderDiscount: { type: "FIXED", value: 20000 },
      shippingCharge: 0,
      paymentMode: "COD",
      // The fee shown on the form is the fee saved.
      codFee: 3900,
      customerNotes: null,
      internalNotes: "Call before delivery",
    });
    expect(updateOrderSchema.safeParse(patch).success).toBe(true);
  });

  it("detects address changes and the switch between same and separate billing", () => {
    const values = formValues();
    const moved = buildOrderPatch(
      order,
      editSchema.parse({ ...values, shippingAddress: { ...values.shippingAddress, line1: "14 MG Road" } }),
    );
    expect(moved).toEqual({
      shippingAddress: expect.objectContaining({ line1: "14 MG Road", phone: "+919876543210" }),
    });

    const billing = buildOrderPatch(
      order,
      editSchema.parse({
        ...values,
        billingSameAsShipping: false,
        billingAddress: { ...values.shippingAddress, name: "Accounts" },
      }),
    );
    expect(billing).toEqual({ billingAddress: expect.objectContaining({ name: "Accounts" }) });

    const withBilling = makeOrder({ billingAddress: { ...order.shippingAddress, name: "Accounts" } });
    const backToSame = buildOrderPatch(
      withBilling,
      createOrderFormSchema({ mode: "edit", originalPlacedAt: withBilling.placedAt }).parse({
        ...orderToFormValues(withBilling, blankAddress()),
        billingSameAsShipping: true,
      }),
    );
    expect(backToSame).toEqual({ billingAddress: null });
  });

  it("ignores the order of the lines", () => {
    const twoLines = makeOrder({
      items: [
        { ...order.items[0]!, variantId: VARIANT_A, quantity: 1 },
        { ...order.items[0]!, id: "item-2", variantId: VARIANT_B, quantity: 2 },
      ],
    });
    const values = orderToFormValues(twoLines, blankAddress());
    const reversed = { ...values, items: [...values.items].reverse() };
    expect(buildOrderPatch(twoLines, editSchema.parse(reversed))).toEqual({});
    expect(pricingChanged(twoLines, { ...reversed, orderDiscount: values.orderDiscount })).toBe(false);
  });

  it("knows when the server will re-price the order", () => {
    const values = formValues();
    expect(pricingChanged(order, values)).toBe(false);
    expect(pricingChanged(order, { ...values, shippingCharge: 0 })).toBe(true);
    expect(pricingChanged(order, { ...values, orderDiscount: { type: "PERCENTAGE", value: undefined } })).toBe(true);
    expect(pricingChanged(order, { ...values, items: [{ variantId: VARIANT_A, quantity: 1 }] })).toBe(true);
  });
});

describe("totals for display", () => {
  it("summarises a quote", () => {
    const quote: OrderQuoteDto = {
      lines: [
        {
          variantId: VARIANT_A,
          productId: "p1",
          productName: "Banarasi silk",
          variantName: "Red",
          sku: "BS-RED",
          quantity: 2,
          unitMrp: 300000,
          unitPrice: 250000,
          unitDiscount: 25000,
          unitFinalPrice: 225000,
          unitCost: 100000,
          lineSubtotal: 450000,
          orderDiscountShare: 0,
          lineTotal: 450000,
          taxRateBps: 0,
          taxableValue: 450000,
          taxAmount: 0,
          availableStock: 1,
          sellable: true,
        },
      ],
      itemsSubtotal: 450000,
      orderDiscountType: "NONE",
      orderDiscountValue: 0,
      orderDiscountAmount: 0,
      shippingCharge: 10000,
      codFee: 0,
      taxTotal: 0,
      grandTotal: 460000,
      totalCost: 200000,
      gstApplicable: false,
      rules: {
        shippingCharge: 10000,
        usualShippingCharge: 10000,
        freeShippingFrom: 300000,
        codEnabled: true,
        codFee: 3900,
      },
      warnings: [],
    };
    const view = totalsFromQuote(quote);
    expect(view.units).toBe(2);
    expect(view.productDiscountTotal).toBe(50000);
    expect(view.grandTotal).toBe(460000);
    expect(view.lines[0]).toMatchObject({ availableStock: 1, sellable: true, lineSubtotal: 450000 });
  });

  it("summarises a saved order", () => {
    const view = totalsFromOrder(makeOrder());
    expect(view).toMatchObject({ units: 2, productDiscountTotal: 0, grandTotal: 509800, taxTotal: 23800 });
    expect(view.lines[0]?.availableStock).toBeNull();
  });
});

describe("server errors", () => {
  it("maps API issue paths to form fields", () => {
    expect(mapOrderApiPath("customerId")).toBe("customer");
    expect(mapOrderApiPath("orderDiscount")).toBe("orderDiscount.value");
    expect(mapOrderApiPath("items.2")).toBe("items.2.quantity");
    expect(mapOrderApiPath("items.2.variantId")).toBe("items.2.variantId");
    expect(mapOrderApiPath("shippingAddress.pincode")).toBe("shippingAddress.pincode");
    expect(mapOrderApiPath("newCustomer.allowDuplicate")).toBeNull();
    expect(mapOrderApiPath("shippingAddress")).toBeNull();
  });

  it("reads stock shortages defensively", () => {
    expect(
      shortagesFromDetails({
        shortages: [
          { variantId: VARIANT_A, sku: "BS-RED", name: "Banarasi silk — Red", requested: 3, available: 1 },
          { variantId: VARIANT_B, requested: 2, available: -1 },
          { sku: "broken" },
        ],
      }),
    ).toEqual([
      { variantId: VARIANT_A, sku: "BS-RED", name: "Banarasi silk — Red", requested: 3, available: 1 },
      { variantId: VARIANT_B, sku: undefined, name: undefined, requested: 2, available: 0 },
    ]);
    expect(shortagesFromDetails(undefined)).toEqual([]);
    expect(shortageMessage({ requested: 3, available: 1 })).toBe("Only 1 available (3 ordered).");
    expect(shortageMessage({ requested: 2, available: 0 })).toBe("Out of stock (2 ordered).");
  });

  it("reads duplicate-customer matches defensively", () => {
    expect(
      duplicateMatchesFromDetails({
        matches: [
          { id: CUSTOMER_ID, name: "Priya", phone: "+919876543210", email: null, matchedOn: ["phone", "other"] },
          { name: "No id" },
        ],
      }),
    ).toEqual([{ id: CUSTOMER_ID, name: "Priya", phone: "+919876543210", email: null, matchedOn: ["phone"] }]);
    expect(duplicateMatchesFromDetails("nope")).toEqual([]);
  });
});

describe("address and display helpers", () => {
  it("shows Indian mobile numbers without the country code", () => {
    expect(phoneForInput("+919876543210")).toBe("9876543210");
    expect(phoneForInput("+14155550123")).toBe("+14155550123");
    expect(phoneForInput(null)).toBe("");
  });

  it("converts saved addresses and compares address forms", () => {
    const values = addressValuesFrom({
      id: "a1",
      label: "Home",
      name: "Priya Sharma",
      phone: "+919876543210",
      line1: "12 MG Road",
      line2: null,
      landmark: "Near the temple",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      country: "India",
      isDefault: true,
      createdAt: "",
      updatedAt: "",
    });
    expect(values).toEqual({ ...deliveryAddress(), phone: "9876543210" });
    expect(sameAddressValues(values, { ...values, city: " Bengaluru " })).toBe(true);
    expect(sameAddressValues(values, { ...values, city: "Mysuru" })).toBe(false);
  });

  it("tells a filled-in address from one with only the recipient", () => {
    expect(hasAddressDetails(blankAddress())).toBe(false);
    expect(hasAddressDetails({ ...blankAddress(), name: "Priya", phone: "9876543210" })).toBe(false);
    expect(hasAddressDetails({ ...blankAddress(), city: "Pune" })).toBe(true);
    expect(hasAddressDetails(null)).toBe(false);
  });

  it("names a line after the product and variant", () => {
    expect(lineTitle("Banarasi silk", "Red")).toBe("Banarasi silk — Red");
    expect(lineTitle("Banarasi silk", null)).toBe("Banarasi silk");
  });
});
