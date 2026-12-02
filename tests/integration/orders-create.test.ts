import { beforeEach, describe, expect, it } from "vitest";

import { zonedYear } from "@/lib/datetime";
import { db } from "@/lib/db";
import { BusinessRuleError, InsufficientStockError, NotFoundError, ValidationError } from "@/lib/errors";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import { DuplicateCustomerError } from "@/modules/customers/customers.core";
import { quoteOrderSchema } from "@/modules/orders/orders.schemas";
import { createOrder, getOrder, quoteOrder } from "@/modules/orders/orders.service";

import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeCustomer, makeProduct, makeVariant } from "../helpers/factories";
import { historyOf, inventoryOf, movementsOf, orderInput, placeOrder } from "../helpers/orders-helpers";

const GSTIN = "29ABCDE1234F1Z5";

async function setDefaultShippingCharge(paise: number) {
  await db.businessSettings.update({ where: { id: 1 }, data: { defaultShippingCharge: paise } });
}

/** Creates an order with a fixed placedAt (bypassing the schema's "within a year" bound). */
async function createAt(ctx: Awaited<ReturnType<typeof adminContext>>, variantId: string, placedAt: Date) {
  const input = orderInput({ customerId: (await makeCustomer()).id, items: [{ variantId, quantity: 1 }] });
  input.placedAt = placedAt;
  return (await createOrder(input, ctx)).data;
}

beforeEach(async () => {
  await ensureSettings();
});

describe("createOrder", () => {
  it("creates a pending order priced from the catalogue with order-time snapshots", async () => {
    const ctx = await adminContext();
    const { product: silk, variant: silkDefault } = await makeProduct({
      name: "Kanjivaram Silk",
      sellingPrice: 150_000,
      mrp: 200_000,
      discountType: "PERCENTAGE",
      discountValue: 1_000,
      costPrice: 80_000,
      taxRateBps: 500,
      hsnCode: "5007",
      stock: 10,
    });
    const { product: banarasi } = await makeProduct({
      name: "Banarasi Georgette",
      sellingPrice: 100_000,
      mrp: 120_000,
      discountType: "FIXED",
      discountValue: 5_000,
      costPrice: 60_000,
      hsnCode: null,
      stock: 0,
    });
    const maroon = await makeVariant(banarasi.id, {
      name: "Maroon",
      sellingPrice: 110_000,
      costPrice: 65_000,
      stock: 4,
    });
    const customer = await makeCustomer({ name: "Priya Sharma", phone: "+919811122233", email: "priya@example.com" });

    const result = await createOrder(
      orderInput({
        customerId: customer.id,
        items: [
          { variantId: silkDefault.id, quantity: 2 },
          { variantId: maroon.id, quantity: 1 },
        ],
        billingAddress: {
          name: "Priya Sharma",
          phone: "+91 98111 22233",
          line1: "4 Residency Road",
          city: "Chennai",
          state: "tamil nadu",
          pincode: "600001",
        },
        source: "INSTAGRAM",
        paymentMode: "COD",
        customerNotes: "Please call before delivery",
        internalNotes: "Repeat customer",
      }),
      ctx,
    );
    expect(result).toMatchObject({ replayed: false, status: 201 });
    const order = result.data;

    expect(order.orderNumber).toBe(`ORD-${zonedYear(new Date(), "Asia/Kolkata")}-00001`);
    expect(order).toMatchObject({
      status: "PENDING",
      paymentStatus: "UNPAID",
      paymentMode: "COD",
      source: "INSTAGRAM",
      shipmentStatus: null,
      customer: { id: customer.id, name: "Priya Sharma", phone: "+919811122233", email: "priya@example.com" },
      shippingAddress: {
        name: "Priya Sharma",
        phone: "+919876543210",
        line1: "12 MG Road",
        line2: "Near City Mall",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        country: "India",
      },
      billingAddress: { line1: "4 Residency Road", state: "Tamil Nadu", phone: "+919811122233", country: "India" },
      itemsSubtotal: 375_000,
      orderDiscountType: "NONE",
      orderDiscountAmount: 0,
      shippingCharge: 0,
      taxTotal: 0,
      grandTotal: 375_000,
      totalCost: 225_000,
      amountPaid: 0,
      gstApplicable: false,
      customerNotes: "Please call before delivery",
      internalNotes: "Repeat customer",
      confirmedAt: null,
    });
    expect(order.billingAddress).not.toHaveProperty("landmark");

    expect(order.items).toHaveLength(2);
    const silkLine = order.items.find((item) => item.variantId === silkDefault.id);
    const maroonLine = order.items.find((item) => item.variantId === maroon.id);
    expect(silkLine).toMatchObject({
      productId: silk.id,
      variantId: silkDefault.id,
      productName: "Kanjivaram Silk",
      variantName: null,
      sku: silkDefault.sku,
      hsnCode: "5007",
      quantity: 2,
      unitMrp: 200_000,
      unitPrice: 150_000,
      unitDiscount: 15_000,
      unitFinalPrice: 135_000,
      unitCost: 80_000,
      lineSubtotal: 270_000,
      orderDiscountShare: 0,
      lineTotal: 270_000,
      taxRateBps: 0,
      taxAmount: 0,
      taxableValue: 270_000,
      returnedQuantity: 0,
      returnableQuantity: 2,
    });
    expect(maroonLine).toMatchObject({
      productId: banarasi.id,
      variantId: maroon.id,
      productName: "Banarasi Georgette",
      variantName: "Maroon",
      sku: maroon.sku,
      hsnCode: null,
      unitMrp: 120_000,
      unitPrice: 110_000,
      unitDiscount: 5_000,
      unitFinalPrice: 105_000,
      unitCost: 65_000,
      lineSubtotal: 105_000,
    });

    // One history entry, no stock movement while PENDING.
    const history = await historyOf(order.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      fromStatus: null,
      toStatus: "PENDING",
      adminId: ctx.adminId,
      note: "Order created",
    });
    expect(await movementsOf(order.id)).toHaveLength(0);
    expect(await inventoryOf(silkDefault.id)).toMatchObject({ physicalQuantity: 10, reservedQuantity: 0 });

    // Audit entry without customer PII.
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "order.created", entityId: order.id } });
    expect(audit.summary).toContain(order.orderNumber);
    const auditText = JSON.stringify(audit);
    for (const pii of ["Priya", "9811122233", "9876543210", "MG Road", "priya@example.com"]) {
      expect(auditText).not.toContain(pii);
    }
  });

  it("allocates the order discount with the largest-remainder method and computes included GST", async () => {
    await ensureSettings({ gstRegistered: true, gstin: GSTIN });
    const ctx = await adminContext();
    const { variant: a } = await makeProduct({ sellingPrice: 100_000, mrp: 100_000, taxRateBps: 500, stock: 5 });
    const { variant: b } = await makeProduct({ sellingPrice: 50_000, mrp: 60_000, taxRateBps: 1_200, stock: 5 });

    const order = await placeOrder(
      ctx,
      [
        { variantId: a.id, quantity: 1 },
        { variantId: b.id, quantity: 1 },
      ],
      { orderDiscount: { type: "FIXED", value: 10_001 }, shippingCharge: 7_500 },
    );

    expect(order).toMatchObject({
      gstApplicable: true,
      itemsSubtotal: 150_000,
      orderDiscountType: "FIXED",
      orderDiscountValue: 10_001,
      orderDiscountAmount: 10_001,
      shippingCharge: 7_500,
      grandTotal: 147_499,
      taxTotal: 9_444,
    });
    const lineA = order.items.find((item) => item.variantId === a.id)!;
    const lineB = order.items.find((item) => item.variantId === b.id)!;
    // 10 001 split 2:1 → 6 667.33 / 3 333.67: the spare paisa goes to the larger remainder (line B).
    expect(lineA).toMatchObject({
      orderDiscountShare: 6_667,
      lineTotal: 93_333,
      taxRateBps: 500,
      taxAmount: 4_444,
      taxableValue: 88_889,
    });
    expect(lineB).toMatchObject({
      orderDiscountShare: 3_334,
      lineTotal: 46_666,
      taxRateBps: 1_200,
      taxAmount: 5_000,
      taxableValue: 41_666,
    });

    const percentage = await placeOrder(ctx, [{ variantId: a.id, quantity: 3 }], {
      orderDiscount: { type: "PERCENTAGE", value: 1_250 },
      shippingCharge: 0,
    });
    // 12.5 % of ₹3,000 = ₹375; GST 5 % included in ₹2,625.
    expect(percentage).toMatchObject({
      itemsSubtotal: 300_000,
      orderDiscountType: "PERCENTAGE",
      orderDiscountValue: 1_250,
      orderDiscountAmount: 37_500,
      grandTotal: 262_500,
      taxTotal: 12_500,
    });
  });

  it("applies no GST when the business is not registered", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ sellingPrice: 100_000, taxRateBps: 1_200, stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }]);
    expect(order).toMatchObject({ gstApplicable: false, taxTotal: 0, grandTotal: 200_000 });
    expect(order.items[0]).toMatchObject({ taxRateBps: 0, taxAmount: 0, taxableValue: 200_000 });
  });

  it("uses the default shipping charge from settings unless the order sets one", async () => {
    const ctx = await adminContext();
    await setDefaultShippingCharge(9_900);
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 5 });
    const defaulted = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    expect(defaulted).toMatchObject({ shippingCharge: 9_900, grandTotal: 109_900 });
    const free = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { shippingCharge: 0 });
    expect(free).toMatchObject({ shippingCharge: 0, grandTotal: 100_000 });
  });

  it("numbers orders per business-local year, also around New Year in Asia/Kolkata", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 10 });

    // 31 Dec 2025 23:59:59 IST and 1 Jan 2026 00:00:00 IST.
    const lastSecondOf2025 = await createAt(ctx, variant.id, new Date("2025-12-31T18:29:59.000Z"));
    const firstSecondOf2026 = await createAt(ctx, variant.id, new Date("2025-12-31T18:30:00.000Z"));
    const secondOf2026 = await createAt(ctx, variant.id, new Date("2026-03-15T06:00:00.000Z"));
    expect(lastSecondOf2025.orderNumber).toBe("ORD-2025-00001");
    expect(firstSecondOf2026.orderNumber).toBe("ORD-2026-00001");
    expect(secondOf2026.orderNumber).toBe("ORD-2026-00002");
    expect(firstSecondOf2026.placedAt).toBe("2025-12-31T18:30:00.000Z");

    // The year follows the configured business time zone.
    await db.businessSettings.update({ where: { id: 1 }, data: { timeZone: "UTC" } });
    const utcOrder = await createAt(ctx, variant.id, new Date("2025-12-31T20:00:00.000Z"));
    expect(utcOrder.orderNumber).toBe("ORD-2025-00002");
  });

  it("creates a new customer, rejects duplicates with 409 and accepts them when allowed", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const existing = await makeCustomer({ name: "Meera Iyer", phone: "+919812345678", email: "meera@example.com" });

    const duplicate = placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      newCustomer: { name: "Meera K", phone: "098123 45678" },
    });
    await expect(duplicate).rejects.toBeInstanceOf(DuplicateCustomerError);
    const error = (await duplicate.catch((caught: unknown) => caught)) as DuplicateCustomerError;
    expect(error).toMatchObject({ status: 409, code: "DUPLICATE_CUSTOMER" });
    expect(error.details).toMatchObject({ matches: [{ id: existing.id, matchedOn: ["phone"] }] });
    expect(await db.order.count()).toBe(0);
    expect(await db.customer.count()).toBe(1);

    const byEmail = placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      newCustomer: { name: "Meera", phone: "9000000001", email: "MEERA@example.com" },
    });
    await expect(byEmail).rejects.toBeInstanceOf(DuplicateCustomerError);

    const allowed = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      newCustomer: { name: "Meera K", phone: "098123 45678", allowDuplicate: true },
    });
    expect(allowed.customer.id).not.toBe(existing.id);
    expect(allowed.customer).toMatchObject({ name: "Meera K", phone: "+919812345678", email: null });
    expect(await db.customer.count({ where: { phone: "+919812345678" } })).toBe(2);

    const fresh = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      newCustomer: { name: "Kavya", phone: "+91 90000 11111", email: "Kavya@Example.com" },
    });
    expect(fresh.customer).toMatchObject({ name: "Kavya", phone: "+919000011111", email: "kavya@example.com" });

    const audits = await db.auditLog.findMany({ where: { action: "customer.created" } });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toMatch(/Meera|Kavya|9812345678|9000011111|kavya@/);
  });

  it("saves the shipping address on the customer when asked, without duplicates", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 10 });
    const customer = await makeCustomer();

    await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { customerId: customer.id, saveAddress: true });
    await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { customerId: customer.id, saveAddress: true });
    await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      customerId: customer.id,
      shippingAddress: {
        name: "Office",
        phone: "9876500000",
        line1: "1 Tech Park",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
      },
    });
    const addresses = await db.customerAddress.findMany({ where: { customerId: customer.id } });
    expect(addresses).toHaveLength(1);
    expect(addresses[0]).toMatchObject({
      name: "Priya Sharma",
      phone: "+919876543210",
      line1: "12 MG Road",
      line2: "Near City Mall",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      country: "India",
      isDefault: true,
    });

    const withNewCustomer = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      newCustomer: { name: "Anita", phone: "9000022222" },
      saveAddress: true,
    });
    expect(await db.customerAddress.count({ where: { customerId: withNewCustomer.customer.id } })).toBe(1);
  });

  it("replays an idempotent create and rejects the same key with a different request", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const input = orderInput({
      customerId: (await makeCustomer()).id,
      items: [{ variantId: variant.id, quantity: 2 }],
      confirm: true,
    });
    const key = idempotency("orders.create");

    const first = await createOrder(input, ctx, { idempotency: key });
    const second = await createOrder(input, ctx, { idempotency: key });
    expect(first.replayed).toBe(false);
    expect(second).toMatchObject({ replayed: true, status: 201 });
    expect(second.data).toEqual(first.data);
    expect(await db.order.count()).toBe(1);
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 5,
      reservedQuantity: 2,
      availableQuantity: 3,
    });
    expect(await db.inventoryMovement.count({ where: { type: "ORDER_RESERVATION" } })).toBe(1);

    await expect(
      createOrder(input, ctx, { idempotency: { ...key, requestHash: "different-body" } }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
    // The same key in another scope is independent.
    const otherScope = await createOrder({ ...input, confirm: false }, ctx, {
      idempotency: { ...key, scope: "orders.other" },
    });
    expect(otherScope.replayed).toBe(false);
    expect(await db.order.count()).toBe(2);
  });

  it("creates and confirms atomically, and creates nothing (not even a number) when stock is short", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 3 });

    const confirmed = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { confirm: true });
    expect(confirmed).toMatchObject({
      status: "CONFIRMED",
      allowedTransitions: ["PACKED", "SHIPPED", "DELIVERED", "CANCELLED"],
    });
    expect(confirmed.confirmedAt).not.toBeNull();
    expect((await historyOf(confirmed.id)).map((row) => [row.fromStatus, row.toStatus])).toEqual([
      [null, "PENDING"],
      ["PENDING", "CONFIRMED"],
    ]);
    expect(await inventoryOf(variant.id)).toMatchObject({
      physicalQuantity: 3,
      reservedQuantity: 2,
      availableQuantity: 1,
    });

    const customersBefore = await db.customer.count();
    await expect(
      placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], {
        confirm: true,
        newCustomer: { name: "Late Buyer", phone: "9000033333" },
      }),
    ).rejects.toBeInstanceOf(InsufficientStockError);
    expect(await db.order.count()).toBe(1);
    expect(await db.customer.count()).toBe(customersBefore);
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 2, availableQuantity: 1 });

    // Order numbers stay gapless: the failed attempt did not consume one.
    const next = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }]);
    expect(next.orderNumber.endsWith("-00002")).toBe(true);
  });

  it("rejects unknown variants, unsellable products, unknown customers and invalid discounts", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ sellingPrice: 50_000, stock: 5 });
    const { variant: draft } = await makeProduct({ status: "DRAFT", stock: 5 });
    const { product: withVariants } = await makeProduct({ stock: 0 });
    const archived = await makeVariant(withVariants.id, { name: "Teal", stock: 3 });
    await db.productVariant.update({
      where: { id: archived.id },
      data: { status: "ARCHIVED", archivedAt: new Date() },
    });
    const { variant: inactiveProduct } = await makeProduct({ status: "INACTIVE", stock: 5 });

    const unknown = placeOrder(ctx, [
      { variantId: variant.id, quantity: 1 },
      { variantId: "01960000-0000-7000-8000-0000000000ff", quantity: 1 },
    ]);
    await expect(unknown).rejects.toBeInstanceOf(ValidationError);
    await expect(unknown.catch((error: ValidationError) => error.details)).resolves.toEqual({
      issues: [{ path: "items.1.variantId", message: "This item no longer exists." }],
    });

    await expect(placeOrder(ctx, [{ variantId: draft.id, quantity: 1 }])).rejects.toThrow(/not available for sale/);
    await expect(placeOrder(ctx, [{ variantId: archived.id, quantity: 1 }])).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(
      placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { customerId: "01960000-0000-7000-8000-0000000000ee" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const discount = placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      orderDiscount: { type: "FIXED", value: 50_000 },
    });
    await expect(discount).rejects.toBeInstanceOf(ValidationError);
    await expect(discount.catch((error: ValidationError) => error.details)).resolves.toEqual({
      issues: [{ path: "orderDiscount", message: "Order discount must be less than the items subtotal." }],
    });
    expect(await db.order.count()).toBe(0);

    // INACTIVE products (hidden from the storefront) can still be sold manually.
    await expect(placeOrder(ctx, [{ variantId: inactiveProduct.id, quantity: 1 }])).resolves.toMatchObject({
      status: "PENDING",
    });
  });

  it("returns the created order from getOrder unchanged", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const created = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    expect(await getOrder(created.id)).toEqual(created);
  });
});

describe("quoteOrder", () => {
  it("previews server-side totals with stock and sellability warnings, without writing", async () => {
    await setDefaultShippingCharge(5_000);
    const { variant: lowStock } = await makeProduct({ name: "Chanderi Cotton", sellingPrice: 80_000, stock: 1 });
    const { variant: draft } = await makeProduct({
      name: "Draft Saree",
      sellingPrice: 40_000,
      status: "DRAFT",
      stock: 9,
    });
    const { variant: plenty } = await makeProduct({ sellingPrice: 20_000, stock: 9 });

    const quote = await quoteOrder(
      quoteOrderSchema.parse({
        items: [
          { variantId: lowStock.id, quantity: 2 },
          { variantId: draft.id, quantity: 1 },
          { variantId: plenty.id, quantity: 3 },
        ],
        orderDiscount: { type: "PERCENTAGE", value: 1_000 },
      }),
    );

    expect(quote).toMatchObject({
      itemsSubtotal: 260_000,
      orderDiscountAmount: 26_000,
      shippingCharge: 5_000,
      grandTotal: 239_000,
      gstApplicable: false,
      taxTotal: 0,
    });
    expect(quote.lines.map((line) => [line.variantId, line.availableStock, line.sellable])).toEqual([
      [lowStock.id, 1, true],
      [draft.id, 9, false],
      [plenty.id, 9, true],
    ]);
    expect(quote.lines.reduce((sum, line) => sum + line.orderDiscountShare, 0)).toBe(26_000);
    expect(quote.warnings).toEqual([
      {
        code: "INSUFFICIENT_STOCK",
        variantId: lowStock.id,
        sku: lowStock.sku,
        requested: 2,
        available: 1,
        message: 'Only 1 unit(s) of "Chanderi Cotton" are available (requested 2).',
      },
      {
        code: "NOT_SELLABLE",
        variantId: draft.id,
        sku: draft.sku,
        requested: 1,
        available: 9,
        message: '"Draft Saree" is not available for sale.',
      },
    ]);

    expect(await db.order.count()).toBe(0);
    expect(await db.inventoryMovement.count({ where: { type: { not: "OPENING_STOCK" } } })).toBe(0);
  });

  it("includes GST in the preview when the business is registered", async () => {
    await ensureSettings({ gstRegistered: true, gstin: GSTIN });
    const { variant } = await makeProduct({ sellingPrice: 105_000, mrp: 105_000, taxRateBps: 500, stock: 2 });
    const quote = await quoteOrder(
      quoteOrderSchema.parse({ items: [{ variantId: variant.id, quantity: 1 }], shippingCharge: 0 }),
    );
    expect(quote).toMatchObject({ gstApplicable: true, taxTotal: 5_000, grandTotal: 105_000, warnings: [] });
    expect(quote.lines[0]).toMatchObject({ taxRateBps: 500, taxAmount: 5_000, taxableValue: 100_000 });
  });
});
