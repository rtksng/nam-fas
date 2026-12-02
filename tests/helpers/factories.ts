import { randomUUID } from "node:crypto";

import { db, withTransaction } from "@/lib/db";
import { createInventoryForVariant } from "@/modules/inventory/inventory.core";
import { computeFinalPrice, type DiscountKind } from "@/modules/products/pricing.rules";

/**
 * Low-level factories that write directly with Prisma (bypassing services) so each module's tests
 * can set up data without depending on other modules' services.
 */

let counter = 0;
const unique = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${(counter += 1)}${randomUUID().slice(0, 4)}`.toUpperCase();

export async function makeCategory(
  overrides: Partial<{ name: string; slug: string; status: "ACTIVE" | "INACTIVE" }> = {},
) {
  const name = overrides.name ?? `Category ${unique("C")}`;
  return db.category.create({
    data: {
      name,
      slug:
        overrides.slug ??
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)/g, ""),
      status: overrides.status ?? "ACTIVE",
    },
  });
}

export interface MakeProductOptions {
  name?: string;
  sku?: string;
  categoryId?: string;
  status?: "DRAFT" | "ACTIVE" | "INACTIVE";
  costPrice?: number;
  mrp?: number;
  sellingPrice?: number;
  discountType?: DiscountKind;
  discountValue?: number;
  taxRateBps?: number;
  hsnCode?: string | null;
  /** Opening stock of the default variant. */
  stock?: number;
  lowStockThreshold?: number | null;
}

/** Creates a product with its internal default variant and inventory (optionally with opening stock). */
export async function makeProduct(options: MakeProductOptions = {}) {
  const categoryId = options.categoryId ?? (await makeCategory()).id;
  const sku = options.sku ?? unique("SKU-");
  const sellingPrice = options.sellingPrice ?? 150_000;
  const discountType = options.discountType ?? "NONE";
  const discountValue = options.discountValue ?? 0;
  return withTransaction(async (tx) => {
    const seq = await tx.$queryRaw<{ current_value: number }[]>`
      INSERT INTO number_sequences (key, current_value, updated_at) VALUES ('product', 1, now())
      ON CONFLICT (key) DO UPDATE SET current_value = number_sequences.current_value + 1, updated_at = now()
      RETURNING current_value`;
    const product = await tx.product.create({
      data: {
        productCode: `PRD-${String(seq[0]!.current_value).padStart(5, "0")}`,
        name: options.name ?? `Saree ${sku}`,
        slug: sku.toLowerCase(),
        sku,
        categoryId,
        status: options.status ?? "ACTIVE",
        costPrice: options.costPrice ?? 80_000,
        mrp: options.mrp ?? 200_000,
        sellingPrice,
        discountType,
        discountValue,
        finalPrice: computeFinalPrice(sellingPrice, discountType, discountValue),
        taxRateBps: options.taxRateBps ?? 500,
        hsnCode: options.hsnCode === undefined ? "5007" : options.hsnCode,
      },
    });
    const variant = await tx.productVariant.create({
      data: { productId: product.id, sku, name: "Default", isDefault: true, defaultForProductId: product.id },
    });
    await createInventoryForVariant(tx, {
      productId: product.id,
      variantId: variant.id,
      openingStock: options.stock ?? 0,
      lowStockThreshold: options.lowStockThreshold ?? null,
    });
    return { product, variant };
  });
}

/** Adds a named (non-default) variant with its own inventory. */
export async function makeVariant(
  productId: string,
  options: {
    name?: string;
    sku?: string;
    sellingPrice?: number | null;
    costPrice?: number | null;
    stock?: number;
  } = {},
) {
  return withTransaction(async (tx) => {
    const variant = await tx.productVariant.create({
      data: {
        productId,
        sku: options.sku ?? unique("VAR-"),
        name: options.name ?? "Red",
        sellingPrice: options.sellingPrice ?? null,
        costPrice: options.costPrice ?? null,
      },
    });
    await createInventoryForVariant(tx, { productId, variantId: variant.id, openingStock: options.stock ?? 0 });
    return variant;
  });
}

export async function makeCustomer(overrides: Partial<{ name: string; phone: string; email: string | null }> = {}) {
  const phoneDigits = String(9_000_000_000 + Math.floor(Math.random() * 999_999_999)).slice(0, 10);
  return db.customer.create({
    data: {
      name: overrides.name ?? "Priya Sharma",
      phone: overrides.phone ?? `+91${phoneDigits}`,
      email: overrides.email === undefined ? null : overrides.email,
    },
  });
}

export const sampleAddress = {
  name: "Priya Sharma",
  phone: "+919876543210",
  line1: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
  country: "India",
};

export interface MakeOrderOptions {
  customerId?: string;
  /** Lines: variant + quantity (prices are resolved from the product like the order service does). */
  lines: { variantId: string; quantity: number }[];
  shippingCharge?: number;
  orderDiscount?: { type: "NONE" | "PERCENTAGE" | "FIXED"; value: number };
  paymentMode?: "PREPAID" | "COD";
  gstApplicable?: boolean;
  placedAt?: Date;
  /** Advance the order through the real stock movements (reserve / ship). */
  status?: "PENDING" | "CONFIRMED" | "PACKED" | "SHIPPED" | "DELIVERED";
}

/**
 * Creates an order directly (without the orders service) with server-computed totals and the same
 * stock side effects the lifecycle requires. Intended for tests of modules that consume orders.
 */
export async function makeOrder(options: MakeOrderOptions) {
  const { computeOrderTotals } = await import("@/modules/orders/orders.rules");
  const { resolveVariantPricing } = await import("@/modules/products/pricing.rules");
  const { reserveForOrder, shipOrderItems } = await import("@/modules/inventory/inventory.core");

  const customer = options.customerId
    ? await db.customer.findUniqueOrThrow({ where: { id: options.customerId } })
    : await makeCustomer();
  const variants = await db.productVariant.findMany({
    where: { id: { in: options.lines.map((line) => line.variantId) } },
    include: { product: true },
  });
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const totals = computeOrderTotals({
    lines: options.lines.map((line) => {
      const variant = byId.get(line.variantId);
      if (!variant) throw new Error(`Unknown variant ${line.variantId}`);
      const pricing = resolveVariantPricing(variant.product, variant);
      return {
        key: variant.id,
        quantity: line.quantity,
        unitMrp: pricing.mrp,
        unitPrice: pricing.sellingPrice,
        unitDiscount: pricing.discountPerUnit,
        unitCost: pricing.costPrice,
        taxRateBps: pricing.taxRateBps,
      };
    }),
    orderDiscount: options.orderDiscount ?? { type: "NONE", value: 0 },
    shippingCharge: options.shippingCharge ?? 0,
    gstApplicable: options.gstApplicable ?? false,
  });

  return withTransaction(async (tx) => {
    const order = await tx.order.create({
      data: {
        orderNumber: unique("ORD-T-"),
        customerId: customer.id,
        customerName: customer.name,
        customerPhone: customer.phone,
        customerEmail: customer.email,
        shippingAddress: sampleAddress,
        source: "WHATSAPP",
        paymentMode: options.paymentMode ?? "PREPAID",
        itemsSubtotal: totals.itemsSubtotal,
        orderDiscountType: totals.orderDiscountType,
        orderDiscountValue: totals.orderDiscountValue,
        orderDiscountAmount: totals.orderDiscountAmount,
        shippingCharge: totals.shippingCharge,
        taxTotal: totals.taxTotal,
        grandTotal: totals.grandTotal,
        totalCost: totals.totalCost,
        gstApplicable: options.gstApplicable ?? false,
        placedAt: options.placedAt ?? new Date(),
        items: {
          create: totals.lines.map((line) => {
            const variant = byId.get(line.key)!;
            return {
              productId: variant.productId,
              variantId: variant.id,
              productName: variant.product.name,
              variantName: variant.isDefault ? null : variant.name,
              sku: variant.sku,
              hsnCode: variant.product.hsnCode,
              quantity: line.quantity,
              unitMrp: line.unitMrp,
              unitPrice: line.unitPrice,
              unitDiscount: line.unitDiscount,
              unitFinalPrice: line.unitFinalPrice,
              unitCost: line.unitCost,
              lineSubtotal: line.lineSubtotal,
              orderDiscountShare: line.orderDiscountShare,
              lineTotal: line.lineTotal,
              taxRateBps: line.taxRateBps,
              taxableValue: line.taxableValue,
              taxAmount: line.taxAmount,
            };
          }),
        },
        statusHistory: { create: [{ toStatus: "PENDING", note: "Created by test factory" }] },
      },
      include: { items: true },
    });

    const target = options.status ?? "PENDING";
    const stockLines = order.items.map((item) => ({
      orderItemId: item.id,
      variantId: item.variantId,
      quantity: item.quantity,
    }));
    const steps: ("CONFIRMED" | "PACKED" | "SHIPPED" | "DELIVERED")[] =
      target === "PENDING"
        ? []
        : target === "CONFIRMED"
          ? ["CONFIRMED"]
          : target === "PACKED"
            ? ["CONFIRMED", "PACKED"]
            : target === "SHIPPED"
              ? ["CONFIRMED", "SHIPPED"]
              : ["CONFIRMED", "SHIPPED", "DELIVERED"];
    let from: "PENDING" | "CONFIRMED" | "PACKED" | "SHIPPED" = "PENDING";
    for (const step of steps) {
      const now = new Date();
      if (step === "CONFIRMED") await reserveForOrder(tx, { orderId: order.id, lines: stockLines });
      if (step === "SHIPPED") await shipOrderItems(tx, { orderId: order.id, lines: stockLines });
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: step,
          ...(step === "CONFIRMED" && { confirmedAt: now }),
          ...(step === "PACKED" && { packedAt: now }),
          ...(step === "SHIPPED" && { shippedAt: now }),
          ...(step === "DELIVERED" && { deliveredAt: now }),
        },
      });
      await tx.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: from, toStatus: step } });
      from = step === "DELIVERED" ? "SHIPPED" : step;
    }
    return tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
  });
}

/** Shop rules a test may set; `ensureSettings` leaves the others at the test baseline. */
export interface TestShopRules {
  defaultShippingCharge: number;
  freeShippingFrom: number | null;
  codEnabled: boolean;
  codFee: number;
}

/**
 * The settings row for a test. Shop rules start "flat" (no COD fee, no free shipping, the shipping
 * charge as given), so a test prices orders exactly as it says; the shop-rules tests set them.
 */
export async function ensureSettings(
  overrides: Partial<{ gstRegistered: boolean; gstin: string | null; shopName: string } & TestShopRules> = {},
) {
  const rules = {
    ...(overrides.defaultShippingCharge !== undefined && { defaultShippingCharge: overrides.defaultShippingCharge }),
    ...(overrides.freeShippingFrom !== undefined && { freeShippingFrom: overrides.freeShippingFrom }),
    ...(overrides.codEnabled !== undefined && { codEnabled: overrides.codEnabled }),
    ...(overrides.codFee !== undefined && { codFee: overrides.codFee }),
  };
  return db.businessSettings.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      shopName: overrides.shopName ?? "Test Saree Shop",
      gstRegistered: overrides.gstRegistered ?? false,
      gstin: overrides.gstin ?? null,
      codFee: 0,
      freeShippingFrom: null,
      ...rules,
      businessAddress: {
        line1: "1 Silk Street",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560002",
        country: "India",
      },
      pickupAddress: {
        line1: "1 Silk Street",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560002",
        country: "India",
      },
    },
    update: {
      ...(overrides.gstRegistered !== undefined && { gstRegistered: overrides.gstRegistered }),
      ...(overrides.gstin !== undefined && { gstin: overrides.gstin }),
      ...(overrides.shopName !== undefined && { shopName: overrides.shopName }),
      ...rules,
    },
  });
}
