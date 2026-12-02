import { beforeEach, describe, expect, it } from "vitest";

import { addDaysToDateOnly } from "@/lib/datetime";
import { db } from "@/lib/db";
import { getDashboard } from "@/modules/dashboard/dashboard.service";
import type { DashboardData, DashboardRecentOrder, DashboardSalesPoint } from "@/modules/dashboard/dashboard.types";
import { getInventorySummary } from "@/modules/inventory/inventory.service";

import {
  archiveProductDirectly,
  cancelPendingOrder,
  convertDefaultVariant,
  damageStock,
  makeCodShipment,
  makeCustomerAt,
  recordOrderMoney,
  returnDeliveredOrder,
  setBusinessSettings,
  setLowStockThreshold,
  setVariantStatus,
} from "../helpers/dashboard-fixtures";
import { ensureSettings, makeOrder, makeProduct, makeVariant } from "../helpers/factories";

const at = (iso: string) => new Date(iso);

/** Expected zero-filled series: `days` entries from `from`, with the given non-empty days. */
function series(from: string, days: number, points: Record<string, [orders: number, sales: number]> = {}) {
  return Array.from({ length: days }, (_, index): DashboardSalesPoint => {
    const date = addDaysToDateOnly(from, index);
    const [orders, sales] = points[date] ?? [0, 0];
    return { date, orders, sales };
  });
}

function recent(
  order: { id: string; orderNumber: string; placedAt: Date },
  expected: Pick<DashboardRecentOrder, "customerName" | "grandTotal" | "status" | "paymentStatus">,
): DashboardRecentOrder {
  return { id: order.id, orderNumber: order.orderNumber, ...expected, placedAt: order.placedAt.toISOString() };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

beforeEach(async () => {
  await ensureSettings();
});

/**
 * A month of trading in Asia/Kolkata (UTC+05:30). The period 1–30 Nov 2026 runs from
 * 2026-10-31T18:30Z (inclusive) to 2026-11-30T18:30Z (exclusive). Prices in paise.
 */
async function seedTradingMonth() {
  await setBusinessSettings({ timeZone: "Asia/Kolkata", defaultLowStockThreshold: 4 });

  const ananya = await makeCustomerAt(at("2026-10-15T06:00:00Z"), "Ananya Iyer"); // before the period
  const meera = await makeCustomerAt(at("2026-11-02T05:00:00Z"), "Meera Nair"); // new in the period
  const lakshmi = await makeCustomerAt(at("2026-10-31T18:30:00Z"), "Lakshmi Rao"); // 1 Nov 00:00 IST: new
  const kavya = await makeCustomerAt(at("2026-11-30T18:45:00Z"), "Kavya Reddy"); // 1 Dec 00:15 IST: after

  // Catalogue. Final prices: Kanjivaram 2,000; Banarasi 2,700 (10% off 3,000), Blue variant 2,880 (10% off
  // 3,200, cost override 1,700); Chanderi 750 (₹50 off 800); Tussar 1,800.
  const kanjivaram = await makeProduct({
    name: "Kanjivaram Silk Saree",
    costPrice: 120_000,
    mrp: 250_000,
    sellingPrice: 200_000,
    taxRateBps: 500,
    stock: 20,
  });
  const banarasi = await makeProduct({
    name: "Banarasi Saree",
    costPrice: 150_000,
    mrp: 350_000,
    sellingPrice: 300_000,
    discountType: "PERCENTAGE",
    discountValue: 1000,
    taxRateBps: 500,
    stock: 10,
  });
  const red = await convertDefaultVariant(banarasi.variant.id, "Red");
  const blue = await makeVariant(banarasi.product.id, {
    name: "Blue",
    sellingPrice: 320_000,
    costPrice: 170_000,
    stock: 3,
  });
  const green = await makeVariant(banarasi.product.id, { name: "Green", stock: 1 });
  await setVariantStatus(green.id, "INACTIVE"); // paused: in the stock value, never in the low-stock alerts
  const chanderi = await makeProduct({
    name: "Chanderi Cotton Saree",
    costPrice: 40_000,
    mrp: 100_000,
    sellingPrice: 80_000,
    discountType: "FIXED",
    discountValue: 5_000,
    stock: 5,
    lowStockThreshold: 1, // ends with 2 available: low under the default (4), not under its own threshold
  });
  const organza = await makeProduct({
    name: "Organza Saree",
    status: "DRAFT",
    costPrice: 60_000,
    mrp: 150_000,
    sellingPrice: 120_000,
    stock: 6,
  });
  await damageStock(organza.variant.id, 1);
  const patola = await makeProduct({
    name: "Patola Saree",
    costPrice: 200_000,
    mrp: 500_000,
    sellingPrice: 450_000,
    stock: 50,
  });
  await archiveProductDirectly(patola.product.id);
  const linen = await makeProduct({
    name: "Linen Saree",
    status: "INACTIVE",
    costPrice: 50_000,
    mrp: 120_000,
    sellingPrice: 100_000,
    stock: 0,
  });
  const tussar = await makeProduct({
    name: "Tussar Silk Saree",
    costPrice: 90_000,
    mrp: 200_000,
    sellingPrice: 180_000,
    stock: 5,
    lowStockThreshold: 6,
  });

  // O1 delivered, GST 5% (tax 19,048 of 4,000), shipping 100, paid by UPI. Total 4,100.
  const o1 = await makeOrder({
    customerId: ananya.id,
    lines: [{ variantId: kanjivaram.variant.id, quantity: 2 }],
    shippingCharge: 10_000,
    gstApplicable: true,
    placedAt: at("2026-11-03T06:00:00Z"),
    status: "DELIVERED",
  });
  await recordOrderMoney(o1.id, [{ method: "UPI", amount: 410_000, paidAt: at("2026-11-03T07:00:00Z") }]);

  // O2 shipped COD, 5% order discount (17,250 split 13,500 / 3,750), no GST. Placed 25 Nov 20:00 UTC =
  // 26 Nov 01:30 IST. Total 3,277.50, nothing collected yet.
  const o2 = await makeOrder({
    customerId: meera.id,
    lines: [
      { variantId: red.id, quantity: 1 },
      { variantId: chanderi.variant.id, quantity: 1 },
    ],
    orderDiscount: { type: "PERCENTAGE", value: 500 },
    paymentMode: "COD",
    placedAt: at("2026-11-25T20:00:00Z"),
    status: "SHIPPED",
  });
  await makeCodShipment(o2.id, { codAmount: o2.grandTotal, status: "IN_TRANSIT" });

  // O3 delivered COD, GST (tax 9,524), shipping 50. Collected 12 Nov; courier remitted 1,500 and deducted
  // 50 on 20 Nov — 500 still pending. Total 2,050.
  const o3 = await makeOrder({
    customerId: meera.id,
    lines: [{ variantId: kanjivaram.variant.id, quantity: 1 }],
    shippingCharge: 5_000,
    gstApplicable: true,
    paymentMode: "COD",
    placedAt: at("2026-11-10T04:30:00Z"),
    status: "DELIVERED",
  });
  const o3Shipment = await makeCodShipment(o3.id, { codAmount: 205_000, deliveredAt: at("2026-11-12T09:00:00Z") });
  await recordOrderMoney(o3.id, [
    {
      method: "COD",
      amount: 205_000,
      paidAt: at("2026-11-12T09:00:00Z"),
      shipment: o3Shipment,
      settlement: { settledAmount: 150_000, deductionAmount: 5_000, settledAt: at("2026-11-20T06:00:00Z") },
    },
  ]);

  // O4 confirmed (Blue reserved), GST (tax 13,714). A failed UPI attempt, then a 1,000 bank-transfer advance.
  const o4 = await makeOrder({
    customerId: lakshmi.id,
    lines: [{ variantId: blue.id, quantity: 1 }],
    gstApplicable: true,
    placedAt: at("2026-11-15T10:00:00Z"),
    status: "CONFIRMED",
  });
  await recordOrderMoney(o4.id, [
    { method: "UPI", amount: 288_000, paidAt: at("2026-11-15T10:30:00Z"), status: "FAILED" },
    { method: "BANK_TRANSFER", amount: 100_000, paidAt: at("2026-11-15T11:00:00Z") },
  ]);

  // O5 packed (2 Tussar reserved), unpaid. Total 3,600.
  const o5 = await makeOrder({
    customerId: ananya.id,
    lines: [{ variantId: tussar.variant.id, quantity: 2 }],
    placedAt: at("2026-11-20T12:00:00Z"),
    status: "PACKED",
  });

  // O6 still pending with a 200 advance: money received, but not a sale.
  const o6 = await makeOrder({
    customerId: meera.id,
    lines: [{ variantId: chanderi.variant.id, quantity: 1 }],
    placedAt: at("2026-11-22T08:00:00Z"),
  });
  await recordOrderMoney(o6.id, [{ method: "UPI", amount: 20_000, paidAt: at("2026-11-22T08:30:00Z") }]);

  // O7 paid, then cancelled and refunded in full.
  const o7 = await makeOrder({
    customerId: ananya.id,
    lines: [{ variantId: kanjivaram.variant.id, quantity: 1 }],
    placedAt: at("2026-11-05T05:00:00Z"),
  });
  await recordOrderMoney(o7.id, [
    {
      method: "UPI",
      amount: 200_000,
      paidAt: at("2026-11-05T06:00:00Z"),
      refunds: [{ amount: 200_000, refundedAt: at("2026-11-06T06:00:00Z") }],
    },
  ]);
  await cancelPendingOrder(o7.id, at("2026-11-06T05:00:00Z"));

  // O8 delivered, paid, returned (the unit came back damaged) and refunded.
  const o8 = await makeOrder({
    customerId: meera.id,
    lines: [{ variantId: red.id, quantity: 1 }],
    placedAt: at("2026-11-08T05:00:00Z"),
    status: "DELIVERED",
  });
  await recordOrderMoney(o8.id, [
    {
      method: "UPI",
      amount: 270_000,
      paidAt: at("2026-11-08T06:00:00Z"),
      refunds: [{ amount: 270_000, refundedAt: at("2026-11-18T06:00:00Z") }],
    },
  ]);
  await returnDeliveredOrder(o8.id, { damagedPerLine: 1, receivedAt: at("2026-11-17T06:00:00Z") });

  // O9 placed and paid in cash before the period; partial refund of 200 inside the period.
  const o9 = await makeOrder({
    customerId: ananya.id,
    lines: [{ variantId: kanjivaram.variant.id, quantity: 1 }],
    placedAt: at("2026-10-30T06:00:00Z"),
    status: "DELIVERED",
  });
  await recordOrderMoney(o9.id, [
    {
      method: "CASH",
      amount: 200_000,
      paidAt: at("2026-10-30T06:30:00Z"),
      refunds: [{ amount: 20_000, refundedAt: at("2026-11-02T06:00:00Z") }],
    },
  ]);

  // O10 placed and paid at 1 Dec 00:30 IST (still 30 Nov in UTC): after the period.
  const o10 = await makeOrder({
    customerId: kavya.id,
    lines: [{ variantId: chanderi.variant.id, quantity: 1 }],
    placedAt: at("2026-11-30T19:00:00Z"),
    status: "DELIVERED",
  });
  await recordOrderMoney(o10.id, [{ method: "UPI", amount: 75_000, paidAt: at("2026-11-30T19:05:00Z") }]);

  // O11 one millisecond before the period (31 Oct 23:59:59.999 IST); O12 at its first instant. Both confirmed.
  const o11 = await makeOrder({
    customerId: ananya.id,
    lines: [{ variantId: kanjivaram.variant.id, quantity: 1 }],
    placedAt: at("2026-10-31T18:29:59.999Z"),
    status: "CONFIRMED",
  });
  const o12 = await makeOrder({
    customerId: lakshmi.id,
    lines: [{ variantId: kanjivaram.variant.id, quantity: 1 }],
    placedAt: at("2026-10-31T18:30:00.000Z"),
    status: "CONFIRMED",
  });
  await recordOrderMoney(o12.id, [
    { method: "UPI", amount: 200_000, paidAt: at("2026-11-02T06:00:00Z"), status: "VOIDED" },
  ]);

  // O13 COD placed and collected in October; the courier remitted 730 (+20 fees) on 3 Nov.
  const o13 = await makeOrder({
    customerId: ananya.id,
    lines: [{ variantId: chanderi.variant.id, quantity: 1 }],
    paymentMode: "COD",
    placedAt: at("2026-10-25T06:00:00Z"),
    status: "DELIVERED",
  });
  const o13Shipment = await makeCodShipment(o13.id, { codAmount: 75_000, deliveredAt: at("2026-10-28T06:00:00Z") });
  await recordOrderMoney(o13.id, [
    {
      method: "COD",
      amount: 75_000,
      paidAt: at("2026-10-28T06:00:00Z"),
      shipment: o13Shipment,
      settlement: { settledAmount: 73_000, deductionAmount: 2_000, settledAt: at("2026-11-03T06:00:00Z") },
    },
  ]);

  // O14 COD delivered and collected on 27 Nov; the courier has not remitted anything yet.
  const o14 = await makeOrder({
    customerId: meera.id,
    lines: [{ variantId: tussar.variant.id, quantity: 1 }],
    paymentMode: "COD",
    placedAt: at("2026-11-24T06:00:00Z"),
    status: "DELIVERED",
  });
  const o14Shipment = await makeCodShipment(o14.id, { codAmount: 180_000, deliveredAt: at("2026-11-27T06:00:00Z") });
  await recordOrderMoney(o14.id, [
    { method: "COD", amount: 180_000, paidAt: at("2026-11-27T06:00:00Z"), shipment: o14Shipment },
  ]);

  return {
    products: { kanjivaram, banarasi, chanderi, linen, tussar },
    variants: { red, blue },
    orders: { o1, o2, o3, o4, o5, o6, o7, o8, o9, o10, o11, o12, o13, o14 },
  };
}

describe("getDashboard", () => {
  it("reports every metric of a realistic month exactly", async () => {
    const { products, variants, orders } = await seedTradingMonth();
    const { o2, o3, o4, o5, o6, o8, o10, o14 } = orders;

    const dashboard = await getDashboard({ from: "2026-11-01", to: "2026-11-30" });

    const expected: DashboardData = {
      range: { from: "2026-11-01", to: "2026-11-30", timeZone: "Asia/Kolkata" },
      // Not archived: Kanjivaram, Banarasi, Chanderi, Organza (draft), Linen (inactive), Tussar.
      catalog: { totalProducts: 6, activeProducts: 4 },
      // Everything on the shelf (not archived; physical/reserved/damaged, cost): Kanjivaram 16/2/0 @1,200 ·
      // Red 8/0/1 @1,500 · Blue 3/1/0 @1,700 · Green 1/0/0 @1,500 (paused variant) · Chanderi 2/0/0 @400 ·
      // Organza 5/0/1 @600 (draft) · Linen 0 (inactive product) · Tussar 4/2/0 @900. The alerts count only
      // SKUs on sale: Blue low (2 ≤ 4) and Tussar low (2 ≤ 6); Chanderi has its own threshold 1; Linen,
      // Organza and Green are not on sale (30 Nov 2026: the owner's choice).
      inventory: {
        skuCount: 8,
        totalUnits: 39,
        availableUnits: 34,
        reservedUnits: 5,
        damagedUnits: 2,
        lowStockSkuCount: 2,
        outOfStockSkuCount: 0,
        valuation: 16 * 120_000 + 8 * 150_000 + 3 * 170_000 + 150_000 + 2 * 40_000 + 5 * 60_000 + 4 * 90_000,
      },
      orders: { total: 10, pending: 1, confirmed: 2, packed: 1, shipped: 1, delivered: 3, cancelled: 1, returned: 1 },
      customers: { total: 4, newInRange: 2 },
      finance: {
        // Sales-status orders placed in the period: O1, O2, O3, O4, O5, O12, O14.
        totalSales: 410_000 + 327_750 + 205_000 + 288_000 + 360_000 + 200_000 + 180_000,
        orderCountForSales: 7,
        averageOrderValue: 281_536, // 1,970,750 / 7 = 281,535.71
        // UPI/bank in the period: O1 4,100 + O4 1,000 + O6 200 + O7 2,000 + O8 2,700 (not the failed O4
        // attempt, voided O12, October cash O9, 1 Dec O10) + COD remitted: O3 1,500 + O13 730.
        paymentsReceived: 410_000 + 100_000 + 20_000 + 200_000 + 270_000 + 150_000 + 73_000,
        codCollectedByCourier: 205_000 + 180_000, // O3 + O14 (O13 was collected in October)
        refunds: 200_000 + 270_000 + 20_000, // O7, O8 and O9's refund dated in the period
        // All time, sales statuses: O2 3,277.50 + O4 1,880 + O5 3,600 + O11 2,000 + O12 2,000.
        pendingPayments: 327_750 + 188_000 + 360_000 + 200_000 + 200_000,
        pendingCodSettlements: 50_000 + 180_000, // O3 (2,050 − 1,500 − 50) + O14
        // Σ (line total − GST) − cost: O1 380,952 − 240,000 · O2 327,750 − 190,000 · O3 190,476 − 120,000 ·
        // O4 274,286 − 170,000 · O5 360,000 − 180,000 · O12 200,000 − 120,000 · O14 180,000 − 90,000.
        grossProfit: 140_952 + 137_750 + 70_476 + 104_286 + 180_000 + 80_000 + 90_000,
      },
      salesSeries: series("2026-11-01", 30, {
        "2026-11-01": [1, 200_000], // O12 at 00:00 IST
        "2026-11-03": [1, 410_000],
        "2026-11-10": [1, 205_000],
        "2026-11-15": [1, 288_000],
        "2026-11-20": [1, 360_000],
        "2026-11-24": [1, 180_000],
        "2026-11-26": [1, 327_750], // O2: 25 Nov in UTC, 26 Nov in Asia/Kolkata
      }),
      statusBreakdown: [
        { status: "PENDING", count: 1 },
        { status: "CONFIRMED", count: 2 },
        { status: "PACKED", count: 1 },
        { status: "SHIPPED", count: 1 },
        { status: "DELIVERED", count: 3 },
        { status: "CANCELLED", count: 1 },
        { status: "RETURNED", count: 1 },
      ],
      recentOrders: [
        recent(o10, { customerName: "Kavya Reddy", grandTotal: 75_000, status: "DELIVERED", paymentStatus: "PAID" }),
        recent(o2, { customerName: "Meera Nair", grandTotal: 327_750, status: "SHIPPED", paymentStatus: "UNPAID" }),
        recent(o14, { customerName: "Meera Nair", grandTotal: 180_000, status: "DELIVERED", paymentStatus: "PAID" }),
        recent(o6, {
          customerName: "Meera Nair",
          grandTotal: 75_000,
          status: "PENDING",
          paymentStatus: "PARTIALLY_PAID",
        }),
        recent(o5, { customerName: "Ananya Iyer", grandTotal: 360_000, status: "PACKED", paymentStatus: "UNPAID" }),
        recent(o4, {
          customerName: "Lakshmi Rao",
          grandTotal: 288_000,
          status: "CONFIRMED",
          paymentStatus: "PARTIALLY_PAID",
        }),
        recent(o3, { customerName: "Meera Nair", grandTotal: 205_000, status: "DELIVERED", paymentStatus: "PAID" }),
        recent(o8, { customerName: "Meera Nair", grandTotal: 270_000, status: "RETURNED", paymentStatus: "REFUNDED" }),
      ],
      lowStock: [
        {
          variantId: variants.blue.id,
          productId: products.banarasi.product.id,
          productName: "Banarasi Saree",
          variantName: "Blue",
          sku: variants.blue.sku,
          available: 2,
          threshold: 4,
        },
        {
          variantId: products.tussar.variant.id,
          productId: products.tussar.product.id,
          productName: "Tussar Silk Saree",
          variantName: null,
          sku: products.tussar.variant.sku,
          available: 2,
          threshold: 6,
        },
      ],
      bestSellers: [
        { productId: products.kanjivaram.product.id, productName: "Kanjivaram Silk Saree", units: 4, revenue: 800_000 },
        { productId: products.tussar.product.id, productName: "Tussar Silk Saree", units: 3, revenue: 540_000 },
        {
          productId: products.banarasi.product.id,
          productName: "Banarasi Saree",
          units: 2,
          revenue: 256_500 + 288_000,
        },
        { productId: products.chanderi.product.id, productName: "Chanderi Cotton Saree", units: 1, revenue: 71_250 },
      ],
    };
    expect(dashboard).toEqual(expected);

    // The panels describe one snapshot: the chart adds up to the sales figures.
    expect(sum(dashboard.salesSeries.map((point) => point.sales))).toBe(dashboard.finance.totalSales);
    expect(sum(dashboard.salesSeries.map((point) => point.orders))).toBe(dashboard.finance.orderCountForSales);
    expect(sum(dashboard.statusBreakdown.map((entry) => entry.count))).toBe(dashboard.orders.total);
  });

  it("agrees with the inventory summary shown on the inventory page", async () => {
    await seedTradingMonth();
    const dashboard = await getDashboard({ from: "2026-11-01", to: "2026-11-30" });
    const summary = await getInventorySummary();
    expect(dashboard.inventory).toEqual({
      skuCount: summary.variantCount,
      totalUnits: summary.totalPhysical,
      availableUnits: summary.totalAvailable,
      reservedUnits: summary.totalReserved,
      damagedUnits: summary.totalDamaged,
      lowStockSkuCount: summary.lowStockCount,
      outOfStockSkuCount: summary.outOfStockCount,
      valuation: summary.valuation,
    });
  });

  it("keeps the all-time balances when the period contains no activity", async () => {
    await seedTradingMonth();
    const dashboard = await getDashboard({ from: "2026-02-01", to: "2026-02-28" });

    expect(dashboard.orders.total).toBe(0);
    expect(dashboard.customers).toEqual({ total: 4, newInRange: 0 });
    expect(dashboard.finance).toEqual({
      totalSales: 0,
      orderCountForSales: 0,
      averageOrderValue: 0,
      paymentsReceived: 0,
      codCollectedByCourier: 0,
      refunds: 0,
      pendingPayments: 1_275_750,
      pendingCodSettlements: 230_000,
      grossProfit: 0,
    });
    expect(dashboard.salesSeries).toEqual(series("2026-02-01", 28));
    expect(dashboard.bestSellers).toEqual([]);
    // Stock, catalogue and recent orders are not limited to the period.
    expect(dashboard.catalog).toEqual({ totalProducts: 6, activeProducts: 4 });
    expect(dashboard.inventory.totalUnits).toBe(39);
    expect(dashboard.recentOrders).toHaveLength(8);
    expect(dashboard.lowStock).toHaveLength(2);
  });

  it("excludes pending, cancelled and returned orders from sales, and GST, shipping and today's costs from gross profit", async () => {
    await setBusinessSettings({ timeZone: "Asia/Kolkata" });
    const { product, variant } = await makeProduct({
      costPrice: 100_000,
      mrp: 300_000,
      sellingPrice: 236_000,
      taxRateBps: 1200,
      stock: 10,
    });
    const placedAt = at("2026-06-10T06:00:00Z");
    const line = [{ variantId: variant.id, quantity: 2 }];

    // GST 12% on (472,000 − 10% order discount = 424,800): tax 45,514; shipping 150 is not profit.
    const sale = await makeOrder({
      lines: line,
      orderDiscount: { type: "PERCENTAGE", value: 1000 },
      shippingCharge: 15_000,
      gstApplicable: true,
      placedAt,
      status: "DELIVERED",
    });
    await makeOrder({ lines: line, placedAt }); // stays PENDING
    const cancelled = await makeOrder({ lines: line, placedAt });
    await cancelPendingOrder(cancelled.id, placedAt);
    const returned = await makeOrder({ lines: line, placedAt, status: "DELIVERED" });
    await returnDeliveredOrder(returned.id);
    // The cost recorded on the order counts, not the product's current cost.
    await db.product.update({ where: { id: product.id }, data: { costPrice: 150_000 } });

    const [item] = sale.items;
    expect(item).toMatchObject({ lineTotal: 424_800, taxAmount: 45_514, unitCost: 100_000, quantity: 2 });
    expect(sale.grandTotal).toBe(424_800 + 15_000);

    const dashboard = await getDashboard({ from: "2026-06-10", to: "2026-06-10" });
    expect(dashboard.orders).toMatchObject({ total: 4, pending: 1, delivered: 1, cancelled: 1, returned: 1 });
    expect(dashboard.finance).toMatchObject({
      totalSales: 439_800,
      orderCountForSales: 1,
      averageOrderValue: 439_800,
      grossProfit: 424_800 - 45_514 - 2 * 100_000,
    });
    expect(dashboard.salesSeries).toEqual([{ date: "2026-06-10", orders: 1, sales: 439_800 }]);
    expect(dashboard.bestSellers).toEqual([
      { productId: product.id, productName: product.name, units: 2, revenue: 424_800 },
    ]);
  });

  it("leaves the items of received returns out of sales, gross profit and best sellers", async () => {
    await setBusinessSettings({ timeZone: "Asia/Kolkata" });
    const { product, variant } = await makeProduct({
      costPrice: 100_000,
      mrp: 300_000,
      sellingPrice: 236_000,
      taxRateBps: 1200,
      stock: 10,
    });
    const placedAt = at("2026-06-10T06:00:00Z");
    // Same order as above: two units, 424,800 after the 10% order discount (tax 45,514), shipping 150.
    const sale = await makeOrder({
      lines: [{ variantId: variant.id, quantity: 2 }],
      orderDiscount: { type: "PERCENTAGE", value: 1000 },
      shippingCharge: 15_000,
      gstApplicable: true,
      placedAt,
      status: "DELIVERED",
    });
    const [item] = sale.items;
    // One unit came back (received); the other is on its way back (not received yet): only the first counts.
    for (const status of ["RECEIVED", "REQUESTED"] as const) {
      await db.orderReturn.create({
        data: {
          orderId: sale.id,
          type: "CUSTOMER_RETURN",
          status,
          reason: "Colour differs",
          receivedAt: status === "RECEIVED" ? placedAt : null,
          items: { create: [{ orderItemId: item!.id, quantity: 1 }] },
        },
      });
    }

    const dashboard = await getDashboard({ from: "2026-06-10", to: "2026-06-10" });
    // Half the line (212,400) is no longer sold; the order stays delivered and keeps its shipping.
    expect(dashboard.finance).toMatchObject({
      totalSales: 439_800 - 212_400,
      orderCountForSales: 1,
      grossProfit: 424_800 - 45_514 - 2 * 100_000 - Math.round((424_800 - 45_514 - 2 * 100_000) / 2),
    });
    expect(dashboard.salesSeries).toEqual([{ date: "2026-06-10", orders: 1, sales: 439_800 - 212_400 }]);
    expect(dashboard.bestSellers).toEqual([
      { productId: product.id, productName: product.name, units: 1, revenue: 424_800 - 212_400 },
    ]);
  });

  it("counts only money that reached the business as payments received", async () => {
    await setBusinessSettings({ timeZone: "Asia/Kolkata" });
    const { variant } = await makeProduct({ sellingPrice: 100_000, mrp: 100_000, stock: 10 });
    const placedAt = at("2026-05-01T06:00:00Z");
    const inPeriod = at("2026-05-02T06:00:00Z");
    const afterPeriod = at("2026-06-01T06:00:00Z");

    const prepaid = await makeOrder({ lines: [{ variantId: variant.id, quantity: 3 }], placedAt, status: "DELIVERED" });
    await recordOrderMoney(prepaid.id, [
      { method: "UPI", amount: 50_000, paidAt: inPeriod, status: "FAILED" },
      { method: "UPI", amount: 100_000, paidAt: inPeriod, status: "VOIDED" },
      { method: "CASH", amount: 40_000, paidAt: inPeriod, refunds: [{ amount: 15_000, refundedAt: inPeriod }] },
      { method: "OTHER", amount: 60_000, paidAt: inPeriod },
      { method: "BANK_TRANSFER", amount: 70_000, paidAt: afterPeriod },
    ]);

    const codPending = await makeOrder({
      lines: [{ variantId: variant.id, quantity: 1 }],
      paymentMode: "COD",
      placedAt,
      status: "DELIVERED",
    });
    const pendingShipment = await makeCodShipment(codPending.id, { codAmount: 100_000 });
    await recordOrderMoney(codPending.id, [
      { method: "COD", amount: 100_000, paidAt: inPeriod, shipment: pendingShipment },
    ]);

    const codSettled = await makeOrder({
      lines: [{ variantId: variant.id, quantity: 1 }],
      paymentMode: "COD",
      placedAt,
      status: "DELIVERED",
    });
    const settledShipment = await makeCodShipment(codSettled.id, { codAmount: 100_000 });
    await recordOrderMoney(codSettled.id, [
      {
        method: "COD",
        amount: 100_000,
        paidAt: inPeriod,
        shipment: settledShipment,
        settlement: { settledAmount: 97_000, deductionAmount: 3_000, settledAt: afterPeriod },
      },
    ]);

    const may = await getDashboard({ from: "2026-05-01", to: "2026-05-31" });
    expect(may.finance).toMatchObject({
      paymentsReceived: 40_000 + 60_000, // not failed, voided, next month's transfer or COD held by couriers
      codCollectedByCourier: 200_000,
      refunds: 15_000,
      pendingPayments: 300_000 - 170_000, // the prepaid order's balance; both COD orders count as paid
      pendingCodSettlements: 100_000, // fully settled remittances are not pending
    });

    const june = await getDashboard({ from: "2026-06-01", to: "2026-06-30" });
    expect(june.finance).toMatchObject({
      paymentsReceived: 70_000 + 97_000, // the bank transfer and the COD remittance (net of courier fees)
      codCollectedByCourier: 0,
      refunds: 0,
    });

    // The pending COD order's money arrives in two instalments, in May and in June: each counts on its
    // own date, no longer all of it on the last one's.
    const settlement = await db.codSettlement.findFirstOrThrow({ where: { orderId: codPending.id } });
    await db.codRemittance.createMany({
      data: [
        { settlementId: settlement.id, amount: 30_000, remittedAt: at("2026-05-20T06:00:00Z") },
        { settlementId: settlement.id, amount: 70_000, remittedAt: at("2026-06-05T06:00:00Z") },
      ],
    });
    expect((await getDashboard({ from: "2026-05-01", to: "2026-05-31" })).finance.paymentsReceived).toBe(
      40_000 + 60_000 + 30_000,
    );
    expect((await getDashboard({ from: "2026-06-01", to: "2026-06-30" })).finance.paymentsReceived).toBe(
      70_000 + 97_000 + 70_000,
    );
  });

  it("groups days in the business time zone and honours the period boundaries", async () => {
    await setBusinessSettings({ timeZone: "Asia/Kolkata" });
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 10 });
    const lastInstantOf25th = await makeOrder({
      lines: [{ variantId: variant.id, quantity: 1 }],
      placedAt: at("2026-11-25T18:29:59.999Z"), // 25 Nov 23:59:59.999 IST
      status: "CONFIRMED",
    });
    const firstInstantOf26th = await makeOrder({
      lines: [{ variantId: variant.id, quantity: 2 }],
      placedAt: at("2026-11-25T18:30:00.000Z"), // 26 Nov 00:00 IST
      status: "CONFIRMED",
    });
    await makeOrder({
      lines: [{ variantId: variant.id, quantity: 3 }],
      placedAt: at("2026-11-25T20:00:00Z"), // 26 Nov 01:30 IST
      status: "DELIVERED",
    });
    expect(lastInstantOf25th.grandTotal).toBe(100_000);
    expect(firstInstantOf26th.grandTotal).toBe(200_000);

    const twoDays = await getDashboard({ from: "2026-11-25", to: "2026-11-26" });
    expect(twoDays.salesSeries).toEqual([
      { date: "2026-11-25", orders: 1, sales: 100_000 },
      { date: "2026-11-26", orders: 2, sales: 500_000 },
    ]);

    const the26th = await getDashboard({ from: "2026-11-26", to: "2026-11-26" });
    expect(the26th.salesSeries).toEqual([{ date: "2026-11-26", orders: 2, sales: 500_000 }]);
    expect(the26th.orders.total).toBe(2);
    expect(the26th.finance.totalSales).toBe(500_000);

    // "IST" and a fixed "+05:30" offset are read exactly like Asia/Kolkata.
    for (const timeZone of ["IST", "+05:30"]) {
      await setBusinessSettings({ timeZone });
      const dashboard = await getDashboard({ from: "2026-11-25", to: "2026-11-26" });
      expect(dashboard.range.timeZone).toBe(timeZone);
      expect(dashboard.salesSeries).toEqual(twoDays.salesSeries);
    }

    // In UTC all three orders fall on 25 Nov.
    await setBusinessSettings({ timeZone: "UTC" });
    const utc = await getDashboard({ from: "2026-11-25", to: "2026-11-26" });
    expect(utc.salesSeries).toEqual([
      { date: "2026-11-25", orders: 3, sales: 600_000 },
      { date: "2026-11-26", orders: 0, sales: 0 },
    ]);
  });

  it("follows daylight-saving changes of the business time zone", async () => {
    // New York moves from UTC−5 to UTC−4 at 02:00 on 8 Mar 2026: that day lasts 23 hours.
    await setBusinessSettings({ timeZone: "America/New_York" });
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 10 });
    const place = (iso: string) =>
      makeOrder({ lines: [{ variantId: variant.id, quantity: 1 }], placedAt: at(iso), status: "CONFIRMED" });
    await place("2026-03-08T04:30:00Z"); // 7 Mar 23:30 EST
    await place("2026-03-08T05:30:00Z"); // 8 Mar 00:30 EST
    await place("2026-03-09T03:59:00Z"); // 8 Mar 23:59 EDT
    await place("2026-03-09T04:00:00Z"); // 9 Mar 00:00 EDT

    const dashboard = await getDashboard({ from: "2026-03-07", to: "2026-03-09" });
    expect(dashboard.salesSeries.map((point) => [point.date, point.orders])).toEqual([
      ["2026-03-07", 1],
      ["2026-03-08", 2],
      ["2026-03-09", 1],
    ]);
    expect((await getDashboard({ from: "2026-03-08", to: "2026-03-08" })).orders.total).toBe(2);
  });

  it("defaults to the last 30 business-local days ending today", async () => {
    await setBusinessSettings({ timeZone: "Asia/Kolkata" });
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 10 });
    const place = (iso: string) =>
      makeOrder({ lines: [{ variantId: variant.id, quantity: 1 }], placedAt: at(iso), status: "CONFIRMED" });
    await place("2026-10-27T18:29:59.000Z"); // 27 Oct 23:59:59 IST — one day too early
    await place("2026-10-27T18:30:00.000Z"); // 28 Oct 00:00 IST — first day
    await place("2026-11-25T19:00:00.000Z"); // 26 Nov 00:30 IST — today
    await place("2026-11-26T18:30:00.000Z"); // 27 Nov 00:00 IST — tomorrow

    // 25 Nov 20:00 UTC is already 26 Nov in Asia/Kolkata.
    const dashboard = await getDashboard({}, { now: at("2026-11-25T20:00:00Z") });
    expect(dashboard.range).toEqual({ from: "2026-10-28", to: "2026-11-26", timeZone: "Asia/Kolkata" });
    expect(dashboard.salesSeries).toEqual(
      series("2026-10-28", 30, { "2026-10-28": [1, 100_000], "2026-11-26": [1, 100_000] }),
    );
    expect(dashboard.orders.total).toBe(2);
    // Without `now`, the period ends today.
    const live = await getDashboard();
    expect(live.salesSeries).toHaveLength(30);
    expect(live.range.from).toBe(addDaysToDateOnly(live.range.to, -29));
  });

  it("returns zeros, empty lists and a zero-filled series for an empty shop", async () => {
    await db.businessSettings.deleteMany(); // settings are created with their defaults on first use
    const dashboard = await getDashboard({ from: "2028-02-01", to: "2028-02-29" });
    expect(dashboard).toEqual({
      range: { from: "2028-02-01", to: "2028-02-29", timeZone: "Asia/Kolkata" },
      catalog: { totalProducts: 0, activeProducts: 0 },
      inventory: {
        skuCount: 0,
        totalUnits: 0,
        availableUnits: 0,
        reservedUnits: 0,
        damagedUnits: 0,
        lowStockSkuCount: 0,
        outOfStockSkuCount: 0,
        valuation: 0,
      },
      orders: { total: 0, pending: 0, confirmed: 0, packed: 0, shipped: 0, delivered: 0, cancelled: 0, returned: 0 },
      customers: { total: 0, newInRange: 0 },
      finance: {
        totalSales: 0,
        orderCountForSales: 0,
        averageOrderValue: 0,
        paymentsReceived: 0,
        codCollectedByCourier: 0,
        refunds: 0,
        pendingPayments: 0,
        pendingCodSettlements: 0,
        grossProfit: 0,
      },
      salesSeries: series("2028-02-01", 29),
      statusBreakdown: (
        ["PENDING", "CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"] as const
      ).map((status) => ({ status, count: 0 })),
      recentOrders: [],
      lowStock: [],
      bestSellers: [],
    } satisfies DashboardData);
  });

  it("rejects periods that end before they start or exceed 366 days", async () => {
    const now = at("2026-11-25T20:00:00Z");
    await expect(getDashboard({ from: "2026-11-30", to: "2026-11-01" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "The end date must be on or after the start date.",
      details: { issues: [{ path: "to", message: "The end date must be on or after the start date." }] },
    });
    await expect(getDashboard({ from: "2025-11-25", to: "2026-11-26" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        issues: [{ path: "from", message: "The date range can cover at most 366 days (367 days selected)." }],
      },
    });
    await expect(getDashboard({ from: "2025-01-01" }, { now })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { issues: [{ path: "from" }] },
    });
    await expect(getDashboard({ from: "2026-11-27" }, { now })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "The start date cannot be after today (2026-11-26).",
    });
    await expect(getDashboard({ to: "2026-02-30" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { issues: [{ path: "to", message: "Use the format YYYY-MM-DD." }] },
    });

    const longest = await getDashboard({ from: "2025-11-26", to: "2026-11-26" });
    expect(longest.salesSeries).toHaveLength(366);
    expect(longest.salesSeries[0]?.date).toBe("2025-11-26");
    expect(longest.salesSeries.at(-1)?.date).toBe("2026-11-26");
  });

  it("ranks best sellers by units, then revenue, across variants, and keeps the top five", async () => {
    await setBusinessSettings({ timeZone: "Asia/Kolkata" });
    const product = async (name: string, sellingPrice: number) =>
      makeProduct({ name, sellingPrice, mrp: 500_000, costPrice: 10_000, stock: 50 });
    const alpha = await product("Alpha Saree", 100_000);
    const bravo = await product("Bravo Saree", 120_000);
    const bravoBlue = await makeVariant(bravo.product.id, { name: "Blue", stock: 10 });
    const charlie = await product("Charlie Saree", 50_000);
    const delta = await product("Delta Saree", 300_000);
    const echo = await product("Echo Saree", 80_000);
    const foxtrot = await product("Foxtrot Saree", 200_000);
    const placedAt = at("2026-11-10T06:00:00Z");

    await makeOrder({
      lines: [
        { variantId: alpha.variant.id, quantity: 3 },
        { variantId: bravo.variant.id, quantity: 2 },
        { variantId: bravoBlue.id, quantity: 1 },
      ],
      placedAt,
      status: "DELIVERED",
    });
    await makeOrder({ lines: [{ variantId: charlie.variant.id, quantity: 5 }], placedAt, status: "SHIPPED" });
    await makeOrder({
      lines: [
        { variantId: delta.variant.id, quantity: 1 },
        { variantId: echo.variant.id, quantity: 2 },
      ],
      placedAt,
      status: "PACKED",
    });
    await makeOrder({ lines: [{ variantId: foxtrot.variant.id, quantity: 1 }], placedAt, status: "CONFIRMED" });
    // Not sales, or outside the period: none of these may change the ranking.
    await makeOrder({ lines: [{ variantId: foxtrot.variant.id, quantity: 10 }], placedAt });
    const cancelled = await makeOrder({ lines: [{ variantId: echo.variant.id, quantity: 10 }], placedAt });
    await cancelPendingOrder(cancelled.id, placedAt);
    const returned = await makeOrder({
      lines: [{ variantId: delta.variant.id, quantity: 10 }],
      placedAt,
      status: "DELIVERED",
    });
    await returnDeliveredOrder(returned.id);
    await makeOrder({
      lines: [{ variantId: foxtrot.variant.id, quantity: 10 }],
      placedAt: at("2026-12-01T06:00:00Z"),
      status: "DELIVERED",
    });

    const dashboard = await getDashboard({ from: "2026-11-01", to: "2026-11-30" });
    expect(dashboard.bestSellers).toEqual([
      { productId: charlie.product.id, productName: "Charlie Saree", units: 5, revenue: 250_000 },
      { productId: bravo.product.id, productName: "Bravo Saree", units: 3, revenue: 360_000 }, // two variants
      { productId: alpha.product.id, productName: "Alpha Saree", units: 3, revenue: 300_000 },
      { productId: echo.product.id, productName: "Echo Saree", units: 2, revenue: 160_000 },
      { productId: delta.product.id, productName: "Delta Saree", units: 1, revenue: 300_000 },
    ]); // Foxtrot (1 unit, 2,000) is sixth
  });

  it("lists the eight most recently placed orders of any status and date", async () => {
    const { variant } = await makeProduct({ stock: 50 });
    const dates = ["01-15", "02-15", "03-15", "04-15", "05-15", "06-15", "07-15", "08-15", "09-15", "09-20"];
    const placed = [];
    for (const date of dates) {
      placed.push(
        await makeOrder({ lines: [{ variantId: variant.id, quantity: 1 }], placedAt: at(`2026-${date}T06:00:00Z`) }),
      );
    }
    await cancelPendingOrder(placed[9]!.id, at("2026-09-21T06:00:00Z"));

    const dashboard = await getDashboard({ from: "2025-01-01", to: "2025-01-31" });
    expect(dashboard.orders.total).toBe(0);
    expect(dashboard.recentOrders.map((order) => order.id)).toEqual(
      [...placed]
        .reverse()
        .slice(0, 8)
        .map((order) => order.id),
    );
    expect(dashboard.recentOrders[0]).toMatchObject({ status: "CANCELLED", placedAt: "2026-09-20T06:00:00.000Z" });
  });

  it("lists low-stock and out-of-stock SKUs with their own or the default threshold, lowest first", async () => {
    await setBusinessSettings({ defaultLowStockThreshold: 3 });
    const sku = async (
      name: string,
      stock: number,
      options: { threshold?: number | null; status?: "DRAFT" | "INACTIVE" } = {},
    ) => {
      const made = await makeProduct({ name, stock, status: options.status ?? "ACTIVE" });
      if (options.threshold !== undefined) await setLowStockThreshold(made.variant.id, options.threshold);
      return made;
    };
    const ample = await sku("Ample Saree", 4); // 4 > 3: fine
    const one = await sku("One Left Saree", 1);
    const three = await sku("Three Left Saree", 3); // = default threshold: low
    const ownThreshold = await sku("Own Threshold Saree", 8, { threshold: 10 }); // 8 ≤ 10: low
    const neverLow = await sku("Never Low Saree", 1, { threshold: 0 }); // threshold 0: never low…
    const soldOut = await sku("Sold Out Saree", 0, { threshold: 0 }); // …but out of stock is listed
    const draft = await sku("Draft Saree", 2, { status: "DRAFT" });
    const inactive = await sku("Inactive Product Saree", 0, { status: "INACTIVE" });
    const reserved = await sku("Reserved Saree", 5); // 4 reserved → 1 available
    await makeOrder({ lines: [{ variantId: reserved.variant.id, quantity: 4 }], status: "CONFIRMED" });
    const archived = await sku("Archived Saree", 0);
    await archiveProductDirectly(archived.product.id);
    const inactiveVariant = await makeVariant(ample.product.id, { name: "Rust", stock: 0 });
    await setVariantStatus(inactiveVariant.id, "INACTIVE");
    const extra = [];
    for (const name of ["Kora", "Leheriya", "Maheshwari"]) extra.push(await sku(`${name} Saree`, 2));
    const zari = await sku("Zari Saree", 9, { threshold: 12 }); // low too

    const dashboard = await getDashboard();
    const item = (
      made: { product: { id: string; name: string }; variant: { id: string; sku: string } },
      available: number,
      threshold: number,
    ) => ({
      variantId: made.variant.id,
      productId: made.product.id,
      productName: made.product.name,
      variantName: null,
      sku: made.variant.sku,
      available,
      threshold,
    });
    // Only SKUs on sale (30 Nov 2026): the inactive and draft products and the paused variant are left out.
    expect(dashboard.lowStock).toEqual([
      item(soldOut, 0, 0),
      item(one, 1, 3),
      item(reserved, 1, 3),
      item(extra[0]!, 2, 3),
      item(extra[1]!, 2, 3),
      item(extra[2]!, 2, 3),
      item(three, 3, 3),
      item(ownThreshold, 8, 10),
      item(zari, 9, 12),
    ]);
    expect(dashboard.inventory).toMatchObject({ lowStockSkuCount: 8, outOfStockSkuCount: 1 });
    const listed = dashboard.lowStock.map((entry) => entry.variantId);
    for (const left of [neverLow, inactive, draft]) expect(listed).not.toContain(left.variant.id);
    expect(listed).not.toContain(inactiveVariant.id);
  });
});
