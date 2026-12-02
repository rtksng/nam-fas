import { beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { BusinessRuleError } from "@/lib/errors";
import { listOrdersQuerySchema, type UpdateOrderInput, updateOrderSchema } from "@/modules/orders/orders.schemas";
import { getOrder, listOrders, updateOrder } from "@/modules/orders/orders.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeCustomer, makeProduct, makeVariant } from "../helpers/factories";
import { advanceOrder, historyOf, inventoryOf, placeOrder, recordTestPayment } from "../helpers/orders-helpers";

type Ctx = Awaited<ReturnType<typeof adminContext>>;

const newAddress = {
  name: "Priya S",
  phone: "+91 90000 44444",
  line1: "7 Lake View",
  landmark: "Opp. temple",
  city: "Mysuru",
  state: "Karnataka",
  pincode: "570001",
};

function edit(orderId: string, input: UpdateOrderInput, ctx: Ctx) {
  return updateOrder(orderId, updateOrderSchema.parse(input), ctx);
}

beforeEach(async () => {
  await ensureSettings();
});

describe("historical data preservation", () => {
  it("keeps order prices, names and customer details when the catalogue or customer changes later", async () => {
    const ctx = await adminContext();
    const { product, variant: defaultVariant } = await makeProduct({
      name: "Mysore Silk",
      sellingPrice: 120_000,
      mrp: 150_000,
      costPrice: 70_000,
      taxRateBps: 500,
      hsnCode: "5007",
      stock: 5,
    });
    const { product: other } = await makeProduct({
      name: "Paithani",
      stock: 0,
      sellingPrice: 90_000,
      costPrice: 50_000,
    });
    const green = await makeVariant(other.id, { name: "Green", sku: "PAITHANI-GREEN", stock: 3 });
    const customer = await makeCustomer({ name: "Lakshmi Rao", phone: "+919845012345", email: "lakshmi@example.com" });

    const pending = await placeOrder(ctx, [{ variantId: defaultVariant.id, quantity: 1 }], { customerId: customer.id });
    const confirmed = await placeOrder(
      ctx,
      [
        { variantId: defaultVariant.id, quantity: 2 },
        { variantId: green.id, quantity: 1 },
      ],
      { customerId: customer.id, confirm: true },
    );
    const before = { pending: await getOrder(pending.id), confirmed: await getOrder(confirmed.id) };

    await db.product.update({
      where: { id: product.id },
      data: {
        name: "Mysore Silk (New)",
        sellingPrice: 140_000,
        finalPrice: 126_000,
        discountType: "PERCENTAGE",
        discountValue: 1_000,
        costPrice: 90_000,
        taxRateBps: 1_200,
        hsnCode: "5208",
      },
    });
    await db.product.update({ where: { id: other.id }, data: { name: "Paithani Royal" } });
    await db.productVariant.update({
      where: { id: green.id },
      data: { name: "Parrot Green", sku: "PAITHANI-PG", sellingPrice: 99_000 },
    });
    await db.customer.update({
      where: { id: customer.id },
      data: { name: "Lakshmi R. Iyer", phone: "+919000055555", email: "lakshmi.iyer@example.com" },
    });

    const after = { pending: await getOrder(pending.id), confirmed: await getOrder(confirmed.id) };
    expect(after.pending).toEqual(before.pending);
    expect(after.confirmed).toEqual(before.confirmed);
    expect(after.confirmed.customer).toEqual({
      id: customer.id,
      name: "Lakshmi Rao",
      phone: "+919845012345",
      email: "lakshmi@example.com",
    });
    expect(after.confirmed.items.find((item) => item.variantId === green.id)).toMatchObject({
      productName: "Paithani",
      variantName: "Green",
      sku: "PAITHANI-GREEN",
      unitPrice: 90_000,
      unitCost: 50_000,
    });
    expect(after.confirmed.items.find((item) => item.variantId === defaultVariant.id)).toMatchObject({
      productName: "Mysore Silk",
      unitPrice: 120_000,
      unitFinalPrice: 120_000,
      unitCost: 70_000,
      hsnCode: "5007",
    });

    const list = await listOrders(listOrdersQuerySchema.parse({ customerId: customer.id }));
    expect(list.data.map((row) => row.customer.name)).toEqual(["Lakshmi Rao", "Lakshmi Rao"]);

    // A later status change does not re-price either.
    const packed = await advanceOrder(ctx, confirmed.id, "PACKED");
    expect(packed.items).toEqual(before.confirmed.items);
    expect(packed.grandTotal).toBe(before.confirmed.grandTotal);
  });
});

describe("editing a PENDING order", () => {
  it("re-prices items from the current catalogue and recalculates every total", async () => {
    const ctx = await adminContext();
    const { product: silk, variant: a } = await makeProduct({ sellingPrice: 100_000, stock: 5 });
    const { variant: b } = await makeProduct({ sellingPrice: 50_000, costPrice: 20_000, stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: a.id, quantity: 1 }], { shippingCharge: 5_000 });
    expect(order.grandTotal).toBe(105_000);

    // Catalogue price changes after the order was taken.
    await db.product.update({ where: { id: silk.id }, data: { sellingPrice: 110_000, finalPrice: 110_000 } });

    // A notes-only edit does not touch prices.
    const notes = await edit(order.id, { internalNotes: "Wants it before Diwali" }, ctx);
    expect(notes).toMatchObject({ internalNotes: "Wants it before Diwali", grandTotal: 105_000 });
    expect(notes.items[0]).toMatchObject({ unitPrice: 100_000 });

    const updated = await edit(
      order.id,
      {
        items: [
          { variantId: a.id, quantity: 2 },
          { variantId: b.id, quantity: 1 },
        ],
        orderDiscount: { type: "FIXED", value: 10_000 },
        shippingCharge: 0,
        source: "TELEPHONE",
        paymentMode: "COD",
      },
      ctx,
    );
    expect(updated).toMatchObject({
      status: "PENDING",
      source: "TELEPHONE",
      paymentMode: "COD",
      itemsSubtotal: 270_000,
      orderDiscountType: "FIXED",
      orderDiscountAmount: 10_000,
      shippingCharge: 0,
      grandTotal: 260_000,
      totalCost: 2 * 80_000 + 20_000,
    });
    expect(updated.items).toHaveLength(2);
    expect(updated.items.find((item) => item.variantId === a.id)).toMatchObject({ quantity: 2, unitPrice: 110_000 });
    expect(updated.items.reduce((sum, item) => sum + item.orderDiscountShare, 0)).toBe(10_000);
    // No stock is touched by editing a pending order and no status step is recorded.
    expect(await inventoryOf(a.id)).toMatchObject({ reservedQuantity: 0, physicalQuantity: 5 });
    expect(await historyOf(order.id)).toHaveLength(1);

    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: "order.updated", entityId: order.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    expect(audit.summary).toBe(
      `Updated order ${order.orderNumber}: items, order discount, shipping charge, order source, payment mode`,
    );
    expect(audit.changes).toMatchObject({ grandTotal: { from: 105_000, to: 260_000 } });

    // Confirming afterwards reserves the edited quantities.
    await advanceOrder(ctx, order.id, "CONFIRMED");
    expect(await inventoryOf(a.id)).toMatchObject({ reservedQuantity: 2 });
    expect(await inventoryOf(b.id)).toMatchObject({ reservedQuantity: 1 });
  });

  it("never lets the total fall below the amount already paid", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }]);
    await recordTestPayment(order.id, 150_000);

    const shrink = edit(order.id, { items: [{ variantId: variant.id, quantity: 1 }] }, ctx);
    await expect(shrink).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(shrink).rejects.toThrow(/would be less than the ₹1,500.00 already paid/);
    await expect(shrink.catch((error: BusinessRuleError) => error.details)).resolves.toEqual({
      grandTotal: 100_000,
      amountPaid: 150_000,
    });
    await expect(edit(order.id, { orderDiscount: { type: "PERCENTAGE", value: 5_000 } }, ctx)).rejects.toBeInstanceOf(
      BusinessRuleError,
    );
    const unchanged = await getOrder(order.id);
    expect(unchanged).toMatchObject({ grandTotal: 200_000, paymentStatus: "PARTIALLY_PAID" });
    expect(unchanged.items[0]?.quantity).toBe(2);

    // Lowering it to exactly the amount paid is fine and settles the payment status.
    const exact = await edit(order.id, { orderDiscount: { type: "FIXED", value: 50_000 } }, ctx);
    expect(exact).toMatchObject({ grandTotal: 150_000, amountPaid: 150_000, paymentStatus: "PAID" });
    expect(exact.paymentSummary).toMatchObject({ balanceDue: 0, paymentStatus: "PAID" });

    // Raising the total again re-opens the balance.
    const raised = await edit(order.id, { orderDiscount: { type: "NONE" }, shippingCharge: 10_000 }, ctx);
    expect(raised).toMatchObject({ grandTotal: 210_000, paymentStatus: "PARTIALLY_PAID" });
    expect(raised.paymentSummary.balanceDue).toBe(60_000);
  });

  it("rejects items that can no longer be sold", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const { product: drafted, variant: other } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await db.product.update({ where: { id: drafted.id }, data: { status: "DRAFT" } });
    await expect(
      edit(
        order.id,
        {
          items: [
            { variantId: variant.id, quantity: 1 },
            { variantId: other.id, quantity: 1 },
          ],
        },
        ctx,
      ),
    ).rejects.toThrow(/not available for sale/);
  });
});

describe("editing after confirmation", () => {
  it("rejects item and pricing changes on CONFIRMED/PACKED orders with a clear message", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { confirm: true });

    const itemsEdit = edit(order.id, { items: [{ variantId: variant.id, quantity: 3 }] }, ctx);
    await expect(itemsEdit).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(itemsEdit).rejects.toThrow(
      "The items cannot be changed because the order is confirmed. Only the shipping and billing addresses, customer notes and internal notes can be changed after confirmation.",
    );
    await expect(itemsEdit.catch((error: BusinessRuleError) => error.details)).resolves.toEqual({ fields: ["items"] });

    await advanceOrder(ctx, order.id, "PACKED");
    await expect(edit(order.id, { shippingCharge: 1_000, paymentMode: "COD" }, ctx)).rejects.toThrow(
      "The shipping charge and payment mode cannot be changed because the order is packed.",
    );
    // A mixed request is rejected as a whole.
    await expect(edit(order.id, { shippingAddress: newAddress, source: "OFFLINE" }, ctx)).rejects.toBeInstanceOf(
      BusinessRuleError,
    );
    expect((await getOrder(order.id)).shippingAddress.line1).toBe("12 MG Road");
    expect(await inventoryOf(variant.id)).toMatchObject({ reservedQuantity: 2 });
  });

  it("accepts unchanged values, addresses and notes on a CONFIRMED order", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], {
      confirm: true,
      shippingCharge: 5_000,
      billingAddress: newAddress,
    });

    // Re-submitting the whole form with unchanged items/charges is not an item change.
    const resubmitted = await edit(
      order.id,
      {
        items: [{ variantId: variant.id, quantity: 2 }],
        shippingCharge: 5_000,
        orderDiscount: { type: "NONE" },
        source: "WHATSAPP",
        paymentMode: "PREPAID",
        customerNotes: "Leave with the neighbour",
      },
      ctx,
    );
    expect(resubmitted.customerNotes).toBe("Leave with the neighbour");

    const moved = await edit(
      order.id,
      { shippingAddress: newAddress, billingAddress: null, internalNotes: "Address corrected" },
      ctx,
    );
    expect(moved).toMatchObject({
      status: "CONFIRMED",
      shippingAddress: {
        name: "Priya S",
        phone: "+919000044444",
        line1: "7 Lake View",
        landmark: "Opp. temple",
        city: "Mysuru",
        state: "Karnataka",
        pincode: "570001",
        country: "India",
      },
      billingAddress: null,
      internalNotes: "Address corrected",
      grandTotal: order.grandTotal,
    });
    expect(moved.shippingAddress).not.toHaveProperty("line2");

    const cleared = await edit(order.id, { customerNotes: "", internalNotes: null }, ctx);
    expect(cleared).toMatchObject({ customerNotes: null, internalNotes: null });

    const audits = await db.auditLog.findMany({
      where: { action: "order.updated", entityId: order.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(audits.map((audit) => audit.summary)).toEqual([
      `Updated order ${order.orderNumber}: customer notes`,
      `Updated order ${order.orderNumber}: shipping address, billing address, internal notes`,
      `Updated order ${order.orderNumber}: customer notes, internal notes`,
    ]);
    expect(JSON.stringify(audits)).not.toMatch(/Lake View|90000 ?44444|Mysuru|neighbour/);
  });

  it("allows only internal notes once the order is shipped, delivered or cancelled", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const shipped = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { confirm: true });
    await advanceOrder(ctx, shipped.id, "SHIPPED");

    await expect(edit(shipped.id, { shippingAddress: newAddress }, ctx)).rejects.toThrow(
      "The shipping address cannot be changed because the order is shipped. Only internal notes can be changed now.",
    );
    await expect(edit(shipped.id, { customerNotes: "Too late" }, ctx)).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(edit(shipped.id, { internalNotes: "Courier: DTDC" }, ctx)).resolves.toMatchObject({
      internalNotes: "Courier: DTDC",
      editability: { items: false, addresses: false, internalNotes: true },
    });

    const cancelled = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }]);
    await advanceOrder(ctx, cancelled.id, { status: "CANCELLED", reason: "Customer unreachable" });
    await expect(edit(cancelled.id, { internalNotes: "Tried calling twice" }, ctx)).resolves.toMatchObject({
      internalNotes: "Tried calling twice",
    });
    await expect(edit(cancelled.id, { items: [{ variantId: variant.id, quantity: 2 }] }, ctx)).rejects.toThrow(
      /Only internal notes can be changed now/,
    );
  });

  it("writes nothing for an update that changes nothing", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { internalNotes: "VIP" });
    const result = await edit(order.id, { internalNotes: "VIP", items: [{ variantId: variant.id, quantity: 1 }] }, ctx);
    expect(result.updatedAt).toBe(order.updatedAt);
    expect(await db.auditLog.count({ where: { action: "order.updated" } })).toBe(0);
  });
});
