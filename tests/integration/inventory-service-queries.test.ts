import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { toZonedDateOnly } from "@/lib/datetime";
import { db } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import {
  inventoryListQuerySchema,
  inventoryMovementsQuerySchema,
  type InventoryListQueryInput,
  type InventoryMovementsQueryInput,
  type StockAdjustmentData,
} from "@/modules/inventory/inventory.schemas";
import {
  adjustStock,
  getInventoryItem,
  getInventorySummary,
  INVENTORY_ADJUST_IDEMPOTENCY_SCOPE,
  listInventory,
  listMovements,
  RECENT_MOVEMENTS_LIMIT,
} from "@/modules/inventory/inventory.service";

import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeCategory, makeOrder, makeProduct, makeVariant } from "../helpers/factories";

let ctx: ServiceContext;

beforeEach(async () => {
  await ensureSettings();
  ctx = await adminContext();
});

async function updateSettings(data: { defaultLowStockThreshold?: number; timeZone?: string }) {
  await db.businessSettings.update({ where: { id: 1 }, data });
}

function adjust(variantId: string, adjustment: StockAdjustmentData) {
  return adjustStock(variantId, adjustment, ctx, { idempotency: idempotency(INVENTORY_ADJUST_IDEMPOTENCY_SCOPE) });
}

function list(input: InventoryListQueryInput = {}) {
  return listInventory(inventoryListQuerySchema.parse(input));
}

function movements(input: InventoryMovementsQueryInput = {}) {
  return listMovements(inventoryMovementsQuerySchema.parse(input));
}

async function archiveProduct(productId: string) {
  await db.product.update({ where: { id: productId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
}

function image(
  productId: string,
  key: string,
  options: { variantId?: string; thumbnail?: boolean; sortOrder?: number } = {},
) {
  return db.productImage.create({
    data: {
      productId,
      variantId: options.variantId ?? null,
      storageKey: `products/2026/11/${key}.webp`,
      thumbnailKey: options.thumbnail === false ? null : `products/2026/11/${key}-thumb.webp`,
      altText: key,
      width: 800,
      height: 1200,
      sizeBytes: 50_000,
      mimeType: "image/webp",
      sortOrder: options.sortOrder ?? 0,
    },
  });
}

/**
 * Catalogue used by the list tests (business default threshold 3):
 *   Alpha Silk       silk    stock 10                     → in stock
 *   Beta Cotton      cotton  stock 2                      → low (default threshold)
 *   Delta Georgette  silk    stock 6, own threshold 8     → low (own threshold)
 *   Epsilon Chiffon  silk    stock 4, 1 marked damaged    → physical 3, low, damaged
 *   Gamma Linen      cotton  stock 0                      → out of stock
 *   Zeta Archived    silk    stock 5, product archived    → hidden unless includeArchived
 */
async function seedCatalogue() {
  await updateSettings({ defaultLowStockThreshold: 3 });
  const silk = await makeCategory({ name: "Silk Sarees" });
  const cotton = await makeCategory({ name: "Cotton Sarees" });
  const alpha = await makeProduct({ name: "Alpha Silk", categoryId: silk.id, stock: 10, costPrice: 50_000 });
  const beta = await makeProduct({ name: "Beta Cotton", categoryId: cotton.id, stock: 2, costPrice: 30_000 });
  const delta = await makeProduct({ name: "Delta Georgette", categoryId: silk.id, stock: 6, lowStockThreshold: 8 });
  const epsilon = await makeProduct({ name: "Epsilon Chiffon", categoryId: silk.id, stock: 4 });
  await adjust(epsilon.variant.id, { kind: "damage", quantity: 1, reason: "Snagged border" });
  const gamma = await makeProduct({ name: "Gamma Linen", categoryId: cotton.id, stock: 0 });
  const zeta = await makeProduct({ name: "Zeta Archived", categoryId: silk.id, stock: 5 });
  await archiveProduct(zeta.product.id);
  return { silk, cotton, alpha, beta, delta, epsilon, gamma, zeta };
}

describe("listInventory", () => {
  it("lists variant rows with stock flags, effective thresholds and valuation", async () => {
    const { silk, alpha, beta, delta, epsilon, gamma } = await seedCatalogue();

    const result = await list();

    expect(result.meta).toEqual({ page: 1, pageSize: 20, total: 5, totalPages: 1 });
    expect(result.data.map((row) => row.productName)).toEqual([
      "Alpha Silk",
      "Beta Cotton",
      "Delta Georgette",
      "Epsilon Chiffon",
      "Gamma Linen",
    ]);
    const byVariant = new Map(result.data.map((row) => [row.variantId, row]));
    expect(byVariant.get(alpha.variant.id)).toMatchObject({
      inventoryId: expect.any(String),
      productId: alpha.product.id,
      productCode: alpha.product.productCode,
      variantName: null,
      sku: alpha.variant.sku,
      categoryId: silk.id,
      categoryName: "Silk Sarees",
      productStatus: "ACTIVE",
      variantStatus: "ACTIVE",
      isArchived: false,
      physical: 10,
      reserved: 0,
      available: 10,
      damaged: 0,
      threshold: null,
      effectiveThreshold: 3,
      isLowStock: false,
      isOutOfStock: false,
      unitCost: 50_000,
      valuation: 500_000,
      lastCountedAt: null,
      thumbnailUrl: null,
    });
    expect(typeof byVariant.get(alpha.variant.id)?.updatedAt).toBe("string");
    expect(byVariant.get(beta.variant.id)).toMatchObject({ available: 2, effectiveThreshold: 3, isLowStock: true });
    expect(byVariant.get(delta.variant.id)).toMatchObject({ threshold: 8, effectiveThreshold: 8, isLowStock: true });
    expect(byVariant.get(epsilon.variant.id)).toMatchObject({
      physical: 3,
      available: 3,
      damaged: 1,
      isLowStock: true,
    });
    expect(byVariant.get(gamma.variant.id)).toMatchObject({ available: 0, isOutOfStock: true, isLowStock: false });
  });

  it("includes archived products and variants only on request", async () => {
    const { zeta } = await seedCatalogue();
    const red = await makeVariant(zeta.product.id, { name: "Red", stock: 1 });
    const { product: live } = await makeProduct({ name: "Omega Live", stock: 1 });
    const retired = await makeVariant(live.id, { name: "Retired", stock: 1 });
    await db.productVariant.update({ where: { id: retired.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });

    const hidden = await list();
    expect(hidden.data.map((row) => row.variantId)).not.toEqual(expect.arrayContaining([zeta.variant.id]));
    expect(hidden.data.some((row) => row.variantId === retired.id || row.variantId === red.id)).toBe(false);

    const all = await list({ includeArchived: "true" });
    expect(all.meta.total).toBe(hidden.meta.total + 3);
    const archived = all.data.filter((row) => row.isArchived);
    expect(archived.map((row) => row.variantId).sort()).toEqual([zeta.variant.id, red.id, retired.id].sort());
    expect(archived.find((row) => row.variantId === retired.id)).toMatchObject({
      productStatus: "ACTIVE",
      variantStatus: "ARCHIVED",
    });
  });

  it("filters by stock level with the business default threshold", async () => {
    const { alpha, beta, delta, epsilon, gamma } = await seedCatalogue();
    const theta = await makeProduct({ name: "Theta Tussar", stock: 2 });
    await makeOrder({ lines: [{ variantId: theta.variant.id, quantity: 2 }], status: "CONFIRMED" });

    const ids = async (stock: string) =>
      (await list({ stock: stock as InventoryListQueryInput["stock"] })).data.map((row) => row.variantId);

    expect(await ids("low_stock")).toEqual([beta.variant.id, delta.variant.id, epsilon.variant.id]);
    expect(await ids("out_of_stock")).toEqual([gamma.variant.id, theta.variant.id]);
    expect(await ids("damaged")).toEqual([epsilon.variant.id]);
    expect(await ids("in_stock")).toEqual([alpha.variant.id, beta.variant.id, delta.variant.id, epsilon.variant.id]);
    expect((await ids("all")).length).toBe(6);

    const thetaRow = (await list({ stock: "out_of_stock" })).data.find((row) => row.variantId === theta.variant.id);
    expect(thetaRow).toMatchObject({ physical: 2, reserved: 2, available: 0, isOutOfStock: true });

    // Paused items stay out of the low and out-of-stock filters: they list items on sale, exactly what the
    // cards count (30 Nov 2026), while the full list still shows them.
    const pausedLow = await makeVariant(alpha.product.id, { name: "Paused", stock: 1 });
    await db.productVariant.update({ where: { id: pausedLow.id }, data: { status: "INACTIVE" } });
    const pausedOut = await makeProduct({ name: "Paused Sold Out", stock: 0, status: "INACTIVE" });
    expect(await ids("low_stock")).toEqual([beta.variant.id, delta.variant.id, epsilon.variant.id]);
    expect(await ids("out_of_stock")).toEqual([gamma.variant.id, theta.variant.id]);
    expect(await ids("all")).toEqual(expect.arrayContaining([pausedLow.id, pausedOut.variant.id]));

    await updateSettings({ defaultLowStockThreshold: 1 });
    expect(await ids("low_stock")).toEqual([delta.variant.id]);
  });

  it("searches names, product codes and SKUs, and filters by category", async () => {
    const { silk, cotton, alpha, beta, delta, epsilon, gamma } = await seedCatalogue();
    const ruby = await makeVariant(alpha.product.id, { name: "Ruby Red", sku: "RUBY-RED-01", stock: 1 });

    const ids = async (input: InventoryListQueryInput) => (await list(input)).data.map((row) => row.variantId);

    expect(await ids({ search: "ALPHA" })).toEqual([alpha.variant.id, ruby.id]);
    expect(await ids({ search: alpha.product.productCode })).toEqual([alpha.variant.id, ruby.id]);
    expect(await ids({ search: "ruby-red" })).toEqual([ruby.id]);
    expect(await ids({ search: "Ruby" })).toEqual([ruby.id]);
    expect(await ids({ search: beta.variant.sku.toLowerCase() })).toEqual([beta.variant.id]);
    expect(await ids({ search: "default" })).toEqual([]);
    expect(await ids({ search: "%" })).toEqual([]);
    expect(await ids({ search: "_" })).toEqual([]);
    expect(await ids({ categoryId: cotton.id })).toEqual([beta.variant.id, gamma.variant.id]);
    // Ruby (1 unit, default threshold 3) is low stock too; rows are sorted by product name.
    expect(await ids({ categoryId: silk.id, stock: "low_stock" })).toEqual([
      ruby.id,
      delta.variant.id,
      epsilon.variant.id,
    ]);

    const rubyRow = (await list({ search: "ruby" })).data[0];
    expect(rubyRow).toMatchObject({ variantName: "Ruby Red", sku: "RUBY-RED-01", productName: "Alpha Silk" });
  });

  it("sorts and paginates, counting the total even past the last page", async () => {
    const { alpha, beta, delta, epsilon, gamma } = await seedCatalogue();

    const order = async (sort: string) =>
      (await list({ sort: sort as InventoryListQueryInput["sort"] })).data.map((row) => row.variantId);

    expect(await order("available_asc")).toEqual([gamma, beta, epsilon, delta, alpha].map((p) => p.variant.id));
    expect(await order("available_desc")).toEqual([alpha, delta, epsilon, beta, gamma].map((p) => p.variant.id));
    expect(await order("name_asc")).toEqual([alpha, beta, delta, epsilon, gamma].map((p) => p.variant.id));
    await adjust(beta.variant.id, { kind: "replenish", quantity: 1 });
    expect((await order("updated_desc"))[0]).toBe(beta.variant.id);

    const first = await list({ pageSize: "2", sort: "name_asc" });
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect(first.data.map((row) => row.variantId)).toEqual([alpha.variant.id, beta.variant.id]);
    const last = await list({ pageSize: "2", page: "3" });
    expect(last.data.map((row) => row.variantId)).toEqual([gamma.variant.id]);
    const beyond = await list({ pageSize: "2", page: "4" });
    expect(beyond.data).toEqual([]);
    expect(beyond.meta).toEqual({ page: 4, pageSize: 2, total: 5, totalPages: 3 });
    const empty = await list({ search: "no such saree", page: "2" });
    expect(empty.meta.total).toBe(0);
  });

  it("returns thumbnails, preferring the variant's own image over product images", async () => {
    const { product, variant } = await makeProduct({ name: "Image Saree", stock: 1 });
    const red = await makeVariant(product.id, { name: "Red", stock: 1 });
    const blue = await makeVariant(product.id, { name: "Blue", stock: 1 });
    await image(product.id, "red", { variantId: red.id, thumbnail: false, sortOrder: 0 });
    await image(product.id, "general", { sortOrder: 1 });
    const { variant: bare } = await makeProduct({ name: "No Image Saree", stock: 1 });
    const { product: onlyRedProduct } = await makeProduct({ name: "Variant Image Saree", stock: 1 });
    const onlyRed = await makeVariant(onlyRedProduct.id, { name: "Red", stock: 1 });
    const onlyBlue = await makeVariant(onlyRedProduct.id, { name: "Blue", stock: 1 });
    await image(onlyRedProduct.id, "only-red", { variantId: onlyRed.id });

    const rows = new Map((await list()).data.map((row) => [row.variantId, row.thumbnailUrl]));

    expect(rows.get(red.id)).toBe("/media/products/2026/11/red.webp");
    expect(rows.get(blue.id)).toBe("/media/products/2026/11/general-thumb.webp");
    expect(rows.get(variant.id)).toBe("/media/products/2026/11/general-thumb.webp");
    expect(rows.get(bare.id)).toBeNull();
    expect(rows.get(onlyRed.id)).toBe("/media/products/2026/11/only-red-thumb.webp");
    expect(rows.get(onlyBlue.id)).toBe("/media/products/2026/11/only-red-thumb.webp");
  });
});

describe("getInventorySummary", () => {
  it("totals everything on the shelf (paused items too) at its effective cost, and alerts only on items on sale", async () => {
    await updateSettings({ defaultLowStockThreshold: 5 });
    const main = await makeProduct({ stock: 10, costPrice: 50_000 }); // 10 × 50,000
    await makeVariant(main.product.id, { name: "Red", stock: 3, costPrice: 70_000 }); // 3 × 70,000, low
    await makeVariant(main.product.id, { name: "Gift", stock: 2, costPrice: 0 }); // zero-cost override, low
    const blue = await makeVariant(main.product.id, { name: "Blue", stock: 7 }); // paused: valued, no alert
    await db.productVariant.update({ where: { id: blue.id }, data: { status: "INACTIVE" } });
    const grey = await makeVariant(main.product.id, { name: "Grey", stock: 9 });
    await db.productVariant.update({ where: { id: grey.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    await makeProduct({ stock: 0, costPrice: 30_000 }); // out of stock
    const reserved = await makeProduct({ stock: 4, costPrice: 20_000 }); // 4 × 20,000; 1 reserved → available 3, low
    await makeOrder({ lines: [{ variantId: reserved.variant.id, quantity: 1 }], status: "CONFIRMED" });
    const damaged = await makeProduct({ stock: 2, costPrice: 10_000 }); // 1 damaged → 1 × 10,000, low
    await adjust(damaged.variant.id, { kind: "damage", quantity: 1, reason: "Torn" });
    const archived = await makeProduct({ stock: 100, costPrice: 1_000 });
    await archiveProduct(archived.product.id);
    await makeProduct({ stock: 6, costPrice: 15_000, status: "DRAFT" }); // 6 × 15,000

    // On the shelf (not archived): the paused Blue and the draft product count in the totals and the
    // value; the alerts count only items on sale (30 Nov 2026: the owner's choice).
    expect(await getInventorySummary()).toEqual({
      variantCount: 8,
      totalPhysical: 10 + 3 + 2 + 7 + 0 + 4 + 1 + 6,
      totalAvailable: 10 + 3 + 2 + 7 + 0 + 3 + 1 + 6,
      totalReserved: 1,
      totalDamaged: 1,
      lowStockCount: 4,
      outOfStockCount: 1,
      valuation: 10 * 50_000 + 3 * 70_000 + 0 + 7 * 50_000 + 4 * 20_000 + 10_000 + 6 * 15_000,
      defaultLowStockThreshold: 5,
    });
  });

  it("returns zeros for an empty catalogue", async () => {
    expect(await getInventorySummary()).toMatchObject({
      variantCount: 0,
      totalPhysical: 0,
      totalAvailable: 0,
      totalReserved: 0,
      totalDamaged: 0,
      lowStockCount: 0,
      outOfStockCount: 0,
      valuation: 0,
    });
  });
});

describe("getInventoryItem", () => {
  it("returns the row with its 20 most recent movements, newest first", async () => {
    const { variant } = await makeProduct({ stock: 1 });
    for (let index = 0; index < 25; index += 1) {
      await adjust(variant.id, { kind: "replenish", quantity: 1 });
    }

    const item = await getInventoryItem(variant.id);

    expect(item).toMatchObject({ variantId: variant.id, physical: 26, available: 26 });
    expect(item.movements).toHaveLength(RECENT_MOVEMENTS_LIMIT);
    expect(item.movements.map((movement) => movement.stockAfter)).toEqual(
      Array.from({ length: 20 }, (_, index) => 26 - index),
    );
    expect(item.movements.every((movement) => movement.variantId === variant.id && movement.actor === "admin")).toBe(
      true,
    );
  });

  it("returns archived items and reports unknown variants as not found", async () => {
    const { product, variant } = await makeProduct({ stock: 2 });
    await archiveProduct(product.id);
    const item = await getInventoryItem(variant.id);
    expect(item).toMatchObject({ isArchived: true, physical: 2 });
    expect(item.movements.map((movement) => movement.type)).toEqual(["OPENING_STOCK"]);

    await expect(getInventoryItem(randomUUID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(getInventoryItem("summary")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("listMovements", () => {
  async function seedLedger() {
    const saree = await makeProduct({ name: "Kanchipuram Gold", stock: 5 });
    const red = await makeVariant(saree.product.id, { name: "Red", stock: 0 });
    await adjust(red.id, { kind: "replenish", quantity: 4, reason: "Restock" });
    const order = await makeOrder({ lines: [{ variantId: saree.variant.id, quantity: 2 }], status: "CONFIRMED" });
    const other = await makeProduct({ name: "Other Saree", stock: 3 });
    await adjust(other.variant.id, { kind: "adjust", delta: -1, reason: "Gifted to a client" });
    return { saree, red, order, other };
  }

  it("joins product, variant and order details and tells system from admin movements", async () => {
    const { saree, red, order } = await seedLedger();

    const result = await movements({ productId: saree.product.id });

    expect(result.meta).toEqual({ page: 1, pageSize: 20, total: 3, totalPages: 1 });
    const [reservation, replenishment, opening] = result.data;
    const orderItem = order.items[0]!;
    expect(reservation).toMatchObject({
      type: "ORDER_RESERVATION",
      productId: saree.product.id,
      productName: "Kanchipuram Gold",
      productCode: saree.product.productCode,
      variantId: saree.variant.id,
      variantName: null,
      sku: saree.variant.sku,
      quantity: 2,
      stockDelta: 0,
      reservedDelta: 2,
      reservedBefore: 0,
      reservedAfter: 2,
      availableBefore: 5,
      availableAfter: 3,
      orderId: order.id,
      orderItemId: orderItem.id,
      orderNumber: order.orderNumber,
      referenceKey: `order-item:${orderItem.id}:reserve`,
      adminId: null,
      actor: "system",
    });
    expect(replenishment).toMatchObject({
      type: "REPLENISHMENT",
      variantId: red.id,
      variantName: "Red",
      sku: red.sku,
      reason: "Restock",
      orderNumber: null,
      adminId: ctx.adminId,
      actor: "admin",
    });
    expect(opening).toMatchObject({
      type: "OPENING_STOCK",
      variantId: saree.variant.id,
      stockAfter: 5,
      actor: "system",
    });
    expect(Date.parse(reservation!.createdAt)).toBeGreaterThanOrEqual(Date.parse(opening!.createdAt));
  });

  it("filters by variant, order and type, and paginates newest first", async () => {
    const { saree, red, order, other } = await seedLedger();

    expect((await movements({ variantId: red.id })).data.map((m) => m.type)).toEqual(["REPLENISHMENT"]);
    expect((await movements({ variantId: saree.variant.id })).data.map((m) => m.type)).toEqual([
      "ORDER_RESERVATION",
      "OPENING_STOCK",
    ]);
    expect((await movements({ orderId: order.id })).data.map((m) => m.type)).toEqual(["ORDER_RESERVATION"]);
    expect((await movements({ type: "OPENING_STOCK" })).data.map((m) => m.variantId)).toEqual([
      other.variant.id,
      saree.variant.id,
    ]);
    expect((await movements({ type: "MANUAL_ADJUSTMENT", productId: saree.product.id })).data).toEqual([]);

    const all = await movements();
    expect(all.meta.total).toBe(5);
    expect(all.data[0]).toMatchObject({ type: "MANUAL_ADJUSTMENT", variantId: other.variant.id, stockDelta: -1 });
    const second = await movements({ page: "2", pageSize: "2" });
    expect(second.meta).toEqual({ page: 2, pageSize: 2, total: 5, totalPages: 3 });
    expect(second.data.map((m) => m.id)).toEqual(all.data.slice(2, 4).map((m) => m.id));
  });

  it("filters by business-local calendar days using the time zone from settings", async () => {
    const { product, variant } = await makeProduct({ stock: 0 });
    const inventory = await db.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    // Ledger rows at fixed instants around midnight in India (UTC+5:30). Test fixture only: application
    // code writes movements exclusively through inventory.core.
    const instants = [
      "2026-03-01T18:29:59.999Z",
      "2026-03-01T18:30:00.000Z",
      "2026-03-02T18:29:59.999Z",
      "2026-03-02T18:30:00.000Z",
    ];
    for (const [index, instant] of instants.entries()) {
      await db.inventoryMovement.create({
        data: {
          inventoryId: inventory.id,
          productId: product.id,
          variantId: variant.id,
          type: "REPLENISHMENT",
          quantity: 1,
          stockDelta: 1,
          stockBefore: index,
          stockAfter: index + 1,
          reservedDelta: 0,
          reservedBefore: 0,
          reservedAfter: 0,
          damagedDelta: 0,
          damagedBefore: 0,
          damagedAfter: 0,
          reason: `fixture ${index}`,
          createdAt: new Date(instant),
        },
      });
    }
    const reasons = async (input: InventoryMovementsQueryInput) => (await movements(input)).data.map((m) => m.reason);

    expect(await reasons({ from: "2026-03-02", to: "2026-03-02" })).toEqual(["fixture 2", "fixture 1"]);
    expect(await reasons({ from: "2026-03-01", to: "2026-03-01" })).toEqual(["fixture 0"]);
    expect(await reasons({ from: "2026-03-01", to: "2026-03-02" })).toEqual(["fixture 2", "fixture 1", "fixture 0"]);
    expect(await reasons({ from: "2026-03-03" })).toEqual(["fixture 3"]);
    expect(await reasons({ to: "2026-03-01" })).toEqual(["fixture 0"]);

    await updateSettings({ timeZone: "UTC" });
    expect(await reasons({ from: "2026-03-02", to: "2026-03-02" })).toEqual(["fixture 3", "fixture 2"]);
    expect(await reasons({ to: "2026-03-01" })).toEqual(["fixture 1", "fixture 0"]);
  });

  it("includes today's movements when filtering by today's business date", async () => {
    const { variant } = await makeProduct({ stock: 0 });
    const result = await adjust(variant.id, { kind: "replenish", quantity: 2 });
    const today = toZonedDateOnly(new Date(result.data.movement!.createdAt), "Asia/Kolkata");

    expect((await movements({ variantId: variant.id, from: today, to: today })).data).toHaveLength(1);
    expect((await movements({ variantId: variant.id, to: "2026-01-01" })).data).toHaveLength(0);
  });
});
