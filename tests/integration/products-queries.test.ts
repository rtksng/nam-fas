import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { resolveVariantPricing } from "@/modules/products/pricing.rules";
import { searchSellableVariantsQuerySchema } from "@/modules/products/products.schemas";
import {
  archiveProduct,
  archiveVariant,
  getProduct,
  searchSellableVariants,
} from "@/modules/products/products.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeCategory, makeOrder } from "../helpers/factories";
import {
  installTemporaryProductStorage,
  productCommands,
  productInput,
  uploadProductImage,
} from "../helpers/products-fixtures";

installTemporaryProductStorage();

let ctx: ServiceContext;
let categoryId: string;
const { create, update, createVariant, addImage, list } = productCommands(() => ctx);

beforeEach(async () => {
  ctx = await adminContext();
  categoryId = (await makeCategory({ name: "Silk Sarees" })).id;
});

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
const search = (query: { search?: string; limit?: number | string } = {}) =>
  searchSellableVariants(searchSellableVariantsQuerySchema.parse(query));

describe("listProducts filters", () => {
  it("filters by status (ARCHIVED hidden by default), category and search incl. variant SKUs", async () => {
    const cotton = await makeCategory({ name: "Cotton Sarees" });
    const banarasi = await create(
      productInput(categoryId, { name: "Banarasi Silk", sku: "LST-001", status: "ACTIVE" }),
    );
    const chanderi = await create(productInput(cotton.id, { name: "Chanderi Cotton", sku: "LST-002" }));
    const kota = await create(productInput(cotton.id, { name: "Kota Doria", sku: "LST-003", status: "INACTIVE" }));
    await createVariant(kota.id, { name: "Pink", sku: "KD_PINK", defaultVariantName: "White" });
    const lookalike = await create(productInput(categoryId, { name: "Plain Saree", sku: "KDXP-1", status: "ACTIVE" }));
    const tussar = await create(productInput(categoryId, { name: "Tussar Silk", sku: "LST-004", status: "ACTIVE" }));
    await archiveProduct(tussar.id, ctx);

    const all = await list();
    expect(all.meta).toEqual({ page: 1, pageSize: 20, total: 4, totalPages: 1 });
    expect(ids(all.data).sort()).toEqual([banarasi.id, chanderi.id, kota.id, lookalike.id].sort());
    expect(ids((await list({ status: "ARCHIVED" })).data)).toEqual([tussar.id]);
    expect(ids((await list({ status: "DRAFT" })).data)).toEqual([chanderi.id]);
    expect(ids((await list({ categoryId: cotton.id })).data).sort()).toEqual([chanderi.id, kota.id].sort());
    expect(ids((await list({ categoryId: cotton.id, status: "INACTIVE" })).data)).toEqual([kota.id]);

    expect(ids((await list({ search: "doria" })).data)).toEqual([kota.id]);
    expect(ids((await list({ search: "lst-001" })).data)).toEqual([banarasi.id]);
    expect(ids((await list({ search: "PRD-00002" })).data)).toEqual([chanderi.id]);
    expect(ids((await list({ search: "kd_pink" })).data)).toEqual([kota.id]);
    // LIKE wildcards in the search are matched literally ("D_P" must not match "DXP").
    expect(ids((await list({ search: "D_P" })).data)).toEqual([kota.id]);
    expect((await list({ search: "%" })).meta.total).toBe(0);
    expect(ids((await list({ search: "tussar", status: "ARCHIVED" })).data)).toEqual([tussar.id]);
    expect((await list({ search: "tussar" })).meta.total).toBe(0);
  });

  it("sorts by price, name and creation date, with pagination totals", async () => {
    const specs = [
      { name: "cherry Saree", sellingPrice: 300_000, day: 3 },
      { name: "Apple Saree", sellingPrice: 500_000, day: 1 },
      { name: "banana Saree", sellingPrice: 100_000, day: 5 },
      { name: "Date Saree", sellingPrice: 400_000, day: 2 },
      { name: "Elder Saree", sellingPrice: 200_000, day: 4 },
    ];
    const byName = new Map<string, string>();
    for (const spec of specs) {
      const product = await create(
        productInput(categoryId, {
          name: spec.name,
          status: "ACTIVE",
          pricing: { costPrice: 1_000, mrp: 600_000, sellingPrice: spec.sellingPrice },
        }),
      );
      await db.product.update({
        where: { id: product.id },
        data: { createdAt: new Date(Date.UTC(2026, 10, spec.day)) },
      });
      byName.set(spec.name, product.id);
    }
    const order = (...names: string[]) => names.map((name) => byName.get(name));

    expect(ids((await list({ sort: "price_asc" })).data)).toEqual(
      order("banana Saree", "Elder Saree", "cherry Saree", "Date Saree", "Apple Saree"),
    );
    expect(ids((await list({ sort: "price_desc" })).data)).toEqual(
      order("Apple Saree", "Date Saree", "cherry Saree", "Elder Saree", "banana Saree"),
    );
    expect(ids((await list({ sort: "name_asc" })).data)).toEqual(
      order("Apple Saree", "banana Saree", "cherry Saree", "Date Saree", "Elder Saree"),
    );
    const newestFirst = order("banana Saree", "Elder Saree", "cherry Saree", "Date Saree", "Apple Saree");
    expect(ids((await list()).data)).toEqual(newestFirst);
    expect(ids((await list({ sort: "created_asc" })).data)).toEqual([...newestFirst].reverse());

    // A discount changes the final price the list sorts by.
    await update(byName.get("Apple Saree")!, { pricing: { discountType: "FIXED", discountValue: 450_000 } });
    expect(ids((await list({ sort: "price_asc" })).data)[0]).toBe(byName.get("Apple Saree"));

    const page1 = await list({ sort: "name_asc", page: 1, pageSize: 2 });
    const page3 = await list({ sort: "name_asc", page: "3", pageSize: "2" });
    expect(page1.meta).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect(ids(page1.data)).toEqual(order("Apple Saree", "banana Saree"));
    expect(ids(page3.data)).toEqual(order("Elder Saree"));
    expect(page3.meta).toEqual({ page: 3, pageSize: 2, total: 5, totalPages: 3 });
    const beyond = await list({ page: 9, pageSize: 2 });
    expect(beyond.data).toEqual([]);
    expect(beyond.meta.total).toBe(5);
    // Filters apply to the total too.
    await update(byName.get("Date Saree")!, { status: "DRAFT" });
    expect((await list({ status: "ACTIVE", pageSize: 1 })).meta).toEqual({
      page: 1,
      pageSize: 1,
      total: 4,
      totalPages: 4,
    });
  });

  it("filters by stock with each variant's threshold, else the business default", async () => {
    await ensureSettings();
    await db.businessSettings.update({ where: { id: 1 }, data: { defaultLowStockThreshold: 4 } });
    const make = (name: string, extra: Parameters<typeof productInput>[1] = {}) =>
      create(productInput(categoryId, { name, status: "ACTIVE", ...extra }));

    const plenty = await make("Plenty", { openingStock: 10 });
    const few = await make("Few", { openingStock: 3 });
    const none = await make("None");
    const ownThreshold = await make("Own Threshold", { openingStock: 8, lowStockThreshold: 10 });
    const zeroThreshold = await make("Zero Threshold", { openingStock: 1, lowStockThreshold: 0 });
    // Low stock only counts ACTIVE variants; in/out of stock count every non-archived variant.
    const inactiveLow = await make("Inactive Low", { openingStock: 20 });
    await createVariant(inactiveLow.id, {
      name: "Blue",
      sku: "STK-BLU",
      status: "INACTIVE",
      openingStock: 2,
      defaultVariantName: "Red",
    });
    const archivedLow = await make("Archived Low", { openingStock: 3 });
    await createVariant(archivedLow.id, { name: "Blue", sku: "STK-BLU2", openingStock: 50, defaultVariantName: "Red" });
    const archivedRed = (await getProduct(archivedLow.id)).variants.find((variant) => variant.name === "Red")!;
    await archiveVariant(archivedLow.id, archivedRed.id, ctx);
    const onlyInactiveStock = await make("Only Inactive Stock");
    await createVariant(onlyInactiveStock.id, {
      name: "Blue",
      sku: "STK-BLU3",
      status: "INACTIVE",
      openingStock: 6,
      defaultVariantName: "Red",
    });
    // Physically present but fully reserved: out of stock.
    const reserved = await make("Reserved", { openingStock: 2 });
    await makeOrder({ lines: [{ variantId: reserved.variants[0]!.id, quantity: 2 }], status: "CONFIRMED" });

    const matching = async (stock: "in_stock" | "low_stock" | "out_of_stock") => {
      const result = await list({ stock, pageSize: 100 });
      expect(result.meta.total).toBe(result.data.length);
      return ids(result.data).sort();
    };
    expect(await matching("in_stock")).toEqual(
      ids([plenty, few, ownThreshold, zeroThreshold, inactiveLow, archivedLow, onlyInactiveStock]).sort(),
    );
    expect(await matching("low_stock")).toEqual(ids([few, ownThreshold]).sort());
    expect(await matching("out_of_stock")).toEqual(ids([none, reserved]).sort());

    const reservedRow = (await list({ search: reserved.sku })).data[0]!;
    expect(reservedRow.stock).toEqual({ physical: 2, available: 0, reserved: 2 });
    expect((await list({ search: archivedLow.sku })).data[0]).toMatchObject({
      variantCount: 1,
      stock: { physical: 50, available: 50, reserved: 0 },
    });

    // The default threshold comes from the settings at query time.
    await db.businessSettings.update({ where: { id: 1 }, data: { defaultLowStockThreshold: 2 } });
    expect(await matching("low_stock")).toEqual(ids([ownThreshold]).sort());
    // Stock filters combine with the other filters.
    expect(ids((await list({ stock: "low_stock", search: "own" })).data)).toEqual([ownThreshold.id]);
    expect((await list({ stock: "low_stock", status: "DRAFT" })).meta.total).toBe(0);
  });

  it("uses a default threshold of 5 when the business settings do not exist yet", async () => {
    expect(await db.businessSettings.count()).toBe(0);
    const five = await create(productInput(categoryId, { openingStock: 5 }));
    const six = await create(productInput(categoryId, { openingStock: 6 }));
    expect(ids((await list({ stock: "low_stock" })).data)).toEqual([five.id]);
    expect(ids((await list({ stock: "in_stock" })).data).sort()).toEqual([five.id, six.id].sort());
    expect((await getProduct(five.id)).variants[0]!.inventory).toMatchObject({
      lowStockThreshold: null,
      effectiveLowStockThreshold: 5,
      stockLevel: "low_stock",
    });
  });
});

describe("DTO shapes", () => {
  it("returns list rows with category, prices, primary image, variant count and stock totals", async () => {
    const product = await create(
      productInput(categoryId, {
        name: "Ilkal Saree",
        sku: "ILK-001",
        status: "ACTIVE",
        isFeatured: true,
        openingStock: 6,
        pricing: {
          costPrice: 50_000,
          mrp: 130_000,
          sellingPrice: 120_000,
          discountType: "FIXED",
          discountValue: 10_000,
        },
      }),
    );
    await createVariant(product.id, { name: "Green", sku: "ILK-001-GRN", openingStock: 4, defaultVariantName: "Red" });
    const upload = await uploadProductImage();
    await addImage(product.id, { key: upload.key, altText: "Ilkal drape" });

    const [row] = (await list()).data;
    const stored = await db.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row).toEqual({
      id: product.id,
      productCode: "PRD-00001",
      name: "Ilkal Saree",
      sku: "ILK-001",
      slug: "ilkal-saree",
      status: "ACTIVE",
      isFeatured: true,
      category: { id: categoryId, name: "Silk Sarees" },
      mrp: 130_000,
      sellingPrice: 120_000,
      finalPrice: 110_000,
      primaryImage: {
        url: `/media/${upload.key}`,
        thumbnailUrl: `/media/${upload.thumbnailKey}`,
        altText: "Ilkal drape",
      },
      variantCount: 2,
      stock: { physical: 10, available: 10, reserved: 0 },
      updatedAt: stored.updatedAt.toISOString(),
    });
  });

  it("returns the full product detail for the edit page", async () => {
    const product = await create(
      productInput(categoryId, {
        sku: "DTL-001",
        openingStock: 3,
        pricing: { costPrice: 50_000, mrp: 130_000, sellingPrice: 120_000, taxRateBps: 500, hsnCode: "5007" },
      }),
    );
    const blue = await createVariant(product.id, {
      name: "Blue",
      sku: "DTL-001-BLU",
      sellingPrice: 125_000,
      defaultVariantName: "Red",
    });
    const upload = await uploadProductImage();
    await addImage(product.id, { key: upload.key, variantId: blue.id });

    const detail = await getProduct(product.id);
    expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
    expect(Object.keys(detail).sort()).toEqual(
      [
        "id",
        "productCode",
        "name",
        "slug",
        "sku",
        "categoryId",
        "category",
        "shortDescription",
        "description",
        "tags",
        "status",
        "isFeatured",
        "fabric",
        "sareeType",
        "color",
        "pattern",
        "design",
        "weavingType",
        "borderType",
        "palluDesign",
        "workType",
        "occasions",
        "sareeLengthCm",
        "sareeWidthCm",
        "hasBlousePiece",
        "blousePieceDetails",
        "washCare",
        "weightGrams",
        "packageLengthCm",
        "packageWidthCm",
        "packageHeightCm",
        "countryOfOrigin",
        "additionalSpecs",
        "pricing",
        "hasVariants",
        "variants",
        "images",
        "stock",
        "archivedAt",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    expect(detail.category).toEqual({ id: categoryId, name: "Silk Sarees", slug: "silk-sarees", status: "ACTIVE" });
    expect(detail.pricing).toEqual({
      costPrice: 50_000,
      mrp: 130_000,
      sellingPrice: 120_000,
      discountType: "NONE",
      discountValue: 0,
      discountAmount: 0,
      finalPrice: 120_000,
      taxRateBps: 500,
      hsnCode: "5007",
    });
    expect(detail.variants.map((variant) => variant.name)).toEqual(["Red", "Blue"]);
    expect(detail.variants[1]).toEqual({
      id: blue.id,
      productId: product.id,
      sku: "DTL-001-BLU",
      name: "Blue",
      isDefault: false,
      color: null,
      pattern: null,
      design: null,
      costPrice: null,
      sellingPrice: 125_000,
      status: "ACTIVE",
      sortOrder: 1,
      pricing: {
        costPrice: 50_000,
        mrp: 130_000,
        sellingPrice: 125_000,
        discountPerUnit: 0,
        finalPrice: 125_000,
        taxRateBps: 500,
      },
      inventory: {
        physical: 0,
        reserved: 0,
        available: 0,
        damaged: 0,
        lowStockThreshold: null,
        effectiveLowStockThreshold: 5,
        stockLevel: "out_of_stock",
      },
      archivedAt: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(detail.images).toHaveLength(1);
    expect(detail.images[0]).toEqual({
      id: expect.any(String),
      productId: product.id,
      variantId: blue.id,
      key: upload.key,
      url: `/media/${upload.key}`,
      thumbnailKey: upload.thumbnailKey,
      thumbnailUrl: `/media/${upload.thumbnailKey}`,
      altText: detail.name,
      width: 400,
      height: 400,
      sizeBytes: upload.sizeBytes,
      mimeType: "image/webp",
      sortOrder: 0,
      isPrimary: true,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(detail.stock).toEqual({ physical: 3, available: 3, reserved: 0, damaged: 0 });
  });
});

describe("searchSellableVariants", () => {
  async function catalogue() {
    const banarasi = await create(
      productInput(categoryId, {
        name: "Banarasi Silk Saree",
        sku: "SEL-BAN",
        status: "ACTIVE",
        openingStock: 5,
        pricing: {
          costPrice: 80_000,
          mrp: 200_000,
          sellingPrice: 150_000,
          discountType: "PERCENTAGE",
          discountValue: 1000,
        },
      }),
    );
    const red = banarasi.variants[0]!;
    const blue = await createVariant(banarasi.id, {
      name: "Blue",
      sku: "SEL-BAN-BLU",
      costPrice: 90_000,
      sellingPrice: 180_000,
      openingStock: 4,
      defaultVariantName: "Red",
    });
    await createVariant(banarasi.id, { name: "Green", sku: "SEL-BAN-GRN", status: "INACTIVE", openingStock: 9 });
    const yellow = await createVariant(banarasi.id, { name: "Yellow", sku: "SEL-BAN-YLW", openingStock: 9 });
    await archiveVariant(banarasi.id, yellow.id, ctx);
    const general = await uploadProductImage();
    const blueImage = await uploadProductImage();
    await addImage(banarasi.id, { key: general.key });
    await addImage(banarasi.id, { key: blueImage.key, variantId: blue.id });

    const cotton = await create(
      productInput(categoryId, {
        name: "Cotton Saree",
        sku: "SEL-COT",
        status: "INACTIVE",
        openingStock: 2,
        pricing: { costPrice: 20_000, mrp: 60_000, sellingPrice: 50_000, taxRateBps: 500, hsnCode: "5208" },
      }),
    );
    await makeOrder({ lines: [{ variantId: cotton.variants[0]!.id, quantity: 1 }], status: "CONFIRMED" });
    const aari = await create(productInput(categoryId, { name: "Aari Saree", sku: "SEL-BAN-AARI", status: "ACTIVE" }));
    await create(productInput(categoryId, { name: "Draft Saree", sku: "SEL-DRF", openingStock: 3 }));
    const old = await create(productInput(categoryId, { name: "Old Saree", sku: "SEL-OLD", status: "ACTIVE" }));
    await archiveProduct(old.id, ctx);
    return { banarasi, red, blue, cotton, aari, general, blueImage };
  }

  it("returns ACTIVE variants of ACTIVE and INACTIVE products with resolved prices, stock and thumbnails", async () => {
    const { banarasi, red, blue, cotton, aari, general, blueImage } = await catalogue();
    const rows = await search();
    expect(rows.map((row) => row.variantId)).toEqual([aari.variants[0]!.id, red.id, blue.id, cotton.variants[0]!.id]);
    expect(rows[1]).toEqual({
      productId: banarasi.id,
      variantId: red.id,
      productCode: "PRD-00001",
      productName: "Banarasi Silk Saree",
      productStatus: "ACTIVE",
      variantName: "Red",
      sku: "SEL-BAN",
      hsnCode: null,
      pricing: {
        costPrice: 80_000,
        mrp: 200_000,
        sellingPrice: 150_000,
        discountPerUnit: 15_000,
        finalPrice: 135_000,
        taxRateBps: 0,
      },
      available: 5,
      thumbnailUrl: `/media/${general.thumbnailKey}`,
    });
    expect(rows[2]).toMatchObject({
      variantName: "Blue",
      sku: "SEL-BAN-BLU",
      pricing: { costPrice: 90_000, sellingPrice: 180_000, discountPerUnit: 18_000, finalPrice: 162_000 },
      available: 4,
      thumbnailUrl: `/media/${blueImage.thumbnailKey}`,
    });
    expect(rows[3]).toEqual({
      productId: cotton.id,
      variantId: cotton.variants[0]!.id,
      productCode: "PRD-00002",
      productName: "Cotton Saree",
      productStatus: "INACTIVE",
      variantName: null,
      sku: "SEL-COT",
      hsnCode: "5208",
      pricing: {
        costPrice: 20_000,
        mrp: 60_000,
        sellingPrice: 50_000,
        discountPerUnit: 0,
        finalPrice: 50_000,
        taxRateBps: 500,
      },
      available: 1,
      thumbnailUrl: null,
    });
    // The prices match what an order line would resolve for the same variant.
    const variant = await db.productVariant.findUniqueOrThrow({ where: { id: blue.id }, include: { product: true } });
    expect(rows[2]!.pricing).toEqual(resolveVariantPricing(variant.product, variant));
  });

  it("matches product names, codes and SKUs and variant names/SKUs, exact SKU matches first", async () => {
    const { red, blue, cotton, aari } = await catalogue();
    const variantIds = async (query: { search?: string; limit?: number | string }) =>
      (await search(query)).map((row) => row.variantId);

    expect(await variantIds({ search: "blue" })).toEqual([blue.id]);
    expect(await variantIds({ search: "sel-ban" })).toEqual([red.id, blue.id, aari.variants[0]!.id]);
    expect(await variantIds({ search: "SEL-BAN-BLU" })).toEqual([blue.id]);
    expect(await variantIds({ search: "PRD-00002" })).toEqual([cotton.variants[0]!.id]);
    expect(await variantIds({ search: "cotton" })).toEqual([cotton.variants[0]!.id]);
    // Never DRAFT/ARCHIVED products, never INACTIVE/ARCHIVED variants, never the "Default" label.
    for (const term of ["draft", "SEL-DRF", "old saree", "SEL-OLD", "green", "SEL-BAN-YLW", "default"]) {
      expect(await variantIds({ search: term }), term).toEqual([]);
    }
    expect(await variantIds({ search: "saree", limit: "2" })).toHaveLength(2);
    expect(searchSellableVariantsQuerySchema.safeParse({ limit: "21" }).success).toBe(false);
    expect(searchSellableVariantsQuerySchema.parse({ limit: "" }).limit).toBe(10);

    // Status changes take effect immediately.
    await update(cotton.id, { status: "DRAFT" });
    expect(await variantIds({ search: "cotton" })).toEqual([]);
  });
});
