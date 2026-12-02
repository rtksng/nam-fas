import { describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { BusinessRuleError, ValidationError } from "@/lib/errors";
import { issueInvoice } from "@/modules/invoices/invoices.service";
import { COD_FEE_ONLY_FOR_COD, quoteOrderSchema, updateOrderSchema } from "@/modules/orders/orders.schemas";
import { getOrder, quoteOrder, updateOrder } from "@/modules/orders/orders.service";
import { updateSettingsSchema } from "@/modules/settings/settings.schemas";
import { getSettings, getShopRules, updateSettings } from "@/modules/settings/settings.service";
import { DEFAULT_SHOP_RULES } from "@/modules/settings/shop-rules";
import { createShipment } from "@/modules/shipping/shipping.service";

import { STORE_COLUMN_READS } from "../../scripts/db/roles.mjs";
import { adminContext } from "../helpers/context";
import { queryAsOwner } from "../helpers/db";
import { ensureSettings, makeProduct } from "../helpers/factories";
import { advanceOrder, placeOrder } from "../helpers/orders-helpers";

/** Settings → Shop rules, and how new and existing orders follow them (docs/storefront-plan.md §3). */

const RULES = { defaultShippingCharge: 9_900, freeShippingFrom: 300_000, codEnabled: true, codFee: 3_900 };

/** A ₹1,500 saree: 1 unit stays below the ₹3,000 free-shipping amount, 2 units reach it. */
async function saree() {
  const { variant } = await makeProduct({ sellingPrice: 150_000, mrp: 200_000, stock: 20, taxRateBps: 500 });
  return variant.id;
}

async function sqlStateOf(sql: string): Promise<string | null> {
  try {
    await queryAsOwner(sql);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

const quote = (input: Record<string, unknown>) => quoteOrder(quoteOrderSchema.parse(input));
const changeSettings = async (input: Record<string, unknown>) =>
  updateSettings(updateSettingsSchema.parse(input), await adminContext());

describe("Settings → Shop rules", () => {
  it("start with the owner's decisions and are read in one place", async () => {
    const settings = await getSettings();
    expect(settings).toMatchObject({
      codEnabled: true,
      codFee: 3_900,
      freeShippingFrom: 300_000,
      codMaxOrderTotal: 1_000_000,
      codMaxOpenOrders: 2,
      unpaidHoldMinutes: 30,
      unpaidMaxOpenOrders: 2,
      fewLeftAt: 3,
      returnWindowDays: 3,
      autoInvoices: true,
    });
    expect(await getShopRules()).toEqual({ ...DEFAULT_SHOP_RULES, shippingCharge: settings.defaultShippingCharge });
  });

  it("record a change with the old and new value, apart from other settings", async () => {
    await getSettings();
    await changeSettings({ shopName: "Sundari Sarees", codFee: 4_900, freeShippingFrom: null, returnWindowDays: 7 });
    expect(await getShopRules()).toMatchObject({ codFee: 4_900, freeShippingFrom: null, returnWindowDays: 7 });

    const audit = await db.auditLog.findMany({ where: { entityType: "settings" }, orderBy: { createdAt: "asc" } });
    expect(audit.map((entry) => entry.action).sort()).toEqual(["settings.shop_rules_updated", "settings.updated"]);
    const rules = audit.find((entry) => entry.action === "settings.shop_rules_updated")!;
    expect(rules.changes).toEqual({
      codFee: { from: 3_900, to: 4_900 },
      freeShippingFrom: { from: 300_000, to: null },
      returnWindowDays: { from: 3, to: 7 },
    });
    expect(audit.find((entry) => entry.action === "settings.updated")!.changes).toEqual({
      shopName: { from: "My Saree Shop", to: "Sundari Sarees" },
    });
  });

  it("are held to their limits by the database too", async () => {
    await getSettings();
    expect(await sqlStateOf("UPDATE business_settings SET cod_fee = 50001")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET return_window_days = 31")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET unpaid_hold_minutes = 9")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET free_shipping_from = -1")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET free_shipping_from = NULL, cod_fee = 0")).toBeNull();
  });
});

describe("Settings → Parcels (the usual parcel for one saree)", () => {
  it("starts as the shipment form always did, saves a change and records it", async () => {
    expect(await getSettings()).toMatchObject({
      parcelWeightGrams: 500,
      parcelLengthCm: 35,
      parcelWidthCm: 25,
      parcelHeightCm: 5,
    });
    await changeSettings({ parcelWeightGrams: 650, parcelLengthCm: 30, parcelWidthCm: 20, parcelHeightCm: 4 });
    expect(await getSettings()).toMatchObject({
      parcelWeightGrams: 650,
      parcelLengthCm: 30,
      parcelWidthCm: 20,
      parcelHeightCm: 4,
    });
    const audit = await db.auditLog.findMany({ where: { entityType: "settings", action: "settings.updated" } });
    expect(audit.at(-1)?.changes).toEqual({
      parcelWeightGrams: { from: 500, to: 650 },
      parcelLengthCm: { from: 35, to: 30 },
      parcelWidthCm: { from: 25, to: 20 },
      parcelHeightCm: { from: 5, to: 4 },
    });
  });

  it("is held to its limits by the API and the database", async () => {
    await getSettings();
    expect(() => updateSettingsSchema.parse({ parcelWeightGrams: 20 })).toThrow();
    expect(() => updateSettingsSchema.parse({ parcelHeightCm: 0 })).toThrow();
    expect(await sqlStateOf("UPDATE business_settings SET parcel_weight_grams = 5001")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET parcel_length_cm = 4")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET parcel_width_cm = 151")).toBe("23514");
    expect(await sqlStateOf("UPDATE business_settings SET parcel_height_cm = 0")).toBe("23514");
    expect(
      await sqlStateOf("UPDATE business_settings SET parcel_weight_grams = 50, parcel_height_cm = 100"),
    ).toBeNull();
  });

  it("is admin only: the shop app's database user cannot read it", async () => {
    await getSettings();
    const storeReads: readonly string[] = STORE_COLUMN_READS.business_settings;
    for (const column of ["parcel_weight_grams", "parcel_length_cm", "parcel_width_cm", "parcel_height_cm"]) {
      expect(storeReads).not.toContain(column);
    }
  });
});

describe("new orders and the shop rules", () => {
  it("quote free shipping from the free-shipping amount, the usual charge below it, and the fee for COD", async () => {
    await ensureSettings(RULES);
    const variantId = await saree();
    const one = await quote({ items: [{ variantId, quantity: 1 }] });
    expect(one).toMatchObject({ shippingCharge: 9_900, codFee: 0, grandTotal: 159_900 });
    expect(one.rules).toEqual({
      shippingCharge: 9_900,
      usualShippingCharge: 9_900,
      freeShippingFrom: 300_000,
      codEnabled: true,
      codFee: 3_900,
    });

    const two = await quote({ items: [{ variantId, quantity: 2 }] });
    expect(two).toMatchObject({ shippingCharge: 0, grandTotal: 300_000, rules: { shippingCharge: 0 } });

    // A discount that brings the goods below the amount brings the charge back.
    const discounted = await quote({
      items: [{ variantId, quantity: 2 }],
      orderDiscount: { type: "FIXED", value: 10_000 },
    });
    expect(discounted).toMatchObject({ shippingCharge: 9_900, grandTotal: 299_900 });

    const cod = await quote({ items: [{ variantId, quantity: 2 }], paymentMode: "COD" });
    expect(cod).toMatchObject({ shippingCharge: 0, codFee: 3_900, grandTotal: 303_900 });

    // Charges given by the admin win; the rules' value is still reported for the form's hint.
    const chosen = await quote({
      items: [{ variantId, quantity: 2 }],
      shippingCharge: 5_000,
      paymentMode: "COD",
      codFee: 0,
    });
    expect(chosen).toMatchObject({
      shippingCharge: 5_000,
      codFee: 0,
      grandTotal: 305_000,
      rules: { shippingCharge: 0 },
    });
  });

  it("store the charges they were placed with, and a rule changed later never alters them", async () => {
    await ensureSettings(RULES);
    const ctx = await adminContext();
    const variantId = await saree();
    const cod = await placeOrder(ctx, [{ variantId, quantity: 2 }], { paymentMode: "COD" });
    expect(cod).toMatchObject({ shippingCharge: 0, codFee: 3_900, grandTotal: 303_900 });
    const prepaid = await placeOrder(ctx, [{ variantId, quantity: 1 }]);
    expect(prepaid).toMatchObject({ shippingCharge: 9_900, codFee: 0, grandTotal: 159_900 });
    const waived = await placeOrder(ctx, [{ variantId, quantity: 1 }], { paymentMode: "COD", codFee: 0 });
    expect(waived).toMatchObject({ codFee: 0, grandTotal: 159_900 });

    await changeSettings({ codFee: 4_900, defaultShippingCharge: 12_000 });
    expect(await getOrder(cod.id)).toMatchObject({ codFee: 3_900, grandTotal: 303_900 });
    expect(await getOrder(prepaid.id)).toMatchObject({ shippingCharge: 9_900, grandTotal: 159_900 });
    // Editing an order keeps its own fee, even when its items are re-priced.
    const edited = await updateOrder(cod.id, updateOrderSchema.parse({ items: [{ variantId, quantity: 3 }] }), ctx);
    expect(edited).toMatchObject({ codFee: 3_900, shippingCharge: 0, grandTotal: 453_900 });
  });

  it("refuse new cash on delivery orders while it is switched off; a COD order already placed stays COD", async () => {
    await ensureSettings(RULES);
    const ctx = await adminContext();
    const variantId = await saree();
    const existing = await placeOrder(ctx, [{ variantId, quantity: 1 }], { paymentMode: "COD" });
    const prepaid = await placeOrder(ctx, [{ variantId, quantity: 1 }]);
    await changeSettings({ codEnabled: false });

    const refused = await placeOrder(ctx, [{ variantId, quantity: 1 }], { paymentMode: "COD" }).catch((error) => error);
    expect(refused).toBeInstanceOf(ValidationError);
    expect((refused as ValidationError).message).toContain("Cash on delivery is switched off in Settings → Shop rules");
    await expect(updateOrder(prepaid.id, updateOrderSchema.parse({ paymentMode: "COD" }), ctx)).rejects.toBeInstanceOf(
      ValidationError,
    );

    const kept = await updateOrder(existing.id, updateOrderSchema.parse({ internalNotes: "Call first" }), ctx);
    expect(kept).toMatchObject({ paymentMode: "COD", codFee: 3_900 });
    expect((await quote({ items: [{ variantId, quantity: 1 }] })).rules.codEnabled).toBe(false);
  });
});

describe("editing the COD fee of a pending order", () => {
  it("adds the fee when it becomes COD, re-prices a changed fee, and clears it when it becomes prepaid", async () => {
    await ensureSettings({ ...RULES, freeShippingFrom: null });
    const ctx = await adminContext();
    const variantId = await saree();
    const order = await placeOrder(ctx, [{ variantId, quantity: 1 }]);
    expect(order).toMatchObject({ codFee: 0, grandTotal: 159_900 });

    const cod = await updateOrder(order.id, updateOrderSchema.parse({ paymentMode: "COD" }), ctx);
    expect(cod).toMatchObject({ paymentMode: "COD", codFee: 3_900, grandTotal: 163_800 });
    const lower = await updateOrder(order.id, updateOrderSchema.parse({ codFee: 2_000 }), ctx);
    expect(lower).toMatchObject({ codFee: 2_000, grandTotal: 161_900 });
    const prepaid = await updateOrder(order.id, updateOrderSchema.parse({ paymentMode: "PREPAID" }), ctx);
    expect(prepaid).toMatchObject({ paymentMode: "PREPAID", codFee: 0, grandTotal: 159_900 });

    const onPrepaid = await updateOrder(order.id, updateOrderSchema.parse({ codFee: 100 }), ctx).catch(
      (error) => error,
    );
    expect(onPrepaid).toBeInstanceOf(ValidationError);
    expect((onPrepaid as ValidationError).message).toBe(COD_FEE_ONLY_FOR_COD);

    const audit = await db.auditLog.findMany({ where: { action: "order.updated", entityId: order.id } });
    expect(audit.map((entry) => entry.summary)).toContain(
      `Updated order ${order.orderNumber}: cash on delivery fee, payment mode`,
    );
  });

  it("cannot change once the order is confirmed", async () => {
    await ensureSettings(RULES);
    const ctx = await adminContext();
    const variantId = await saree();
    const order = await placeOrder(ctx, [{ variantId, quantity: 1 }], { paymentMode: "COD" });
    await advanceOrder(ctx, order.id, "CONFIRMED");
    await expect(updateOrder(order.id, updateOrderSchema.parse({ codFee: 0 }), ctx)).rejects.toBeInstanceOf(
      BusinessRuleError,
    );
  });

  it("can only be on a COD order, as the database checks", async () => {
    await ensureSettings(RULES);
    const ctx = await adminContext();
    const variantId = await saree();
    const prepaid = await placeOrder(ctx, [{ variantId, quantity: 1 }]);
    expect(
      await sqlStateOf(`UPDATE orders SET cod_fee = 3900, grand_total = grand_total + 3900 WHERE id = '${prepaid.id}'`),
    ).toBe("23514");
    const cod = await placeOrder(ctx, [{ variantId, quantity: 1 }], { paymentMode: "COD" });
    // The grand total must include the fee.
    expect(await sqlStateOf(`UPDATE orders SET grand_total = grand_total - 3900 WHERE id = '${cod.id}'`)).toBe("23514");
  });
});

describe("the COD fee after the order", () => {
  it("is printed on the invoice and collected by the courier with the rest", async () => {
    await ensureSettings(RULES);
    const ctx = await adminContext();
    const variantId = await saree();
    const order = await placeOrder(ctx, [{ variantId, quantity: 1 }], { paymentMode: "COD", confirm: true });
    expect(order).toMatchObject({ status: "CONFIRMED", codFee: 3_900, grandTotal: 163_800 });

    const invoice = (await issueInvoice(order.id, ctx)).data;
    expect(invoice).toMatchObject({ codFee: 3_900, grandTotal: 163_800 });
    expect(invoice.data.totals).toMatchObject({ shippingCharge: 9_900, codFee: 3_900, grandTotal: 163_800 });

    const shipment = (
      await createShipment(
        {
          orderId: order.id,
          provider: "MANUAL",
          courierName: "DTDC",
          weightGrams: 800,
          lengthCm: 30,
          widthCm: 25,
          heightCm: 5,
        },
        ctx,
      )
    ).data;
    expect(shipment).toMatchObject({ paymentMode: "COD", codAmount: 163_800 });
  });
});
