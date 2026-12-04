import { describe, expect, it } from "vitest";

import {
  type PublicImageRow,
  type PublicProductDetailRow,
  type PublicShopRow,
  cardColors,
  type PublicVariantRow,
  publicSpecs,
  toPublicCard,
  toPublicCategory,
  toPublicHomeBanner,
  toPublicProduct,
  toPublicShop,
} from "@/modules/catalog/catalog.mappers";
import {
  discountPercent,
  isChargeable,
  isNewProduct,
  isValidPincode,
  productStockStatus,
  publicVariantPrice,
  stockStatus,
} from "@/modules/catalog/catalog.rules";
import {
  cartQuoteSchema,
  deliveryQuerySchema,
  publicProductParamsSchema,
  publicProductsQuerySchema,
} from "@/modules/catalog/catalog.schemas";

const urlFor = (key: string) => `/media/${key}`;

/** Every key anywhere in a value (objects and arrays, recursively). */
function allKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => allKeys(item, keys));
  else if (typeof value === "object" && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      keys.add(key);
      allKeys(inner, keys);
    }
  }
  return keys;
}

const FORBIDDEN = [
  "costPrice",
  "cost_price",
  "unitCost",
  "sku",
  "productCode",
  "product_code",
  "physical",
  "physicalQuantity",
  "reserved",
  "reservedQuantity",
  "damaged",
  "damagedQuantity",
  "available",
  "availableQuantity",
  "lowStockThreshold",
  "taxRateBps",
  "hsnCode",
  "tags",
  "status",
  "archivedAt",
  "businessAddress",
  "pickupAddress",
  "emailNotifications",
  "invoicePrefix",
];

describe("public catalog rules", () => {
  it("show stock as a status, never a number", () => {
    expect(stockStatus(0, 3)).toBe("SOLD_OUT");
    expect(stockStatus(-2, 3)).toBe("SOLD_OUT");
    expect(stockStatus(1, 3)).toBe("FEW_LEFT");
    expect(stockStatus(3, 3)).toBe("FEW_LEFT");
    expect(stockStatus(4, 3)).toBe("IN_STOCK");
    expect(stockStatus(1, 0)).toBe("IN_STOCK");
    // A product: everything still buyable over its active variants.
    expect(productStockStatus([0, 0], 3)).toBe("SOLD_OUT");
    expect(productStockStatus([1, 2], 3)).toBe("FEW_LEFT");
    expect(productStockStatus([2, 2], 3)).toBe("IN_STOCK");
    expect(productStockStatus([], 3)).toBe("SOLD_OUT");
  });

  it("round discounts down and price variants like the admin does", () => {
    expect(discountPercent(200_000, 150_000)).toBe(25);
    expect(discountPercent(299_900, 199_900)).toBe(33);
    expect(discountPercent(100_000, 100_000)).toBe(0);
    expect(discountPercent(0, 100)).toBe(0);
    const product = { mrp: 300_000, sellingPrice: 200_000, discountType: "PERCENTAGE" as const, discountValue: 1_000 };
    expect(publicVariantPrice(product, null)).toBe(180_000);
    expect(publicVariantPrice(product, 250_000)).toBe(225_000);
    expect(publicVariantPrice({ ...product, discountType: "FIXED", discountValue: 5_000 }, null)).toBe(195_000);
    expect(isChargeable({ sellingPrice: 200_000, discountPerUnit: 20_000, mrp: 300_000 })).toBe(true);
    expect(isChargeable({ sellingPrice: 0, discountPerUnit: 0, mrp: 300_000 })).toBe(false);
    expect(isChargeable({ sellingPrice: 400_000, discountPerUnit: 0, mrp: 300_000 })).toBe(false);
    expect(isChargeable({ sellingPrice: 200_000, discountPerUnit: 200_000, mrp: 300_000 })).toBe(false);
  });

  it("accept Indian PIN codes only", () => {
    expect(isValidPincode("560001")).toBe(true);
    expect(isValidPincode("060001")).toBe(false);
    expect(isValidPincode("56001")).toBe(false);
    expect(isValidPincode("5600011")).toBe(false);
    expect(isValidPincode("56o001")).toBe(false);
  });
});

describe("public catalog requests", () => {
  it("read the list's filters with defaults, and ignore unknown parameters", () => {
    expect(publicProductsQuerySchema.parse({})).toEqual({ featured: false, inStock: false, sort: "newest", page: 1 });
    expect(
      publicProductsQuerySchema.parse({
        category: " Silk-Sarees ",
        fabric: "  Silk ",
        color: "",
        minPrice: "100000",
        maxPrice: "500000",
        featured: "true",
        inStock: "1",
        sort: "price_asc",
        page: "3",
        pageSize: "500",
      }),
    ).toEqual({
      category: "silk-sarees",
      fabric: ["Silk"],
      minPrice: 100_000,
      maxPrice: 500_000,
      featured: true,
      inStock: true,
      sort: "price_asc",
      page: 3,
    });
    expect(publicProductsQuerySchema.safeParse({ minPrice: "5", maxPrice: "4" }).success).toBe(false);
    expect(publicProductsQuerySchema.safeParse({ page: "201" }).success).toBe(false);
    expect(publicProductsQuerySchema.safeParse({ sort: "cost" }).success).toBe(false);
    expect(publicProductsQuerySchema.safeParse({ category: "../admin" }).success).toBe(false);
    expect(publicProductParamsSchema.safeParse({ slug: "silk saree" }).success).toBe(false);
  });

  it("read several values of a list filter: joined by | or as a list, each once", () => {
    expect(publicProductsQuerySchema.parse({ fabric: "Organza| Linen |organza||" }).fabric).toEqual([
      "Organza",
      "Linen",
    ]);
    expect(publicProductsQuerySchema.parse({ color: ["Red", " ", "Teal"], occasion: [] })).toMatchObject({
      color: ["Red", "Teal"],
      occasion: undefined,
    });
    expect(publicProductsQuerySchema.parse({ sareeType: "Ikat" }).sareeType).toEqual(["Ikat"]);
    const eleven = Array.from({ length: 11 }, (_, index) => `Fabric ${index}`);
    expect(publicProductsQuerySchema.safeParse({ fabric: eleven }).success).toBe(false);
    expect(publicProductsQuerySchema.safeParse({ fabric: eleven.join("|") }).success).toBe(false);
    expect(publicProductsQuerySchema.safeParse({ fabric: ["x".repeat(81)] }).success).toBe(false);
  });

  it("check carts and PIN codes", () => {
    const id = "01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6a7b";
    expect(cartQuoteSchema.parse({ items: [{ variantId: id, quantity: 2 }] })).toEqual({
      items: [{ variantId: id, quantity: 2 }],
      paymentMode: "PREPAID",
    });
    expect(cartQuoteSchema.safeParse({ items: [] }).success).toBe(false);
    expect(cartQuoteSchema.safeParse({ items: [{ variantId: id, quantity: 11 }] }).success).toBe(false);
    expect(
      cartQuoteSchema.safeParse({
        items: [
          { variantId: id, quantity: 1 },
          { variantId: id, quantity: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(cartQuoteSchema.safeParse({ items: [{ variantId: "nope", quantity: 1 }] }).success).toBe(false);
    expect(deliveryQuerySchema.parse({ pincode: " 560001 " })).toEqual({ pincode: "560001" });
    expect(deliveryQuerySchema.safeParse({ pincode: "000000" }).success).toBe(false);
  });
});

describe("public catalog mappers", () => {
  // Rows carrying everything the database has, as if a query had selected too much: the mappers must
  // still let only the allowed fields through.
  const leaky = {
    costPrice: 80_000,
    sku: "SAR-001",
    productCode: "PRD-00001",
    tags: ["internal"],
    status: "ACTIVE",
    archivedAt: null,
    taxRateBps: 500,
    hsnCode: "5007",
  };
  const variants: PublicVariantRow[] = [
    {
      ...leaky,
      id: "v1",
      name: "Default",
      isDefault: true,
      color: null,
      pattern: null,
      design: null,
      sellingPrice: null,
      available: 2,
      ...{ physicalQuantity: 9, reservedQuantity: 7, damagedQuantity: 1 },
    } as PublicVariantRow,
  ];
  const image = {
    ...leaky,
    variantId: null,
    storageKey: "products/2026/11/a.webp",
    thumbnailKey: "products/2026/11/a-thumb.webp",
    altText: "Red silk saree",
    width: 1200,
    height: 1600,
  } as PublicImageRow;
  const product = {
    ...leaky,
    name: "Kanjivaram silk",
    slug: "kanjivaram-silk",
    isFeatured: true,
    createdAt: new Date("2026-11-20T10:00:00Z"),
    category: { name: "Silk Sarees", slug: "silk-sarees", status: "ACTIVE" } as { name: string; slug: string },
    mrp: 300_000,
    sellingPrice: 250_000,
    discountType: "NONE",
    discountValue: 0,
    shortDescription: "Pure silk",
    description: null,
    fabric: "Silk",
    sareeType: "Kanjivaram",
    color: "Red",
    pattern: null,
    design: null,
    weavingType: null,
    borderType: null,
    palluDesign: null,
    workType: null,
    occasions: ["Wedding"],
    sareeLengthCm: 550,
    sareeWidthCm: 110,
    hasBlousePiece: true,
    blousePieceDetails: "Unstitched",
    washCare: "Dry clean",
    countryOfOrigin: "India",
    additionalSpecs: [{ label: "Zari", value: "Gold" }, { label: "", value: "x" }, "junk", { label: "Weight" }],
  } as PublicProductDetailRow;

  it("let no internal field through, and show the default variant without a name", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const card = toPublicCard(product, variants, [image], 3, urlFor, now);
    const detail = toPublicProduct(product, variants, [image], 3, urlFor, now);
    for (const dto of [card, detail]) {
      const keys = allKeys(dto);
      for (const key of FORBIDDEN) expect(keys.has(key), key).toBe(false);
    }
    expect(card).toEqual({
      name: "Kanjivaram silk",
      slug: "kanjivaram-silk",
      category: { name: "Silk Sarees", slug: "silk-sarees" },
      price: 250_000,
      priceMax: null,
      discountPercent: 16,
      mrp: 300_000,
      image: {
        url: "/media/products/2026/11/a.webp",
        thumbnailUrl: "/media/products/2026/11/a-thumb.webp",
        altText: "Red silk saree",
        width: 1200,
        height: 1600,
        variantId: null,
      },
      hoverImage: null,
      stockStatus: "FEW_LEFT",
      isFeatured: true,
      isNew: true,
      colors: [],
    });
    expect(detail.variants).toEqual([
      {
        id: "v1",
        name: null,
        color: null,
        pattern: null,
        design: null,
        price: 250_000,
        mrp: 300_000,
        discountPercent: 16,
        stockStatus: "FEW_LEFT",
      },
    ]);
    expect(detail.specs).toEqual([{ label: "Zari", value: "Gold" }]);
    expect(publicSpecs("not a list")).toEqual([]);
  });

  it("show a price range when the variants cost differently", () => {
    const two: PublicVariantRow[] = [
      {
        id: "a",
        name: "Red",
        isDefault: false,
        color: "Red",
        pattern: null,
        design: null,
        sellingPrice: 240_000,
        available: 0,
      },
      {
        id: "b",
        name: "Blue",
        isDefault: false,
        color: "Blue",
        pattern: null,
        design: null,
        sellingPrice: 280_000,
        available: 5,
      },
    ];
    const card = toPublicCard(product, two, [], 3, urlFor, new Date("2027-01-30T10:00:00Z"));
    expect(card).toMatchObject({
      price: 240_000,
      priceMax: 280_000,
      discountPercent: 20,
      stockStatus: "IN_STOCK",
      image: null,
      hoverImage: null,
      isNew: false,
      colors: ["Red", "Blue"],
    });
  });

  it("show the next photo of the whole saree on hover, and its colours as dots", () => {
    const photo = (name: string, variantId: string | null = null) => ({
      ...image,
      storageKey: `products/2026/11/${name}.webp`,
      thumbnailKey: null,
      variantId,
    });
    const card = toPublicCard(product, variants, [photo("main"), photo("red-only", "a"), photo("close-up")], 3, urlFor);
    expect(card.image?.url).toBe("/media/products/2026/11/main.webp");
    expect(card.hoverImage?.url).toBe("/media/products/2026/11/close-up.webp");
    expect(toPublicCard(product, variants, [photo("main"), photo("red-only", "a")], 3, urlFor).hoverImage).toBeNull();
    const named = (color: string | null, isDefault = false) => ({ ...variants[0]!, isDefault, color });
    expect(cardColors([named("Red"), named(" red "), named(null), named("Teal")])).toEqual(["Red", "Teal"]);
    expect(cardColors([named("Red", true)])).toEqual([]);
    expect(cardColors([named("Red"), named("Red")])).toEqual([]);
    expect(cardColors("abcdefgh".split("").map((letter) => named(letter)))).toHaveLength(6);
    expect(isNewProduct(new Date("2026-11-20T10:00:00Z"), new Date("2026-12-03T09:00:00Z"))).toBe(true);
    expect(isNewProduct(new Date("2026-11-20T10:00:00Z"), new Date("2026-12-04T10:00:00Z"))).toBe(false);
    expect(
      toPublicHomeBanner(
        {
          ...leaky,
          title: "Wedding edit",
          subtitle: null,
          imageKey: "banners/2026/12/b.webp",
          linkUrl: "/sarees",
          buttonLabel: "Shop now",
          sortOrder: 10,
        } as never,
        urlFor,
      ),
    ).toEqual({
      title: "Wedding edit",
      subtitle: null,
      imageUrl: "/media/banners/2026/12/b.webp",
      linkUrl: "/sarees",
      buttonLabel: "Shop now",
    });
  });

  it("show categories, and the shop's GSTIN only when it is registered", () => {
    expect(
      toPublicCategory(
        { ...leaky, name: "Silk", slug: "silk", description: null, imageKey: "categories/2026/11/c.webp" } as never,
        4,
        urlFor,
        (key) => key.replace(".webp", "-thumb.webp"),
      ),
    ).toEqual({
      name: "Silk",
      slug: "silk",
      description: null,
      imageUrl: "/media/categories/2026/11/c.webp",
      thumbnailUrl: "/media/categories/2026/11/c-thumb.webp",
      productCount: 4,
    });
    const shop = {
      shopName: "Silk Corner",
      logoKey: null,
      businessEmail: "shop@example.test",
      businessPhone: "+919876543210",
      whatsappNumber: null,
      gstRegistered: false,
      gstin: "29ABCDE1234F1Z5",
      defaultShippingCharge: 9_900,
      codEnabled: true,
      codFee: 3_900,
      freeShippingFrom: 300_000,
      codMaxOrderTotal: 1_000_000,
      returnWindowDays: 3,
      ...{ businessAddress: { line1: "Home" }, emailNotifications: {}, invoicePrefix: "INV" },
    } as PublicShopRow;
    const dto = toPublicShop(shop, urlFor);
    expect(dto.gstin).toBeNull();
    expect(toPublicShop({ ...shop, gstRegistered: true }, urlFor).gstin).toBe("29ABCDE1234F1Z5");
    for (const key of FORBIDDEN) expect(allKeys(dto).has(key), key).toBe(false);
    expect(dto).toEqual({
      name: "Silk Corner",
      logoUrl: null,
      phone: "+919876543210",
      whatsapp: null,
      email: "shop@example.test",
      gstin: null,
      delivery: { charge: 9_900, freeFrom: 300_000 },
      cod: { enabled: true, fee: 3_900, maxOrderTotal: 1_000_000 },
      returns: { windowDays: 3 },
    });
    // Delivery free for every order: no "free from" amount (the shop would say "over ₹3,000, ₹0 below that").
    expect(toPublicShop({ ...shop, defaultShippingCharge: 0 }, urlFor).delivery).toEqual({ charge: 0, freeFrom: null });
  });
});
