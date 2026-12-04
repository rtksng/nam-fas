import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as cartQuoteRoute } from "@/app/api/public/cart/quote/route";
import { GET as deliveryRoute } from "@/app/api/public/delivery/route";
import { GET as productRoute } from "@/app/api/public/products/[slug]/route";
import { GET as productsRoute } from "@/app/api/public/products/route";
import { resetEnvCache } from "@/config/env";
import { db } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { catalogVersion } from "@/modules/catalog/catalog.cache";
import { publicProductsQuerySchema } from "@/modules/catalog/catalog.schemas";
import {
  checkDelivery,
  getPublicFilters,
  getPublicProduct,
  getPublicShop,
  listPublicCategories,
  listPublicProducts,
  listPublicSitemap,
  quoteCart,
} from "@/modules/catalog/catalog.service";

import { ensureSettings, makeCategory, makeProduct, makeVariant } from "../helpers/factories";

/**
 * The public catalog (docs/storefront-plan.md §4): what the website shows, its filters and sorting, the
 * cart quote, and that an edit in the admin shows at once although answers are cached.
 */

// The public routes never ask who is signed in; the admin session module (Auth.js) is not loaded.
vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => null,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

type Query = Record<string, string | string[]>;
const list = (query: Query = {}) => listPublicProducts(publicProductsQuerySchema.parse(query));
const slugs = async (query: Query = {}) => (await list(query)).data.map((card) => card.slug);

async function product(
  name: string,
  options: Parameters<typeof makeProduct>[0] & {
    attributes?: Partial<{
      fabric: string;
      color: string;
      sareeType: string;
      occasions: string[];
      isFeatured: boolean;
      createdAt: Date;
    }>;
  } = {},
) {
  const { attributes, ...rest } = options;
  const made = await makeProduct({ name, stock: 10, ...rest });
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  await db.product.update({ where: { id: made.product.id }, data: { slug, ...attributes } });
  return { ...made, slug };
}

async function image(productId: string, key: string, sortOrder: number, variantId: string | null = null) {
  return db.productImage.create({
    data: {
      productId,
      variantId,
      storageKey: `products/2026/11/${key}.webp`,
      thumbnailKey: `products/2026/11/${key}-thumb.webp`,
      altText: `Photo ${key}`,
      width: 1200,
      height: 1600,
      sizeBytes: 1000,
      mimeType: "image/webp",
      sortOrder,
    },
  });
}

beforeEach(async () => {
  await ensureSettings({
    shopName: "Silk Corner",
    defaultShippingCharge: 9_900,
    freeShippingFrom: 300_000,
    codFee: 3_900,
  });
});

describe("the public product list", () => {
  it("shows only active products of active categories that have an active variant", async () => {
    const silk = await makeCategory({ name: "Silk Sarees" });
    const hidden = await makeCategory({ name: "Hidden", status: "INACTIVE" });
    await product("Shown", { categoryId: silk.id });
    await product("Draft", { categoryId: silk.id, status: "DRAFT" });
    await product("Paused", { categoryId: silk.id, status: "INACTIVE" });
    await product("In hidden category", { categoryId: hidden.id });
    const noVariant = await product("No active variant", { categoryId: silk.id });
    await db.productVariant.update({ where: { id: noVariant.variant.id }, data: { status: "INACTIVE" } });
    const archived = await product("Archived", { categoryId: silk.id });
    await db.product.update({
      where: { id: archived.product.id },
      data: { status: "ARCHIVED", archivedAt: new Date() },
    });

    expect(await slugs()).toEqual(["shown"]);
    const page = await list();
    expect(page.meta).toEqual({ page: 1, pageSize: 24, total: 1, totalPages: 1 });
  });

  it("filters by category, fabric, colour (variants too), type, occasion, price, featured and stock", async () => {
    const silk = await makeCategory({ name: "Silk Sarees" });
    const cotton = await makeCategory({ name: "Cotton Sarees" });
    const red = await product("Red Kanjivaram", {
      categoryId: silk.id,
      sellingPrice: 250_000,
      mrp: 300_000,
      attributes: {
        fabric: "Pure Silk",
        color: "Red",
        sareeType: "Kanjivaram",
        occasions: ["Wedding"],
        isFeatured: true,
      },
    });
    const blue = await product("Blue Cotton", {
      categoryId: cotton.id,
      sellingPrice: 90_000,
      mrp: 100_000,
      stock: 0,
      attributes: { fabric: "Cotton", color: "Blue", occasions: ["Daily wear", "Office"] },
    });
    await makeVariant(blue.product.id, { name: "Green", stock: 0 });
    await db.productVariant.updateMany({
      where: { productId: blue.product.id, name: "Green" },
      data: { color: "Green" },
    });

    expect(await slugs({ category: "silk-sarees" })).toEqual([red.slug]);
    expect(await slugs({ fabric: " pure SILK " })).toEqual([red.slug]);
    expect(await slugs({ color: "green" })).toEqual([blue.slug]);
    expect(await slugs({ sareeType: "kanjivaram" })).toEqual([red.slug]);
    expect(await slugs({ occasion: "office" })).toEqual([blue.slug]);
    expect(await slugs({ minPrice: "100000" })).toEqual([red.slug]);
    expect(await slugs({ maxPrice: "100000" })).toEqual([blue.slug]);
    expect(await slugs({ featured: "true" })).toEqual([red.slug]);
    expect(await slugs({ inStock: "true" })).toEqual([red.slug]);
    expect(await slugs({ fabric: "linen" })).toEqual([]);
    // Several values of one filter: either; every filter in use must still match.
    expect((await slugs({ fabric: "Cotton|pure silk" })).sort()).toEqual([blue.slug, red.slug].sort());
    expect((await slugs({ color: ["Red", "GREEN"] })).sort()).toEqual([blue.slug, red.slug].sort());
    expect(await slugs({ occasion: ["Wedding", "Office"], sareeType: ["Kanjivaram"] })).toEqual([red.slug]);
    expect(await slugs({ fabric: "Linen|Organza" })).toEqual([]);
  });

  it("marks sarees added in the last 14 days as new, shows the next photo on hover and lists colours", async () => {
    const fresh = await product("Fresh Organza", {});
    const old = await product("Old Linen", {});
    await db.product.update({
      where: { id: old.product.id },
      data: { createdAt: new Date(Date.now() - 20 * 86_400_000) },
    });
    await makeVariant(fresh.product.id, { name: "Teal", stock: 2 });
    await db.productVariant.updateMany({
      where: { productId: fresh.product.id, name: "Teal" },
      data: { color: "Teal" },
    });
    // As the admin does with a second colour: the internal default variant becomes a named one.
    await db.productVariant.updateMany({
      where: { productId: fresh.product.id, name: { not: "Teal" } },
      data: { color: "Pink", name: "Pink", isDefault: false, defaultForProductId: null },
    });
    const teal = await db.productVariant.findFirstOrThrow({ where: { productId: fresh.product.id, name: "Teal" } });
    await image(fresh.product.id, "main", 0);
    await image(fresh.product.id, "teal-only", 1, teal.id);
    await image(fresh.product.id, "close-up", 2);
    const cards = (await list()).data;
    const freshCard = cards.find((card) => card.slug === fresh.slug);
    const oldCard = cards.find((card) => card.slug === old.slug);
    expect(freshCard?.isNew).toBe(true);
    expect(freshCard?.image?.url).toContain("main.webp");
    expect(freshCard?.hoverImage?.url).toContain("close-up.webp");
    expect(freshCard?.colors.sort()).toEqual(["Pink", "Teal"]);
    expect(oldCard).toMatchObject({ isNew: false, colors: [] });
  });

  it("searches the name, fabric, colour, saree type and category: every word must match", async () => {
    const silk = await makeCategory({ name: "Silk Sarees" });
    const cotton = await makeCategory({ name: "Cotton Sarees" });
    const red = await product("Red Kanjivaram", {
      categoryId: silk.id,
      attributes: { fabric: "Pure Silk", color: "Red", sareeType: "Kanjivaram" },
    });
    const blue = await product("Blue Daily Wear", {
      categoryId: cotton.id,
      attributes: { fabric: "Cotton", color: "Blue" },
    });

    expect(await slugs({ q: "kanjivaram" })).toEqual([red.slug]);
    expect(await slugs({ q: "  SILK   red " })).toEqual([red.slug]);
    expect(await slugs({ q: "cotton" })).toEqual([blue.slug]);
    expect(await slugs({ q: "red cotton" })).toEqual([]);
    expect((await slugs({ q: "sarees" })).sort()).toEqual([blue.slug, red.slug].sort());
    // No pattern characters: "%" and "_" are plain text.
    expect(await slugs({ q: "%" })).toEqual([]);
    expect(await slugs({ q: "_" })).toEqual([]);
    expect(await slugs({ q: "kanji", category: "cotton-sarees" })).toEqual([]);
  });

  it("lists what the website shows for the sitemap", async () => {
    const shown = await makeCategory({ name: "Shown" });
    const hidden = await makeCategory({ name: "Hidden" });
    await db.category.update({ where: { id: hidden.id }, data: { status: "INACTIVE" } });
    const visible = await product("Visible Saree", { categoryId: shown.id });
    await product("Hidden Saree", { categoryId: hidden.id });
    expect(await listPublicSitemap()).toEqual({ products: [visible.slug], categories: ["shown"] });
  });

  it("sorts newest first or by price, 24 to a page", async () => {
    const category = await makeCategory();
    const base = Date.now() - 100 * 60_000;
    for (let index = 0; index < 25; index += 1) {
      await product(`Saree ${String(index).padStart(2, "0")}`, {
        categoryId: category.id,
        sellingPrice: 100_000 + index * 1_000,
        mrp: 300_000,
        attributes: { createdAt: new Date(base + index * 60_000) },
      });
    }
    const first = await list();
    expect(first.meta).toEqual({ page: 1, pageSize: 24, total: 25, totalPages: 2 });
    expect(first.data[0]?.slug).toBe("saree-24");
    expect((await list({ page: "2" })).data.map((card) => card.slug)).toEqual(["saree-00"]);
    expect((await list({ sort: "price_asc" })).data[0]?.price).toBe(100_000);
    expect((await list({ sort: "price_desc" })).data[0]?.price).toBe(124_000);
  });

  it("shows prices, the main photo and stock as a status on each card", async () => {
    const made = await product("Varied", { sellingPrice: 200_000, mrp: 300_000, stock: 2 });
    await makeVariant(made.product.id, { name: "Gold", sellingPrice: 260_000, stock: 1 });
    await image(made.product.id, "second", 2);
    await image(made.product.id, "first", 1);

    const [card] = (await list()).data;
    expect(card).toMatchObject({
      price: 200_000,
      priceMax: 260_000,
      mrp: 300_000,
      discountPercent: 33,
      stockStatus: "FEW_LEFT",
      image: { url: "/media/products/2026/11/first.webp", thumbnailUrl: "/media/products/2026/11/first-thumb.webp" },
    });
    expect(JSON.stringify(card)).not.toMatch(/costPrice|sku|productCode|physical|reserved|damaged|available/);
  });

  it("never shows a hidden colour's photo on a card or in the cart", async () => {
    const made = await product("Kota", { sellingPrice: 150_000, mrp: 200_000 });
    const hidden = await makeVariant(made.product.id, { name: "Unlaunched", stock: 3 });
    await db.productVariant.update({ where: { id: hidden.id }, data: { status: "INACTIVE" } });
    await image(made.product.id, "unlaunched", 0, hidden.id);
    await image(made.product.id, "own", 1);

    const [card] = (await list()).data;
    expect(card?.image?.url).toBe("/media/products/2026/11/own.webp");
    expect(JSON.stringify(card)).not.toMatch(new RegExp(`unlaunched|${hidden.id}`));
    const quote = await quoteCart({ items: [{ variantId: made.variant.id, quantity: 1 }], paymentMode: "PREPAID" });
    expect(JSON.stringify(quote)).toContain("own-thumb.webp");
    expect(JSON.stringify(quote)).not.toContain("unlaunched");
  });
});

describe("a public product page", () => {
  it("shows the active variants and their photos, and nothing else", async () => {
    const made = await product("Banarasi", { sellingPrice: 300_000, mrp: 400_000, stock: 0 });
    await db.product.update({
      where: { id: made.product.id },
      data: { fabric: "Silk", additionalSpecs: [{ label: "Zari", value: "Silver" }] },
    });
    const gold = await makeVariant(made.product.id, { name: "Gold", stock: 4 });
    const old = await makeVariant(made.product.id, { name: "Old", stock: 9 });
    await db.productVariant.update({ where: { id: old.id }, data: { status: "INACTIVE" } });
    await image(made.product.id, "general", 0);
    await image(made.product.id, "gold", 1, gold.id);
    await image(made.product.id, "old", 2, old.id);

    const page = await getPublicProduct(made.slug);
    expect(page.variants.map((variant) => [variant.name, variant.stockStatus])).toEqual([
      [null, "SOLD_OUT"],
      ["Gold", "IN_STOCK"],
    ]);
    expect(page.images.map((photo) => photo.altText)).toEqual(["Photo general", "Photo gold"]);
    expect(page).toMatchObject({ attributes: { fabric: "Silk" }, specs: [{ label: "Zari", value: "Silver" }] });
    expect(JSON.stringify(page)).not.toMatch(/costPrice|"sku"|productCode|physical|reserved|damaged/);

    await expect(getPublicProduct("no-such-saree")).rejects.toBeInstanceOf(NotFoundError);
    await db.product.update({ where: { id: made.product.id }, data: { status: "INACTIVE" } });
    await expect(getPublicProduct(made.slug)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("categories, filters and the shop's details", () => {
  it("lists active categories in order, counting the products shown", async () => {
    const second = await makeCategory({ name: "Cotton Sarees" });
    const first = await makeCategory({ name: "Silk Sarees" });
    await db.category.update({ where: { id: first.id }, data: { displayOrder: 1 } });
    await db.category.update({ where: { id: second.id }, data: { displayOrder: 2 } });
    await makeCategory({ name: "Off", status: "INACTIVE" });
    await product("One", { categoryId: first.id });
    await product("Two", { categoryId: first.id, status: "INACTIVE" });

    expect((await listPublicCategories()).map((category) => [category.slug, category.productCount])).toEqual([
      ["silk-sarees", 1],
      ["cotton-sarees", 0],
    ]);
  });

  it("offers each filter value once, whatever its case, with counts and the price range", async () => {
    await product("A", { sellingPrice: 100_000, attributes: { fabric: "Silk", color: "Red", occasions: ["Wedding"] } });
    await product("B", {
      sellingPrice: 200_000,
      attributes: { fabric: "silk ", color: "red", occasions: ["wedding", "Party"] },
    });
    const c = await product("C", { sellingPrice: 150_000, attributes: { fabric: "Cotton" } });
    await makeVariant(c.product.id, { name: "Maroon" });
    await db.productVariant.updateMany({
      where: { productId: c.product.id, name: "Maroon" },
      data: { color: "Maroon" },
    });
    await product("Hidden", { status: "INACTIVE", attributes: { fabric: "Linen" } });

    const filters = await getPublicFilters({});
    expect(filters.fabrics).toEqual([
      { value: "Silk", count: 2 },
      { value: "Cotton", count: 1 },
    ]);
    expect(filters.colors).toEqual([
      { value: "Red", count: 2 },
      { value: "Maroon", count: 1 },
    ]);
    expect(filters.occasions).toEqual([
      { value: "Wedding", count: 2 },
      { value: "Party", count: 1 },
    ]);
    expect(filters.price).toEqual({ min: 100_000, max: 200_000 });
    expect(await getPublicFilters({ category: "no-such-category" })).toEqual({
      fabrics: [],
      colors: [],
      sareeTypes: [],
      occasions: [],
      price: null,
    });
  });

  it("gives the shop's details and rules, and answers PIN codes from them", async () => {
    expect(await getPublicShop()).toMatchObject({
      name: "Silk Corner",
      gstin: null,
      delivery: { charge: 9_900, freeFrom: 300_000 },
      cod: { enabled: true, fee: 3_900 },
      returns: { windowDays: 3 },
    });
    expect(await checkDelivery("560001")).toEqual({
      pincode: "560001",
      deliverable: true,
      deliveryCharge: 9_900,
      freeDeliveryFrom: 300_000,
      cod: { available: true, fee: 3_900, maxOrderTotal: 1_000_000 },
    });
  });
});

describe("the cart quote", () => {
  it("prices the cart with the shop rules, and says what cannot be bought without saying how many are left", async () => {
    const silk = await product("Silk", { sellingPrice: 150_000, mrp: 200_000, stock: 5 });
    const few = await product("Few", { sellingPrice: 100_000, mrp: 100_000, stock: 1 });
    const gone = await product("Gone", { stock: 0 });
    const paused = await product("Paused", { status: "INACTIVE" });

    const quote = await quoteCart({
      items: [
        { variantId: silk.variant.id, quantity: 1 },
        { variantId: few.variant.id, quantity: 2 },
        { variantId: gone.variant.id, quantity: 1 },
        { variantId: paused.variant.id, quantity: 1 },
        { variantId: "01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6a7b", quantity: 1 },
      ],
      paymentMode: "COD",
    });
    expect(quote.lines.map((line) => [line.problem, line.lineTotal])).toEqual([
      [null, 150_000],
      ["NOT_ENOUGH_STOCK", 0],
      ["SOLD_OUT", 0],
      ["UNAVAILABLE", 0],
      ["UNAVAILABLE", 0],
    ]);
    expect(quote.lines[3]).toMatchObject({ productName: null, slug: null, unitPrice: null });
    expect(quote.lines[1]?.message).not.toMatch(/[0-9]/);
    expect(quote.totals).toEqual({ items: 150_000, savings: 50_000, delivery: 9_900, codFee: 3_900, total: 163_800 });
    expect(quote).toMatchObject({ cod: { available: true, reason: null }, canCheckout: false });
    // No cost, no SKU, and no stock count anywhere ("available" appears only as COD's yes/no).
    expect(JSON.stringify(quote)).not.toMatch(/costPrice|unitCost|"sku"|availableStock|"available":[0-9]/);
  });

  it("delivers free from the shop rule's amount and holds back COD above its limit", async () => {
    const big = await product("Big", { sellingPrice: 350_000, mrp: 400_000, stock: 5 });
    const prepaid = await quoteCart({ items: [{ variantId: big.variant.id, quantity: 1 }], paymentMode: "PREPAID" });
    expect(prepaid.totals).toEqual({ items: 350_000, savings: 50_000, delivery: 0, codFee: 0, total: 350_000 });
    expect(prepaid.canCheckout).toBe(true);

    await db.businessSettings.update({ where: { id: 1 }, data: { codMaxOrderTotal: 300_000 } });
    const cod = await quoteCart({ items: [{ variantId: big.variant.id, quantity: 1 }], paymentMode: "COD" });
    expect(cod.cod).toEqual({ available: false, reason: "Cash on delivery is possible for orders up to ₹3,000.00." });
    expect(cod.canCheckout).toBe(false);
  });
});

describe("freshness", () => {
  it("shows an edit from the admin with the next request, though answers are cached", async () => {
    const made = await product("Seasonal");
    expect(await slugs()).toEqual([made.slug]);
    const before = await catalogVersion();

    // What the admin's services do, seen from the database: the trigger bumps the version.
    await db.product.update({ where: { id: made.product.id }, data: { status: "INACTIVE" } });
    expect(Number(await catalogVersion())).toBeGreaterThan(Number(before));
    expect(await slugs()).toEqual([]);

    await db.businessSettings.update({ where: { id: 1 }, data: { shopName: "Silk Corner Kanchipuram" } });
    expect((await getPublicShop()).name).toBe("Silk Corner Kanchipuram");
  });

  it("keeps stock statuses at most a minute old, while the cart quote reads stock live", async () => {
    const made = await product("Stocked", { stock: 5 });
    expect((await list()).data[0]?.stockStatus).toBe("IN_STOCK");
    // Stock changes with every order, so it does not bump the version.
    await db.inventory.update({
      where: { variantId: made.variant.id },
      data: { physicalQuantity: 0, availableQuantity: 0 },
    });
    expect((await list()).data[0]?.stockStatus).toBe("IN_STOCK");
    const quote = await quoteCart({ items: [{ variantId: made.variant.id, quantity: 1 }], paymentMode: "PREPAID" });
    expect(quote.lines[0]?.problem).toBe("SOLD_OUT");
  });
});

describe("the public routes", () => {
  const ORIGIN = "http://localhost:3000";
  function request(method: string, path: string, options: { body?: unknown; origin?: string } = {}): NextRequest {
    const url = new URL(path, ORIGIN);
    const init: RequestInit = {
      method,
      headers: { origin: options.origin ?? ORIGIN, "content-type": "application/json" },
    };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    return Object.assign(new Request(url, init), { nextUrl: url }) as unknown as NextRequest;
  }
  const noParams = { params: Promise.resolve({}) };

  afterEach(() => {
    process.env.APP_SURFACE = "all";
    resetEnvCache();
  });

  it("answer without a sign-in, check their input, and stay off the admin app", async () => {
    const made = await product("Route saree", { stock: 3 });

    const listed = await productsRoute(request("GET", "/api/public/products?sort=price_asc"), noParams);
    expect(listed.status).toBe(200);
    expect((await listed.json()) as { meta: { total: number } }).toMatchObject({ meta: { total: 1 } });
    expect((await productsRoute(request("GET", "/api/public/products?page=0"), noParams)).status).toBe(400);
    expect(
      (
        await productRoute(request("GET", `/api/public/products/${made.slug}`), {
          params: Promise.resolve({ slug: made.slug }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await productRoute(request("GET", "/api/public/products/nope"), { params: Promise.resolve({ slug: "nope" }) }))
        .status,
    ).toBe(404);
    expect((await deliveryRoute(request("GET", "/api/public/delivery?pincode=12345"), noParams)).status).toBe(400);

    const body = { items: [{ variantId: made.variant.id, quantity: 1 }] };
    expect((await cartQuoteRoute(request("POST", "/api/public/cart/quote", { body }), noParams)).status).toBe(200);
    expect(
      (
        await cartQuoteRoute(
          request("POST", "/api/public/cart/quote", { body, origin: "https://evil.example" }),
          noParams,
        )
      ).status,
    ).toBe(403);

    process.env.APP_SURFACE = "admin";
    resetEnvCache();
    expect((await productsRoute(request("GET", "/api/public/products"), noParams)).status).toBe(404);
  });
});
