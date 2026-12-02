import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { createProductSchema, updateProductSchema } from "@/modules/products/products.schemas";
import { archiveProduct, createProduct, getProduct } from "@/modules/products/products.service";

import { adminContext } from "../helpers/context";
import { makeCategory, makeProduct, makeVariant } from "../helpers/factories";
import { auditEntries, productCommands, productInput, settle, sleep } from "../helpers/products-fixtures";

let ctx: ServiceContext;
let categoryId: string;
const { create, update, createVariant, updateVariant, list } = productCommands(() => ctx);

beforeEach(async () => {
  ctx = await adminContext();
  categoryId = (await makeCategory({ name: "Silk Sarees" })).id;
});

async function archiveCategoryDirectly(id: string) {
  await db.category.update({ where: { id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
}

function issuesOf(error: unknown) {
  return ((error as ValidationError).details as { issues: { path: string; message: string }[] }).issues;
}

describe("createProduct", () => {
  it("creates the product, its internal default variant and inventory with an OPENING_STOCK movement", async () => {
    const product = await create(
      productInput(categoryId, {
        name: "  Kanjivaram Silk Saree – Temple Border ",
        sku: " kjv-001 ",
        shortDescription: "Pure zari, handwoven",
        tags: [" Silk ", "silk", "Wedding", ""],
        occasions: ["Wedding", " wedding ", "Festive"],
        fabric: "Silk",
        sareeType: "Kanjivaram",
        color: "Maroon",
        borderType: "Temple",
        sareeLengthCm: 550,
        sareeWidthCm: 115,
        hasBlousePiece: true,
        blousePieceDetails: "0.8 m running blouse",
        washCare: "Dry clean only",
        weightGrams: 750,
        packageLengthCm: 35,
        packageWidthCm: 25,
        packageHeightCm: 5,
        additionalSpecs: [{ label: "Zari", value: "Pure gold" }],
        pricing: {
          costPrice: 900_000,
          mrp: 1_800_000,
          sellingPrice: 1_500_000,
          discountType: "PERCENTAGE",
          discountValue: 1000,
          taxRateBps: 500,
          hsnCode: "5007",
        },
        status: "ACTIVE",
        isFeatured: true,
        openingStock: 12,
        lowStockThreshold: 3,
      }),
    );

    expect(product).toMatchObject({
      productCode: "PRD-00001",
      name: "Kanjivaram Silk Saree – Temple Border",
      slug: "kanjivaram-silk-saree-temple-border",
      sku: "KJV-001",
      categoryId,
      category: { id: categoryId, name: "Silk Sarees", status: "ACTIVE" },
      shortDescription: "Pure zari, handwoven",
      description: null,
      tags: ["silk", "wedding"],
      occasions: ["Wedding", "Festive"],
      status: "ACTIVE",
      isFeatured: true,
      fabric: "Silk",
      sareeType: "Kanjivaram",
      color: "Maroon",
      pattern: null,
      borderType: "Temple",
      sareeLengthCm: 550,
      sareeWidthCm: 115,
      hasBlousePiece: true,
      blousePieceDetails: "0.8 m running blouse",
      washCare: "Dry clean only",
      weightGrams: 750,
      packageLengthCm: 35,
      packageWidthCm: 25,
      packageHeightCm: 5,
      countryOfOrigin: "India",
      additionalSpecs: [{ label: "Zari", value: "Pure gold" }],
      pricing: {
        costPrice: 900_000,
        mrp: 1_800_000,
        sellingPrice: 1_500_000,
        discountType: "PERCENTAGE",
        discountValue: 1000,
        discountAmount: 150_000,
        finalPrice: 1_350_000,
        taxRateBps: 500,
        hsnCode: "5007",
      },
      hasVariants: false,
      images: [],
      stock: { physical: 12, available: 12, reserved: 0, damaged: 0 },
      archivedAt: null,
    });
    expect(product.variants).toHaveLength(1);
    const variant = product.variants[0]!;
    expect(variant).toMatchObject({
      productId: product.id,
      sku: "KJV-001",
      name: "Default",
      isDefault: true,
      costPrice: null,
      sellingPrice: null,
      status: "ACTIVE",
      pricing: {
        costPrice: 900_000,
        mrp: 1_800_000,
        sellingPrice: 1_500_000,
        discountPerUnit: 150_000,
        finalPrice: 1_350_000,
        taxRateBps: 500,
      },
      inventory: {
        physical: 12,
        reserved: 0,
        available: 12,
        damaged: 0,
        lowStockThreshold: 3,
        effectiveLowStockThreshold: 3,
        stockLevel: "in_stock",
      },
    });

    const storedVariant = await db.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    expect(storedVariant).toMatchObject({ isDefault: true, defaultForProductId: product.id });
    const inventory = await db.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    expect(inventory).toMatchObject({
      productId: product.id,
      physicalQuantity: 12,
      reservedQuantity: 0,
      availableQuantity: 12,
      damagedQuantity: 0,
      lowStockThreshold: 3,
    });
    const movements = await db.inventoryMovement.findMany({ where: { variantId: variant.id } });
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      inventoryId: inventory.id,
      productId: product.id,
      type: "OPENING_STOCK",
      quantity: 12,
      stockDelta: 12,
      stockBefore: 0,
      stockAfter: 12,
      reservedDelta: 0,
      damagedDelta: 0,
      reason: "Opening stock",
      adminId: ctx.adminId,
    });

    const audit = await auditEntries(product.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "product.created",
      entityType: "product",
      adminId: ctx.adminId,
      summary: 'Created product PRD-00001 "Kanjivaram Silk Saree – Temple Border" (SKU KJV-001)',
      changes: { status: "ACTIVE", finalPrice: 1_350_000, openingStock: 12 },
    });
  });

  it("numbers products PRD-00001, PRD-00002… and records no movement without opening stock", async () => {
    const first = await create(productInput(categoryId));
    const second = await create(productInput(categoryId));
    expect([first.productCode, second.productCode]).toEqual(["PRD-00001", "PRD-00002"]);
    expect(second).toMatchObject({ status: "DRAFT", isFeatured: false, tags: [], countryOfOrigin: "India" });
    expect(second.variants[0]!.inventory).toMatchObject({ physical: 0, available: 0, lowStockThreshold: null });
    expect(await db.inventoryMovement.count({ where: { productId: second.id } })).toBe(0);
  });

  it("does not consume a product code when creation fails", async () => {
    const archived = await makeCategory({ name: "Old Collection" });
    await archiveCategoryDirectly(archived.id);

    const archivedCategory = await settle(create(productInput(archived.id)));
    expect(archivedCategory).toBeInstanceOf(BusinessRuleError);
    expect((archivedCategory as BusinessRuleError).message).toBe(
      'The category "Old Collection" is archived. Choose another category or restore it first.',
    );
    const missingCategory = await settle(create(productInput("0190f2a5-7f3c-7d4e-8a1b-2c3d4e5f6a7b")));
    expect(missingCategory).toBeInstanceOf(ValidationError);
    expect(issuesOf(missingCategory)).toEqual([
      { path: "categoryId", message: "The selected category does not exist." },
    ]);

    const product = await create(productInput(categoryId));
    expect(product.productCode).toBe("PRD-00001");
    expect(await db.product.count()).toBe(1);
  });
});

describe("pricing", () => {
  it.each([
    // [selling price, discount bps, discount per unit, final price] — half-up rounding in integer paise
    [149_950, 1250, 18_744, 131_206], // 18,743.75 → 18,744
    [99_999, 3333, 33_330, 66_669], // 33,329.6667 → 33,330
    [100_001, 5000, 50_001, 50_000], // 50,000.5 → 50,001 (exact half rounds up)
    [125, 40, 1, 124], // 0.5 → 1
    [150, 3333, 50, 100], // 49.995 → 50
    [1_005, 50, 5, 1_000], // 5.025 → 5
    [5_000, 1, 1, 4_999], // 0.5 → 1: the smallest percentage that still lowers the price
  ])(
    "percentage discount on %i paise at %i bps = %i off → %i (accepted by the DB check)",
    async (selling, bps, off, final) => {
      const product = await create(
        productInput(categoryId, {
          pricing: {
            costPrice: 0,
            mrp: selling,
            sellingPrice: selling,
            discountType: "PERCENTAGE",
            discountValue: bps,
          },
        }),
      );
      expect(product.pricing).toMatchObject({ discountAmount: off, finalPrice: final });
      expect(product.variants[0]!.pricing).toMatchObject({ discountPerUnit: off, finalPrice: final });
      // PostgreSQL computes the same value as the products_discount_chk CHECK constraint.
      const [row] = await db.$queryRaw<{ expected: number }[]>`
      SELECT (selling_price - round(selling_price::numeric * discount_value / 10000))::int AS expected
        FROM products WHERE id = ${product.id}::uuid`;
      expect(row!.expected).toBe(final);
    },
  );

  it("applies fixed discounts in paise", async () => {
    const product = await create(
      productInput(categoryId, {
        pricing: {
          costPrice: 60_000,
          mrp: 200_000,
          sellingPrice: 150_000,
          discountType: "FIXED",
          discountValue: 25_050,
        },
      }),
    );
    expect(product.pricing).toMatchObject({ discountType: "FIXED", discountValue: 25_050, discountAmount: 25_050 });
    expect(product.pricing.finalPrice).toBe(124_950);
  });

  const invalidPricing: [string, Record<string, unknown>, string, string][] = [
    ["selling above MRP", { sellingPrice: 250_000 }, "sellingPrice", "Selling price cannot exceed the MRP."],
    ["zero selling price", { sellingPrice: 0 }, "sellingPrice", "Selling price must be greater than zero."],
    ["zero MRP", { mrp: 0, sellingPrice: 0 }, "mrp", "MRP must be greater than zero."],
    ["MRP above the limit", { mrp: 100_000_001, sellingPrice: 100 }, "mrp", "MRP is too large."],
    ["negative cost", { costPrice: -1 }, "costPrice", "Cost price cannot be negative."],
    [
      "fixed discount equal to the selling price",
      { discountType: "FIXED", discountValue: 150_000 },
      "discountValue",
      "Fixed discount must be less than the selling price.",
    ],
    [
      "zero fixed discount",
      { discountType: "FIXED", discountValue: 0 },
      "discountValue",
      "Fixed discount must be greater than zero.",
    ],
    [
      "negative discount",
      { discountType: "FIXED", discountValue: -5 },
      "discountValue",
      "Discount cannot be negative.",
    ],
    [
      "100% discount",
      { discountType: "PERCENTAGE", discountValue: 10_000 },
      "discountValue",
      "Percentage discount must be greater than 0% and less than 100%.",
    ],
    [
      "0% discount",
      { discountType: "PERCENTAGE", discountValue: 0 },
      "discountValue",
      "Percentage discount must be greater than 0% and less than 100%.",
    ],
    [
      "a value without a discount type",
      { discountType: "NONE", discountValue: 500 },
      "discountValue",
      "Discount value must be 0 when there is no discount.",
    ],
    [
      "a percentage that rounds to 0 paise",
      { mrp: 4_000, sellingPrice: 4_000, discountType: "PERCENTAGE", discountValue: 1 },
      "discountValue",
      "The discount is too small to lower the price by at least ₹0.01. Increase it or remove the discount.",
    ],
    [
      "a final price of zero",
      { mrp: 1, sellingPrice: 1, discountType: "PERCENTAGE", discountValue: 9_999 },
      "discountValue",
      "The final price must be greater than zero.",
    ],
  ];

  it.each(invalidPricing)("rejects %s in the schema and in the service", async (_label, patch, field, message) => {
    const input = productInput(categoryId, {
      pricing: { costPrice: 80_000, mrp: 200_000, sellingPrice: 150_000, ...patch } as never,
    });
    const parsed = createProductSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues).toContainEqual(expect.objectContaining({ path: ["pricing", field], message }));

    // The service validates again (it never trusts its caller).
    const valid = createProductSchema.parse(productInput(categoryId));
    const error = await settle(createProduct({ ...valid, pricing: { ...valid.pricing, ...patch } } as never, ctx));
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toBe(message);
    expect(issuesOf(error)).toContainEqual({ path: `pricing.${field}`, message });
    expect(await db.product.count()).toBe(0);
  });

  it("validates GST rates and HSN codes", () => {
    const badRate = createProductSchema.safeParse(
      productInput(categoryId, { pricing: { costPrice: 1, mrp: 100, sellingPrice: 100, taxRateBps: 300 } }),
    );
    expect(badRate.error!.issues[0]).toMatchObject({ path: ["pricing", "taxRateBps"] });
    const badHsn = createProductSchema.safeParse(
      productInput(categoryId, { pricing: { costPrice: 1, mrp: 100, sellingPrice: 100, hsnCode: "12a" } }),
    );
    expect(badHsn.error!.issues[0]).toMatchObject({
      path: ["pricing", "hsnCode"],
      message: "HSN code must be 4 to 8 digits.",
    });
    const blankHsn = createProductSchema.parse(
      productInput(categoryId, { pricing: { costPrice: 1, mrp: 100, sellingPrice: 100, hsnCode: " " } }),
    );
    expect(blankHsn.pricing.hsnCode).toBeNull();
    expect(updateProductSchema.parse({ pricing: { mrp: 100 } }).pricing).toEqual({ mrp: 100 });
  });
});

describe("SKU uniqueness", () => {
  it("is enforced across product SKUs and variant SKUs, in both directions", async () => {
    const first = await create(productInput(categoryId, { sku: "SILK-001" }));
    await createVariant(first.id, { name: "Red", sku: "SILK-001-RED", defaultVariantName: "Maroon" });
    const second = await create(productInput(categoryId, { sku: "SILK-002" }));

    const expectSkuConflict = async (promise: Promise<unknown>, sku: string, owner: string) => {
      const error = await settle(promise);
      expect(error).toBeInstanceOf(ConflictError);
      const message = `The SKU "${sku}" is already used by product ${owner}. Choose a different SKU.`;
      expect((error as ConflictError).message).toBe(message);
      expect((error as ConflictError).details).toEqual({ issues: [{ path: "sku", message }] });
    };

    // Product SKU vs another product's SKU (case-insensitive input) and another product's variant SKU.
    await expectSkuConflict(create(productInput(categoryId, { sku: "silk-001" })), "SILK-001", "PRD-00001");
    await expectSkuConflict(create(productInput(categoryId, { sku: "SILK-001-RED" })), "SILK-001-RED", "PRD-00001");
    await expectSkuConflict(update(second.id, { sku: "SILK-001-RED" }), "SILK-001-RED", "PRD-00001");
    // Variant SKU vs another product's SKU and another product's variant SKU.
    const defaultName = { defaultVariantName: "Green" };
    await expectSkuConflict(
      createVariant(second.id, { name: "Blue", sku: "SILK-001", ...defaultName }),
      "SILK-001",
      "PRD-00001",
    );
    await expectSkuConflict(
      createVariant(second.id, { name: "Blue", sku: "SILK-001-RED", ...defaultName }),
      "SILK-001-RED",
      "PRD-00001",
    );
    // A variant cannot take its own product's SKU either.
    await expectSkuConflict(
      createVariant(second.id, { name: "Blue", sku: "SILK-002", ...defaultName }),
      "SILK-002",
      "PRD-00002",
    );

    const blue = await createVariant(second.id, { name: "Blue", sku: "SILK-002-BLU", ...defaultName });
    await expectSkuConflict(updateVariant(second.id, blue.id, { sku: "SILK-001" }), "SILK-001", "PRD-00001");
    expect(await db.product.count()).toBe(2);
    expect(await db.productVariant.count()).toBe(4);
  });

  it("lets only one of two concurrent writers take the same SKU", async () => {
    const red = await create(productInput(categoryId));
    const blue = await create(productInput(categoryId));
    const results = await Promise.all([
      settle(createVariant(red.id, { name: "Pink", sku: "SHARED-01", defaultVariantName: "Red" })),
      settle(createVariant(blue.id, { name: "Teal", sku: "SHARED-01", defaultVariantName: "Blue" })),
    ]);
    const conflicts = results.filter((result) => result instanceof ConflictError);
    expect(conflicts).toHaveLength(1);
    expect((conflicts[0] as ConflictError).message).toMatch(
      /^The SKU "SHARED-01" is already used by product PRD-0000[12]\./,
    );
    expect(await db.productVariant.count({ where: { sku: "SHARED-01" } })).toBe(1);
  });

  /**
   * Holds an uncommitted product (inserted without the service's checks or locks) so a concurrent
   * request passes its pre-checks, blocks on the unique index and fails once this commits.
   */
  async function raceAgainstUncommittedProduct<T>(values: { sku: string; slug: string }, contender: () => Promise<T>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let signalInserted!: () => void;
    const inserted = new Promise<void>((resolve) => (signalInserted = resolve));
    const holder = withTransaction(async (tx) => {
      await tx.product.create({
        data: {
          productCode: "PRD-HOLD1",
          name: "Concurrent Saree",
          categoryId,
          costPrice: 50_000,
          mrp: 100_000,
          sellingPrice: 100_000,
          finalPrice: 100_000,
          ...values,
        },
      });
      signalInserted();
      await gate;
    });
    await inserted;
    const outcome = settle(contender());
    await sleep(400); // the contender is now waiting on the unique index
    release();
    await holder;
    return outcome;
  }

  it("turns a unique violation from a writer that bypassed the checks into the friendly SKU conflict", async () => {
    const outcome = await raceAgainstUncommittedProduct({ sku: "RACE-01", slug: "race-holder" }, () =>
      create(productInput(categoryId, { sku: "RACE-01" })),
    );
    expect(outcome).toBeInstanceOf(ConflictError);
    expect((outcome as ConflictError).message).toBe(
      'The SKU "RACE-01" is already used by product PRD-HOLD1. Choose a different SKU.',
    );
    expect(await db.product.count()).toBe(1);
  });
});

describe("slugs", () => {
  it("generates unique slugs from the name and checks requested slugs", async () => {
    const first = await create(productInput(categoryId, { name: "Chanderi Cotton Saree" }));
    const second = await create(productInput(categoryId, { name: "Chanderi cotton saree!" }));
    const third = await create(productInput(categoryId, { name: "साड़ी" }));
    expect([first.slug, second.slug, third.slug]).toEqual(["chanderi-cotton-saree", "chanderi-cotton-saree-2", "item"]);

    const custom = await create(productInput(categoryId, { name: "Any", slug: " My-Custom-Slug " }));
    expect(custom.slug).toBe("my-custom-slug");

    const taken = await settle(create(productInput(categoryId, { slug: "chanderi-cotton-saree" })));
    expect(taken).toBeInstanceOf(ConflictError);
    const message = 'The web address name "chanderi-cotton-saree" is already used by product PRD-00001.';
    expect((taken as ConflictError).message).toBe(message);
    expect((taken as ConflictError).details).toEqual({ issues: [{ path: "slug", message }] });

    const onUpdate = await settle(update(second.id, { slug: "my-custom-slug" }));
    expect(onUpdate).toBeInstanceOf(ConflictError);
    expect((await update(second.id, { slug: "chanderi-classic" })).slug).toBe("chanderi-classic");
    // Renaming keeps the slug (it is part of the product's URL).
    expect((await update(second.id, { name: "Chanderi Classic Saree" })).slug).toBe("chanderi-classic");
  });

  it("retries a generated slug that loses a race, and reports a requested slug that loses one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let signalInserted!: () => void;
    const inserted = new Promise<void>((resolve) => (signalInserted = resolve));
    const holder = withTransaction(async (tx) => {
      const base = { categoryId, costPrice: 1, mrp: 100, sellingPrice: 100, finalPrice: 100 };
      await tx.product.create({
        data: { ...base, productCode: "PRD-HOLD1", name: "A", sku: "HOLD-1", slug: "georgette-saree" },
      });
      await tx.product.create({
        data: { ...base, productCode: "PRD-HOLD2", name: "B", sku: "HOLD-2", slug: "taken-slug" },
      });
      signalInserted();
      await gate;
    });
    await inserted;
    const existing = await create(productInput(categoryId, { name: "Organza Saree" }));
    const generated = settle(create(productInput(categoryId, { name: "Georgette Saree" })));
    const requested = settle(update(existing.id, { slug: "taken-slug" }));
    await sleep(400);
    release();
    await holder;

    const created = (await generated) as Awaited<ReturnType<typeof create>>;
    expect(created.slug).toBe("georgette-saree-2");
    expect(created.productCode).toBe("PRD-00002");
    const conflict = await requested;
    expect(conflict).toBeInstanceOf(ConflictError);
    expect((conflict as ConflictError).message).toBe(
      'The web address name "taken-slug" is already used by product PRD-HOLD2.',
    );
    expect((await getProduct(existing.id)).slug).toBe("organza-saree");
  });
});

describe("updateProduct", () => {
  it("recomputes the final price and audits price changes separately from other fields", async () => {
    const product = await create(productInput(categoryId, { name: "Mysore Silk Saree" }));

    const updated = await update(product.id, {
      name: "Mysore Crepe Silk Saree",
      pricing: { discountType: "PERCENTAGE", discountValue: 1000 },
    });
    expect(updated.name).toBe("Mysore Crepe Silk Saree");
    expect(updated.pricing).toMatchObject({
      sellingPrice: 150_000,
      discountType: "PERCENTAGE",
      discountValue: 1000,
      discountAmount: 15_000,
      finalPrice: 135_000,
    });
    expect(updated.variants[0]!.pricing).toMatchObject({ discountPerUnit: 15_000, finalPrice: 135_000 });

    let audit = await auditEntries(product.id);
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      "product.created",
      "product.price_changed",
      "product.updated",
    ]);
    const priceChange = audit.find((entry) => entry.action === "product.price_changed")!;
    expect(priceChange.summary).toBe(
      "Changed pricing of PRD-00001 (discountType, discountValue, finalPrice): final price ₹1,500.00 → ₹1,350.00",
    );
    expect(priceChange.changes).toEqual({
      discountType: { from: "NONE", to: "PERCENTAGE" },
      discountValue: { from: 0, to: 1000 },
      finalPrice: { from: 150_000, to: 135_000 },
    });
    const otherChange = audit.find((entry) => entry.action === "product.updated")!;
    expect(otherChange.changes).toEqual({ name: { from: "Mysore Silk Saree", to: "Mysore Crepe Silk Saree" } });

    // Only a non-price field → only product.updated; only a price field → only product.price_changed.
    await update(product.id, { isFeatured: true });
    await update(product.id, { pricing: { costPrice: 70_000, taxRateBps: 1200 } });
    // Re-sending current values writes nothing.
    await update(product.id, { name: "Mysore Crepe Silk Saree", pricing: { sellingPrice: 150_000 } });
    audit = await auditEntries(product.id);
    expect(audit).toHaveLength(5);
    expect(audit.filter((entry) => entry.action === "product.updated").map((entry) => entry.changes)).toContainEqual({
      isFeatured: { from: false, to: true },
    });
    expect(
      audit.filter((entry) => entry.action === "product.price_changed").map((entry) => entry.changes),
    ).toContainEqual({ costPrice: { from: 80_000, to: 70_000 }, taxRateBps: { from: 0, to: 1200 } });
    expect(await getProduct(product.id)).toMatchObject({
      isFeatured: true,
      pricing: { costPrice: 70_000, taxRateBps: 1200 },
    });
  });

  it("merges partial pricing and rejects invalid combinations", async () => {
    const product = await create(
      productInput(categoryId, {
        pricing: {
          costPrice: 80_000,
          mrp: 200_000,
          sellingPrice: 150_000,
          discountType: "FIXED",
          discountValue: 20_000,
        },
      }),
    );
    const switchKind = await settle(update(product.id, { pricing: { discountType: "PERCENTAGE" } }));
    expect(switchKind).toBeInstanceOf(ValidationError);
    expect(issuesOf(switchKind)).toEqual([
      { path: "pricing.discountValue", message: "Enter the discount value for the new discount type." },
    ]);
    const aboveMrp = await settle(update(product.id, { pricing: { mrp: 140_000 } }));
    expect(aboveMrp).toBeInstanceOf(ValidationError);
    expect(issuesOf(aboveMrp)).toEqual([
      { path: "pricing.sellingPrice", message: "Selling price cannot exceed the MRP." },
    ]);
    const fixedTooLarge = await settle(update(product.id, { pricing: { sellingPrice: 20_000 } }));
    expect(issuesOf(fixedTooLarge)[0]!.message).toBe("Fixed discount must be less than the selling price.");

    const none = await update(product.id, { pricing: { discountType: "NONE" } });
    expect(none.pricing).toMatchObject({
      discountType: "NONE",
      discountValue: 0,
      discountAmount: 0,
      finalPrice: 150_000,
    });
    const hsn = await update(product.id, { pricing: { hsnCode: "5208" } });
    expect(hsn.pricing.hsnCode).toBe("5208");
    expect((await update(product.id, { pricing: { hsnCode: null } })).pricing.hsnCode).toBeNull();
  });

  it("keeps every variant's price override valid under the new product pricing", async () => {
    const product = await create(productInput(categoryId));
    const gold = await createVariant(product.id, {
      name: "Gold",
      sku: "OVR-GOLD",
      sellingPrice: 180_000,
      defaultVariantName: "Red",
    });
    await createVariant(product.id, { name: "Silver", sku: "OVR-SILV", sellingPrice: 100_000 });

    const lowerMrp = await settle(update(product.id, { pricing: { mrp: 170_000 } }));
    expect(lowerMrp).toBeInstanceOf(BusinessRuleError);
    expect((lowerMrp as BusinessRuleError).message).toBe(
      'The new pricing does not work for variant "Gold" (OVR-GOLD): Variant selling price cannot exceed the product MRP. Update the variant\'s price first.',
    );
    // ₹1,200 off is fine for the product (₹1,500) but not for Silver (₹1,000).
    const bigFixed = await settle(update(product.id, { pricing: { discountType: "FIXED", discountValue: 120_000 } }));
    expect(bigFixed).toBeInstanceOf(BusinessRuleError);
    expect((bigFixed as BusinessRuleError).message).toBe(
      "The new pricing does not work for variant \"Silver\" (OVR-SILV): The product's fixed discount must be less than the variant's selling price. Update the variant's price first.",
    );
    expect((await getProduct(product.id)).pricing).toMatchObject({ mrp: 200_000, discountType: "NONE" });

    // Archived variants are not checked (they are re-validated when restored).
    await db.productVariant.update({ where: { id: gold.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    const updated = await update(product.id, { pricing: { mrp: 170_000 } });
    expect(updated.pricing.mrp).toBe(170_000);
  });

  it("renames the default variant's SKU together with the product SKU", async () => {
    const product = await create(productInput(categoryId, { sku: "OLD-SKU" }));
    const updated = await update(product.id, { sku: "new-sku" });
    expect(updated.sku).toBe("NEW-SKU");
    expect(updated.variants).toHaveLength(1);
    expect(updated.variants[0]).toMatchObject({ isDefault: true, sku: "NEW-SKU" });
    expect(await db.productVariant.count({ where: { sku: "OLD-SKU" } })).toBe(0);

    // The old SKU is free again.
    const other = await create(productInput(categoryId, { sku: "OLD-SKU" }));
    expect(other.variants[0]!.sku).toBe("OLD-SKU");

    // Once the product has named variants, only the product's own SKU changes.
    await createVariant(product.id, { name: "Blue", sku: "NEW-SKU-BLU", defaultVariantName: "Red" });
    const renamed = await update(product.id, { sku: "NEWER-SKU" });
    expect(renamed.sku).toBe("NEWER-SKU");
    expect(renamed.variants.map((variant) => variant.sku)).toEqual(["NEW-SKU", "NEW-SKU-BLU"]);
  });

  it("saves edits to long texts beyond their first 500 characters", async () => {
    const description = "Handwoven in pure mulberry silk with a contrast zari border. ".repeat(15);
    const product = await create(productInput(categoryId, { description, washCare: "Dry clean only. ".repeat(40) }));
    const editedDescription = `${description.slice(0, 700)}Now with a matching tassel.`;
    const editedWashCare = `${"Dry clean only. ".repeat(40)}Store wrapped in muslin.`;

    const updated = await update(product.id, { description: editedDescription, washCare: editedWashCare });
    expect(updated.description).toBe(editedDescription);
    expect(updated.washCare).toBe(editedWashCare);
    const stored = await db.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(stored.description).toBe(editedDescription);
    const audit = await auditEntries(product.id);
    expect(audit.at(-1)).toMatchObject({
      action: "product.updated",
      summary: "Updated product PRD-00001: description, washCare",
    });
  });

  it("clears optional fields and replaces lists", async () => {
    const product = await create(
      productInput(categoryId, {
        fabric: "Cotton",
        sareeLengthCm: 550,
        tags: ["cotton"],
        additionalSpecs: [{ label: "Weave", value: "Jamdani" }],
      }),
    );
    const updated = await update(product.id, {
      fabric: "",
      sareeLengthCm: null,
      tags: ["Handloom", "handloom", "Summer"],
      additionalSpecs: [],
    });
    expect(updated).toMatchObject({
      fabric: null,
      sareeLengthCm: null,
      tags: ["handloom", "summer"],
      additionalSpecs: [],
    });
  });

  it("moves products between categories but never into archived or unknown ones", async () => {
    const product = await create(productInput(categoryId, { status: "ACTIVE" }));
    const cotton = await makeCategory({ name: "Cotton Sarees" });
    const moved = await update(product.id, { categoryId: cotton.id });
    expect(moved.category).toMatchObject({ id: cotton.id, name: "Cotton Sarees" });

    const archived = await makeCategory({ name: "Retired" });
    await archiveCategoryDirectly(archived.id);
    const intoArchived = await settle(update(product.id, { categoryId: archived.id }));
    expect(intoArchived).toBeInstanceOf(BusinessRuleError);
    expect(((intoArchived as BusinessRuleError).details as { issues: unknown[] }).issues).toEqual([
      {
        path: "categoryId",
        message: 'The category "Retired" is archived. Choose another category or restore it first.',
      },
    ]);
    const unknown = await settle(update(product.id, { categoryId: "0190f2a5-7f3c-7d4e-8a1b-2c3d4e5f6a7b" }));
    expect(unknown).toBeInstanceOf(ValidationError);
  });

  it("returns 404 for unknown products", async () => {
    const missing = "0190f2a5-7f3c-7d4e-8a1b-2c3d4e5f6a7b";
    await expect(update(missing, { name: "X" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getProduct(missing)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getProduct("not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveProduct(missing, ctx)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("activation", () => {
  it("activates a product with an active variant in a non-archived category", async () => {
    const product = await create(productInput(categoryId));
    expect(product.status).toBe("DRAFT");
    const active = await update(product.id, { status: "ACTIVE" });
    expect(active.status).toBe("ACTIVE");
    const inactive = await update(product.id, { status: "INACTIVE" });
    expect(inactive.status).toBe("INACTIVE");
  });

  it("refuses activation without an ACTIVE variant", async () => {
    const product = await create(productInput(categoryId));
    const blue = await createVariant(product.id, {
      name: "Blue",
      sku: "ACT-BLU",
      status: "INACTIVE",
      defaultVariantName: "Red",
    });
    const red = (await getProduct(product.id)).variants.find((variant) => variant.name === "Red")!;
    await updateVariant(product.id, red.id, { status: "INACTIVE" });

    const error = await settle(update(product.id, { status: "ACTIVE" }));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect((error as BusinessRuleError).message).toBe(
      "An active product needs at least one active variant. Activate a variant first.",
    );
    await updateVariant(product.id, blue.id, { status: "ACTIVE" });
    expect((await update(product.id, { status: "ACTIVE" })).status).toBe("ACTIVE");
  });

  it("refuses activation in an archived category", async () => {
    const product = await create(productInput(categoryId, { status: "INACTIVE" }));
    await archiveCategoryDirectly(categoryId);
    const error = await settle(update(product.id, { status: "ACTIVE" }));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect((error as BusinessRuleError).message).toBe(
      "The product's category is archived. Move the product to another category or restore the category first.",
    );
    const other = await makeCategory({ name: "Festive" });
    const moved = await update(product.id, { status: "ACTIVE", categoryId: other.id });
    expect(moved).toMatchObject({ status: "ACTIVE", categoryId: other.id });
  });
});

describe("archive and restore", () => {
  it("archives (never deletes), hides from the default list and restores through PATCH status", async () => {
    const product = await create(productInput(categoryId, { status: "ACTIVE", openingStock: 4 }));

    const archived = await archiveProduct(product.id, ctx);
    expect(archived.status).toBe("ARCHIVED");
    expect(archived.archivedAt).not.toBeNull();
    const again = await archiveProduct(product.id, ctx);
    expect(again.archivedAt).toBe(archived.archivedAt);
    expect(await db.product.count()).toBe(1);

    expect((await list()).meta.total).toBe(0);
    expect((await list({ status: "ARCHIVED" })).data.map((row) => row.id)).toEqual([product.id]);
    const blocked = await settle(
      createVariant(product.id, { name: "Blue", sku: "ARC-BLU", defaultVariantName: "Red" }),
    );
    expect(blocked).toBeInstanceOf(BusinessRuleError);

    const restored = await update(product.id, { status: "INACTIVE" });
    expect(restored).toMatchObject({ status: "INACTIVE", archivedAt: null });
    expect(restored.stock).toMatchObject({ physical: 4, available: 4 });

    const audit = await auditEntries(product.id);
    expect(audit.map((entry) => entry.action)).toEqual(["product.created", "product.archived", "product.updated"]);
    expect(audit[1]).toMatchObject({
      summary: `Archived product PRD-00001 "${product.name}"`,
      changes: { status: { from: "ACTIVE", to: "ARCHIVED" } },
    });
    expect(audit[2]).toMatchObject({
      summary: "Restored product PRD-00001: status",
      changes: { status: { from: "ARCHIVED", to: "INACTIVE" } },
    });
  });

  it("restores straight to ACTIVE only when activation is allowed", async () => {
    const product = await create(productInput(categoryId, { status: "ACTIVE" }));
    await archiveProduct(product.id, ctx);
    await archiveCategoryDirectly(categoryId);
    await expect(update(product.id, { status: "ACTIVE" })).rejects.toBeInstanceOf(BusinessRuleError);
    expect((await getProduct(product.id)).status).toBe("ARCHIVED");
  });
});

describe("test factories stay compatible with the service", () => {
  it("reads products created by the shared factories", async () => {
    const { product } = await makeProduct({ categoryId, stock: 3 });
    await makeVariant(product.id, { name: "Blue", stock: 2 });
    const detail = await getProduct(product.id);
    expect(detail.variants).toHaveLength(2);
    expect(detail.stock).toMatchObject({ physical: 5, available: 5 });
  });
});
