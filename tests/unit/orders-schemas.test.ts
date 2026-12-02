import { describe, expect, it } from "vitest";

import {
  cancelReturnSchema,
  createOrderSchema,
  createReturnSchema,
  listOrdersQuerySchema,
  orderDiscountSchema,
  orderStatusChangeSchema,
  PLACED_AT_MAX_AGE_MS,
  PLACED_AT_MAX_FUTURE_MS,
  quoteOrderSchema,
  receiveReturnSchema,
  updateOrderSchema,
} from "@/modules/orders/orders.schemas";

const VARIANT_A = "01960000-0000-7000-8000-00000000000a";
const VARIANT_B = "01960000-0000-7000-8000-00000000000b";
const CUSTOMER = "01960000-0000-7000-8000-0000000000c1";
const ITEM_A = "01960000-0000-7000-8000-0000000000a1";
const ITEM_B = "01960000-0000-7000-8000-0000000000b1";

const address = {
  name: "Priya Sharma",
  phone: "98765 43210",
  line1: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
};

const base = {
  customerId: CUSTOMER,
  shippingAddress: address,
  items: [{ variantId: VARIANT_A, quantity: 2 }],
  source: "WHATSAPP",
  paymentMode: "PREPAID",
};

type Result = { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } };

/** "path: message" for every issue of a failed parse. */
function issues(result: Result): string[] {
  return (result.error?.issues ?? []).map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`);
}

describe("createOrderSchema", () => {
  it("applies defaults and normalizes the address", () => {
    const parsed = createOrderSchema.parse(base);
    expect(parsed).toMatchObject({
      customerId: CUSTOMER,
      saveAddress: false,
      confirm: false,
      shippingAddress: { phone: "+919876543210", country: "India" },
    });
    expect(parsed.placedAt).toBeUndefined();
    expect(parsed.orderDiscount).toBeUndefined();
    expect(parsed.shippingCharge).toBeUndefined();
    expect(parsed.customerNotes).toBeUndefined();
  });

  it("requires exactly one of customerId and newCustomer", () => {
    const { customerId: _omit, ...withoutCustomer } = base;
    expect(issues(createOrderSchema.safeParse(withoutCustomer))).toEqual([
      "customerId: Choose an existing customer or enter a new customer.",
    ]);
    expect(
      issues(createOrderSchema.safeParse({ ...base, newCustomer: { name: "Asha", phone: "9876543210" } })),
    ).toEqual(["customerId: Choose an existing customer or enter a new customer, not both."]);
  });

  it("accepts a new customer with a normalized phone and lower-cased email", () => {
    const { customerId: _omit, ...withoutCustomer } = base;
    const parsed = createOrderSchema.parse({
      ...withoutCustomer,
      newCustomer: { name: "  Asha Rao ", phone: "+91 99887 76655", email: " Asha@Example.COM " },
    });
    expect(parsed.newCustomer).toEqual({
      name: "Asha Rao",
      phone: "+919988776655",
      email: "asha@example.com",
      allowDuplicate: false,
    });
    expect(
      issues(createOrderSchema.safeParse({ ...withoutCustomer, newCustomer: { name: "Asha", phone: "12345" } })),
    ).toEqual(["newCustomer.phone: Enter a valid phone number (10-digit Indian mobile or +country code)."]);
  });

  it("validates the items list", () => {
    expect(issues(createOrderSchema.safeParse({ ...base, items: [] }))).toEqual(["items: Add at least one item."]);
    expect(
      issues(
        createOrderSchema.safeParse({
          ...base,
          items: [
            { variantId: VARIANT_A, quantity: 1 },
            { variantId: VARIANT_B, quantity: 1 },
            { variantId: VARIANT_A, quantity: 3 },
          ],
        }),
      ),
    ).toEqual(["items.2.variantId: The same item is listed more than once."]);
    for (const quantity of [0, -1, 1.5, 1001]) {
      expect(createOrderSchema.safeParse({ ...base, items: [{ variantId: VARIANT_A, quantity }] }).success).toBe(false);
    }
    expect(createOrderSchema.safeParse({ ...base, items: [{ variantId: "not-a-uuid", quantity: 1 }] }).success).toBe(
      false,
    );
    const tooMany = Array.from({ length: 101 }, (_, index) => ({
      variantId: `01960000-0000-7000-8000-${String(index).padStart(12, "0")}`,
      quantity: 1,
    }));
    expect(issues(createOrderSchema.safeParse({ ...base, items: tooMany }))).toEqual([
      "items: An order can have at most 100 items.",
    ]);
  });

  it("validates the shipping charge (integer paise, not negative, bounded)", () => {
    expect(createOrderSchema.parse({ ...base, shippingCharge: 0 }).shippingCharge).toBe(0);
    for (const shippingCharge of [-1, 10.5, 10_000_001]) {
      expect(createOrderSchema.safeParse({ ...base, shippingCharge }).success).toBe(false);
    }
  });

  it("requires a valid shipping address and allows billing = same as shipping", () => {
    expect(
      issues(createOrderSchema.safeParse({ ...base, shippingAddress: { ...address, state: "Karnatka" } })),
    ).toEqual(["shippingAddress.state: Select a valid Indian state or union territory."]);
    expect(createOrderSchema.parse({ ...base, billingAddress: null }).billingAddress).toBeNull();
    expect(createOrderSchema.safeParse({ ...base, source: "EMAIL" }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...base, paymentMode: "CARD" }).success).toBe(false);
  });

  it("limits notes and turns blank notes into undefined", () => {
    const parsed = createOrderSchema.parse({ ...base, customerNotes: "   ", internalNotes: " Gift wrap " });
    expect(parsed.customerNotes).toBeUndefined();
    expect(parsed.internalNotes).toBe("Gift wrap");
    expect(createOrderSchema.safeParse({ ...base, internalNotes: "x".repeat(2001) }).success).toBe(false);
  });

  it("bounds the order date: at most 5 minutes ahead and at most 366 days back", () => {
    const now = Date.now();
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    expect(
      createOrderSchema.parse({ ...base, placedAt: at(PLACED_AT_MAX_FUTURE_MS - 60_000) }).placedAt,
    ).toBeInstanceOf(Date);
    expect(issues(createOrderSchema.safeParse({ ...base, placedAt: at(PLACED_AT_MAX_FUTURE_MS + 60_000) }))).toEqual([
      "placedAt: The order date cannot be in the future.",
    ]);
    expect(createOrderSchema.safeParse({ ...base, placedAt: at(-(PLACED_AT_MAX_AGE_MS - 86_400_000)) }).success).toBe(
      true,
    );
    expect(
      issues(createOrderSchema.safeParse({ ...base, placedAt: at(-(PLACED_AT_MAX_AGE_MS + 86_400_000)) })),
    ).toEqual(["placedAt: The order date cannot be more than a year in the past."]);
    expect(createOrderSchema.safeParse({ ...base, placedAt: "2026-11-26" }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...base, placedAt: "yesterday" }).success).toBe(false);
  });

  it("parses order dates with a time-zone offset", () => {
    const local = new Date(Date.now() - 3_600_000);
    const ist = new Date(local.getTime() + 5.5 * 3_600_000).toISOString().replace("Z", "+05:30");
    expect(createOrderSchema.parse({ ...base, placedAt: ist }).placedAt?.getTime()).toBe(local.getTime());
  });
});

describe("orderDiscountSchema", () => {
  it("defaults the value to 0 for NONE and rejects a value without a discount type", () => {
    expect(orderDiscountSchema.parse({ type: "NONE" })).toEqual({ type: "NONE", value: 0 });
    expect(issues(orderDiscountSchema.safeParse({ type: "NONE", value: 100 }))).toEqual([
      "value: Discount value must be 0 when there is no discount.",
    ]);
  });

  it("requires a percentage strictly between 0% and 100% (basis points)", () => {
    expect(orderDiscountSchema.parse({ type: "PERCENTAGE", value: 1_000 })).toEqual({
      type: "PERCENTAGE",
      value: 1_000,
    });
    expect(orderDiscountSchema.safeParse({ type: "PERCENTAGE", value: 9_999 }).success).toBe(true);
    for (const value of [0, 10_000, 12_000]) {
      expect(issues(orderDiscountSchema.safeParse({ type: "PERCENTAGE", value }))).toEqual([
        "value: Percentage discount must be greater than 0% and less than 100%.",
      ]);
    }
  });

  it("requires a positive whole-paise fixed discount", () => {
    expect(orderDiscountSchema.parse({ type: "FIXED", value: 5_000 })).toEqual({ type: "FIXED", value: 5_000 });
    expect(issues(orderDiscountSchema.safeParse({ type: "FIXED", value: 0 }))).toEqual([
      "value: Discount must be greater than zero.",
    ]);
    expect(orderDiscountSchema.safeParse({ type: "FIXED", value: -5 }).success).toBe(false);
    expect(orderDiscountSchema.safeParse({ type: "FIXED", value: 10.5 }).success).toBe(false);
    expect(orderDiscountSchema.safeParse({ type: "COUPON", value: 10 }).success).toBe(false);
  });

  it("is applied to quotes and orders", () => {
    expect(
      quoteOrderSchema.safeParse({ items: base.items, orderDiscount: { type: "PERCENTAGE", value: 0 } }).success,
    ).toBe(false);
    expect(createOrderSchema.safeParse({ ...base, orderDiscount: { type: "FIXED", value: 0 } }).success).toBe(false);
    expect(quoteOrderSchema.safeParse({}).success).toBe(false);
  });
});

describe("updateOrderSchema", () => {
  it("rejects an empty update", () => {
    expect(issues(updateOrderSchema.safeParse({}))).toEqual([": Nothing to update."]);
  });

  it("clears notes with null or blank text and accepts billing = same as shipping", () => {
    expect(updateOrderSchema.parse({ customerNotes: "  " })).toEqual({ customerNotes: null });
    expect(updateOrderSchema.parse({ internalNotes: null })).toEqual({ internalNotes: null });
    expect(updateOrderSchema.parse({ billingAddress: null })).toEqual({ billingAddress: null });
  });

  it("validates the same fields as create", () => {
    expect(updateOrderSchema.safeParse({ items: [] }).success).toBe(false);
    expect(
      updateOrderSchema.safeParse({
        items: [
          { variantId: VARIANT_A, quantity: 1 },
          { variantId: VARIANT_A, quantity: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(updateOrderSchema.safeParse({ shippingCharge: -1 }).success).toBe(false);
    expect(updateOrderSchema.safeParse({ placedAt: new Date(Date.now() + 3_600_000).toISOString() }).success).toBe(
      false,
    );
  });
});

describe("orderStatusChangeSchema", () => {
  it("accepts manual targets and trims notes", () => {
    expect(orderStatusChangeSchema.parse({ status: "CONFIRMED", note: "  Paid via UPI " })).toEqual({
      status: "CONFIRMED",
      note: "Paid via UPI",
      reason: undefined,
    });
    for (const status of ["PACKED", "SHIPPED", "DELIVERED"]) {
      expect(orderStatusChangeSchema.safeParse({ status }).success).toBe(true);
    }
  });

  it("never accepts RETURNED or PENDING (returns workflow / initial state only)", () => {
    expect(issues(orderStatusChangeSchema.safeParse({ status: "RETURNED" }))).toEqual([
      "status: Choose a valid status.",
    ]);
    expect(orderStatusChangeSchema.safeParse({ status: "PENDING" }).success).toBe(false);
  });

  it("requires a cancellation reason of at least 3 characters", () => {
    const expected = ["reason: Enter a cancellation reason (at least 3 characters)."];
    expect(issues(orderStatusChangeSchema.safeParse({ status: "CANCELLED" }))).toEqual(expected);
    expect(issues(orderStatusChangeSchema.safeParse({ status: "CANCELLED", reason: "  no  " }))).toEqual(expected);
    expect(orderStatusChangeSchema.parse({ status: "CANCELLED", reason: "  Out of stock " }).reason).toBe(
      "Out of stock",
    );
    expect(orderStatusChangeSchema.safeParse({ status: "CANCELLED", reason: "x".repeat(501) }).success).toBe(false);
    expect(orderStatusChangeSchema.safeParse({ status: "PACKED", note: "x".repeat(501) }).success).toBe(false);
  });
});

describe("listOrdersQuerySchema", () => {
  it("applies paging and sort defaults and treats empty filters as absent", () => {
    expect(
      listOrdersQuerySchema.parse({ status: "", paymentStatus: "", source: "", customerId: "", search: " " }),
    ).toEqual({
      page: 1,
      pageSize: 20,
      sort: "placed_desc",
      search: undefined,
      status: undefined,
      paymentStatus: undefined,
      source: undefined,
      customerId: undefined,
    });
    expect(
      listOrdersQuerySchema.parse({ page: "2", pageSize: "50", sort: "total_desc", status: "SHIPPED" }),
    ).toMatchObject({ page: 2, pageSize: 50, sort: "total_desc", status: "SHIPPED" });
  });

  it("rejects unknown filters values, bad dates and inverted ranges", () => {
    expect(listOrdersQuerySchema.safeParse({ status: "LOST" }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ sort: "name" }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ from: "2026-02-30" }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ customerId: "abc" }).success).toBe(false);
    expect(issues(listOrdersQuerySchema.safeParse({ from: "2026-11-27", to: "2026-11-26" }))).toEqual([
      "to: The end date must be on or after the start date.",
    ]);
    expect(listOrdersQuerySchema.safeParse({ from: "2026-11-26", to: "2026-11-26" }).success).toBe(true);
  });
});

describe("return schemas", () => {
  const returnBase = {
    type: "CUSTOMER_RETURN",
    reason: "Colour differs from the photo",
    items: [
      { orderItemId: ITEM_A, quantity: 2 },
      { orderItemId: ITEM_B, quantity: 1 },
    ],
  };

  it("validates the return lines", () => {
    expect(createReturnSchema.parse(returnBase).items).toHaveLength(2);
    expect(issues(createReturnSchema.safeParse({ ...returnBase, reason: "no" }))).toEqual([
      "reason: Enter a reason (at least 3 characters).",
    ]);
    expect(createReturnSchema.safeParse({ ...returnBase, type: "EXCHANGE" }).success).toBe(false);
    expect(issues(createReturnSchema.safeParse({ ...returnBase, items: [] }))).toEqual([
      "items: Select at least one item to return.",
    ]);
    expect(
      issues(
        createReturnSchema.safeParse({
          ...returnBase,
          items: [
            { orderItemId: ITEM_A, quantity: 1 },
            { orderItemId: ITEM_A, quantity: 1 },
          ],
        }),
      ),
    ).toEqual(["items.1.orderItemId: The same item is listed more than once."]);
    expect(createReturnSchema.safeParse({ ...returnBase, items: [{ orderItemId: ITEM_A, quantity: 0 }] }).success).toBe(
      false,
    );
  });

  it("checks an immediate inspection against the returned lines", () => {
    expect(
      createReturnSchema.safeParse({
        ...returnBase,
        receive: {
          items: [
            { orderItemId: ITEM_A, restockedQuantity: 1, damagedQuantity: 1 },
            { orderItemId: ITEM_B, restockedQuantity: 1, damagedQuantity: 0 },
          ],
        },
      }).success,
    ).toBe(true);
    expect(
      issues(
        createReturnSchema.safeParse({
          ...returnBase,
          receive: { items: [{ orderItemId: ITEM_A, restockedQuantity: 2, damagedQuantity: 1 }] },
        }),
      ),
    ).toEqual([
      "receive.items.0: 2 unit(s) were returned: record each one as restocked or damaged (got 3).",
      "receive.items: Record the inspection result for every returned item.",
    ]);
  });

  it("validates receive and cancel payloads", () => {
    expect(receiveReturnSchema.safeParse({ items: [] }).success).toBe(false);
    expect(
      receiveReturnSchema.safeParse({ items: [{ orderItemId: ITEM_A, restockedQuantity: -1, damagedQuantity: 3 }] })
        .success,
    ).toBe(false);
    expect(
      receiveReturnSchema.parse({
        items: [{ orderItemId: ITEM_A, restockedQuantity: 0, damagedQuantity: 2 }],
        notes: " ",
      }),
    ).toEqual({ items: [{ orderItemId: ITEM_A, restockedQuantity: 0, damagedQuantity: 2 }], notes: undefined });
    expect(issues(cancelReturnSchema.safeParse({}))).toEqual(["reason: Enter a reason."]);
    expect(cancelReturnSchema.parse({ reason: " Customer kept it " })).toEqual({ reason: "Customer kept it" });
  });
});
