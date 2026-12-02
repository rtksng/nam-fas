import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  effectiveCodFee,
  toCreateOrderPayload,
  toQuoteRequest,
  type OrderFormOutput,
} from "@/app/(admin)/admin/orders/_components/order-form-model";
import {
  buildSettingsPatch,
  settingsFormSchema,
  settingsToFormValues,
  type SettingsFormValues,
} from "@/app/(admin)/admin/settings/_components/settings-form-model";
import { renderCustomerEmail, sampleEmailInput } from "@/modules/notifications/notifications.templates";
import { computeOrderTotals, goodsTotal, OrderTotalsError } from "@/modules/orders/orders.rules";
import {
  COD_FEE_ONLY_FOR_COD,
  createOrderSchema,
  quoteOrderSchema,
  updateOrderSchema,
} from "@/modules/orders/orders.schemas";
import { DEFAULT_PARCEL } from "@/modules/settings/parcel";
import { updateSettingsSchema } from "@/modules/settings/settings.schemas";
import type { BusinessSettingsDto } from "@/modules/settings/settings.service";
import {
  codFeeFor,
  DEFAULT_SHOP_RULES,
  SHOP_RULE_LIMITS,
  shippingChargeFor,
  shopRulesFrom,
} from "@/modules/settings/shop-rules";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../prisma/migrations");
const migrationSql = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => readFileSync(path.join(MIGRATIONS, entry.name, "migration.sql"), "utf8"))
  .join("\n");

const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const VARIANT = "0195d3c1-8d6f-7a53-9a6f-1f2e3d4c5b6a";

function settings(overrides: Partial<BusinessSettingsDto> = {}): BusinessSettingsDto {
  const { shippingCharge, ...rules } = DEFAULT_SHOP_RULES;
  return {
    shopName: "Sundari Sarees",
    logoKey: null,
    logoUrl: null,
    businessEmail: null,
    businessPhone: null,
    whatsappNumber: null,
    businessAddress: null,
    pickupAddress: null,
    gstRegistered: false,
    gstin: null,
    invoicePrefix: "INV",
    currency: "INR",
    defaultShippingCharge: shippingCharge,
    defaultLowStockThreshold: 5,
    timeZone: "Asia/Kolkata",
    ...rules,
    ...DEFAULT_PARCEL,
    updatedAt: "2026-11-28T10:00:00.000Z",
    ...overrides,
  };
}

describe("the shop rules", () => {
  it("give free shipping from the free-shipping amount (at or above it), else the usual charge", () => {
    const rules = { shippingCharge: 9_900, freeShippingFrom: 300_000 };
    expect(shippingChargeFor(299_999, rules)).toBe(9_900);
    expect(shippingChargeFor(300_000, rules)).toBe(0);
    expect(shippingChargeFor(450_000, rules)).toBe(0);
    expect(shippingChargeFor(450_000, { ...rules, freeShippingFrom: null })).toBe(9_900);
    expect(shippingChargeFor(0, { shippingCharge: 0, freeShippingFrom: null })).toBe(0);
  });

  it("add the COD fee to cash on delivery orders only", () => {
    expect(codFeeFor("COD", { codFee: 3_900 })).toBe(3_900);
    expect(codFeeFor("PREPAID", { codFee: 3_900 })).toBe(0);
  });

  it("are the owner's decisions by default, read from the settings", () => {
    expect(DEFAULT_SHOP_RULES).toMatchObject({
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
    expect(shopRulesFrom(settings({ defaultShippingCharge: 7_500 }))).toEqual({
      ...DEFAULT_SHOP_RULES,
      shippingCharge: 7_500,
    });
  });

  it("have the same defaults and limits in the database as in the code", () => {
    for (const [rule, value] of Object.entries(DEFAULT_SHOP_RULES)) {
      if (rule === "shippingCharge") continue; // the older default_shipping_charge column, default 0
      const column = new RegExp(`ADD COLUMN "${snake(rule)}" \\w+(?: NOT NULL)? DEFAULT (\\w+)`).exec(migrationSql);
      expect(column?.[1], rule).toBe(String(value));
    }
    for (const [rule, { min, max }] of Object.entries(SHOP_RULE_LIMITS)) {
      if (rule === "shippingCharge") {
        expect(migrationSql).toContain(`default_shipping_charge <= ${max}`);
        continue;
      }
      expect(migrationSql, rule).toContain(`${snake(rule)} BETWEEN ${min} AND ${max}`);
    }
  });

  it("are checked by the settings API with those limits", () => {
    const ok = updateSettingsSchema.safeParse({
      codEnabled: false,
      codFee: SHOP_RULE_LIMITS.codFee.max,
      freeShippingFrom: null,
      returnWindowDays: 0,
      fewLeftAt: 0,
      unpaidHoldMinutes: 10,
    });
    expect(ok.success).toBe(true);
    const tooMuch = updateSettingsSchema.safeParse({
      codFee: SHOP_RULE_LIMITS.codFee.max + 1,
      returnWindowDays: 31,
      unpaidHoldMinutes: 9,
      codMaxOpenOrders: 0,
      codMaxOrderTotal: 99,
      fewLeftAt: 2.5,
    });
    expect(tooMuch.success).toBe(false);
    const messages = Object.fromEntries((tooMuch.error?.issues ?? []).map((issue) => [issue.path[0], issue.message]));
    expect(messages).toEqual({
      codFee: "Cash on delivery fee is too large.",
      returnWindowDays: "Return window can be at most 30.",
      unpaidHoldMinutes: "Minutes an unpaid order holds stock must be at least 10.",
      codMaxOpenOrders: "Open cash on delivery orders must be at least 1.",
      codMaxOrderTotal: "Highest order total for cash on delivery must be greater than zero.",
      fewLeftAt: "“Only a few left” number must be a whole number.",
    });
  });
});

describe("the COD fee on an order", () => {
  const line = {
    key: "a",
    quantity: 1,
    unitMrp: 200_000,
    unitPrice: 150_000,
    unitDiscount: 0,
    unitCost: 80_000,
    taxRateBps: 500,
  };

  it("is its own line inside the grand total, outside the goods and their GST", () => {
    const totals = computeOrderTotals({
      lines: [line],
      orderDiscount: { type: "FIXED", value: 10_000 },
      shippingCharge: 9_900,
      codFee: 3_900,
      gstApplicable: true,
    });
    expect(totals.codFee).toBe(3_900);
    expect(totals.grandTotal).toBe(150_000 - 10_000 + 9_900 + 3_900);
    expect(goodsTotal(totals)).toBe(140_000);
    expect(totals.taxTotal).toBe(
      computeOrderTotals({
        lines: [line],
        orderDiscount: { type: "FIXED", value: 10_000 },
        shippingCharge: 9_900,
        gstApplicable: true,
      }).taxTotal,
    );
  });

  it("defaults to none and stays within ₹0–₹500", () => {
    const base = {
      lines: [line],
      orderDiscount: { type: "NONE" as const, value: 0 },
      shippingCharge: 0,
      gstApplicable: false,
    };
    expect(computeOrderTotals(base).codFee).toBe(0);
    for (const codFee of [-1, 50_001, 12.5]) {
      expect(() => computeOrderTotals({ ...base, codFee })).toThrow(OrderTotalsError);
    }
  });

  it("is refused on a prepaid order by the order API", () => {
    const items = [{ variantId: VARIANT, quantity: 1 }];
    const quote = quoteOrderSchema.safeParse({ items, paymentMode: "PREPAID", codFee: 3_900 });
    expect(quote.error?.issues[0]).toMatchObject({ path: ["codFee"], message: COD_FEE_ONLY_FOR_COD });
    expect(quoteOrderSchema.safeParse({ items, paymentMode: "COD", codFee: 3_900 }).success).toBe(true);
    expect(quoteOrderSchema.safeParse({ items, paymentMode: "PREPAID", codFee: 0 }).success).toBe(true);
    const order = {
      customerId: VARIANT,
      items,
      source: "WHATSAPP",
      shippingAddress: {
        name: "Priya",
        phone: "9876543210",
        line1: "12 MG Road",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        country: "India",
      },
    };
    expect(createOrderSchema.safeParse({ ...order, paymentMode: "PREPAID", codFee: 100 }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...order, paymentMode: "COD", codFee: 100 }).success).toBe(true);
    expect(updateOrderSchema.safeParse({ paymentMode: "PREPAID", codFee: 100 }).success).toBe(false);
    // Without the payment mode in the request, the service checks it against the order.
    expect(updateOrderSchema.safeParse({ codFee: 100 }).success).toBe(true);
  });

  it("appears in customer emails as its own line", () => {
    const shop = { name: "Sundari Sarees", logoUrl: null, phone: null, email: null, whatsapp: null, address: null };
    const prepaid = sampleEmailInput("ORDER_CONFIRMED", shop, "Asia/Kolkata");
    expect(renderCustomerEmail(prepaid).text).not.toContain("Cash on delivery fee");
    const order = prepaid.order!;
    const grandTotal = order.grandTotal + 3_900;
    const cod = renderCustomerEmail({
      ...prepaid,
      order: { ...order, paymentMode: "COD", codFee: 3_900, grandTotal, amountPaid: 0, balanceDue: grandTotal },
    });
    expect(cod.text).toContain("Cash on delivery fee: ₹39.00");
    expect(cod.html).toContain("Cash on delivery fee");
  });
});

describe("the order form and the COD fee", () => {
  const items = [{ variantId: VARIANT, quantity: 2 }];

  it("prices COD orders with the fee shown, and blocks the quote while the fee is not a valid amount", () => {
    const prepaid = toQuoteRequest({
      items,
      orderDiscount: undefined,
      shippingCharge: 0,
      paymentMode: "PREPAID",
      codFee: 3_900,
    });
    expect(prepaid.payload).toEqual({ items, shippingCharge: 0 });
    const cod = toQuoteRequest({
      items,
      orderDiscount: undefined,
      shippingCharge: 0,
      paymentMode: "COD",
      codFee: 3_900,
    });
    expect(cod.payload).toEqual({ items, shippingCharge: 0, paymentMode: "COD", codFee: 3_900 });
    for (const codFee of [undefined, Number.NaN, -1, 50_001]) {
      expect(
        toQuoteRequest({ items, orderDiscount: undefined, shippingCharge: 0, paymentMode: "COD", codFee }).blocked,
      ).toBe("cod_fee");
    }
  });

  it("saves the fee shown for COD orders and none for prepaid ones", () => {
    expect(effectiveCodFee({ paymentMode: "COD", codFee: 2_000 })).toBe(2_000);
    expect(effectiveCodFee({ paymentMode: "PREPAID", codFee: 2_000 })).toBe(0);
    const values = {
      customerMode: "existing",
      customer: { id: VARIANT, name: "Priya", phone: "+919876543210", email: null },
      newCustomer: { name: "", phone: "", email: "" },
      allowDuplicate: false,
      shippingAddress: {
        name: "Priya",
        phone: "9876543210",
        line1: "12 MG Road",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        country: "India",
      },
      billingSameAsShipping: true,
      billingAddress: { name: "", phone: "", line1: "", city: "", state: "", pincode: "", country: "India" },
      saveAddress: false,
      items: items.map((item) => ({ ...item, info: undefined })),
      orderDiscount: { type: "NONE" },
      shippingCharge: 0,
      shippingChargeAuto: 0,
      codFee: 3_900,
      source: "WHATSAPP",
      paymentMode: "COD",
      customerNotes: "",
      internalNotes: "",
      confirm: false,
    } as unknown as OrderFormOutput;
    expect(toCreateOrderPayload(values)).toMatchObject({ paymentMode: "COD", codFee: 3_900, shippingCharge: 0 });
    expect(toCreateOrderPayload({ ...values, paymentMode: "PREPAID" })).not.toHaveProperty("codFee");
  });
});

describe("Settings → Shop rules form", () => {
  function values(overrides: Partial<SettingsFormValues> = {}): SettingsFormValues {
    return { ...settingsToFormValues(settings()), ...overrides };
  }

  it("turns free shipping off with the switch, and starts again from the usual amount", () => {
    const off = settingsFormSchema.parse(values({ freeShippingEnabled: false, freeShippingFrom: Number.NaN }));
    expect(off.freeShippingFrom).toBeNull();
    expect(buildSettingsPatch(settings(), off)).toEqual({ freeShippingFrom: null });
    const reopened = settingsToFormValues(settings({ freeShippingFrom: null }));
    expect(reopened).toMatchObject({
      freeShippingEnabled: false,
      freeShippingFrom: DEFAULT_SHOP_RULES.freeShippingFrom,
    });
  });

  it("sends only the rules that changed", () => {
    const next = settingsFormSchema.parse(
      values({ codEnabled: false, codFee: 4_900, returnWindowDays: 5, autoInvoices: false, freeShippingFrom: 250_000 }),
    );
    expect(buildSettingsPatch(settings(), next)).toEqual({
      codEnabled: false,
      codFee: 4_900,
      returnWindowDays: 5,
      autoInvoices: false,
      freeShippingFrom: 250_000,
    });
    expect(buildSettingsPatch(settings(), settingsFormSchema.parse(values()))).toEqual({});
  });

  it("explains empty, invalid and out-of-range rule values", () => {
    const result = settingsFormSchema.safeParse(
      values({ codFee: undefined, freeShippingFrom: Number.NaN, unpaidHoldMinutes: 5, returnWindowDays: Number.NaN }),
    );
    expect(result.success).toBe(false);
    const messages = Object.fromEntries(
      (result.error?.issues ?? []).map((issue) => [issue.path.join("."), issue.message]),
    );
    expect(messages).toEqual({
      codFee: "Enter the fee, or 0 for no fee.",
      freeShippingFrom: "Enter a valid amount in rupees, for example 99 or 99.50.",
      unpaidHoldMinutes: "Minutes an unpaid order holds stock must be at least 10.",
      returnWindowDays: "Enter a whole number.",
    });
  });
});
